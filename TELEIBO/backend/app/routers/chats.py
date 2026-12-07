from __future__ import annotations

from datetime import timedelta
from typing import Literal

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from ..database import get_db
from ..deps import Auth, get_auth
from ..events import notify_chat, notify_message, notify_simple
from ..models import Chat, ChatMember, Message, MessageHidden, MessageView, User, utcnow
from ..realtime import hub
from ..security import normalize_username, valid_username
from ..services import (
    are_contacts, blocked_between, can_add_members, can_edit_info, can_pin, can_send,
    chat_dict, chat_user_ids, direct_peer, ensure_chat_username_available, ensure_chat_visible,
    get_chat, get_user, is_admin, member_dict, membership, message_dict, require_membership,
    user_brief,
)
from ..storage import save_chat_avatar

router = APIRouter(prefix="/api/chats", tags=["chats"])


class DirectBody(BaseModel):
    user_id: int | None = None
    username: str | None = None


class CreateChatBody(BaseModel):
    kind: Literal["group", "channel"]
    title: str
    description: str = ""
    username: str | None = None
    is_public: bool = False
    member_usernames: list[str] = Field(default_factory=list)
    member_ids: list[int] = Field(default_factory=list)
    permissions: dict | None = None


class UpdateChatBody(BaseModel):
    title: str | None = None
    description: str | None = None
    username: str | None = None
    is_public: bool | None = None
    permissions: dict | None = None
    comments_enabled: bool | None = None


class ArchiveBody(BaseModel):
    archived: bool


class HiddenBody(BaseModel):
    hidden: bool


class PinnedBody(BaseModel):
    pinned: bool


class MuteBody(BaseModel):
    muted: bool
    minutes: int | None = None


class NotifyBody(BaseModel):
    mode: Literal["all", "mentions", "none"]


class ReadBody(BaseModel):
    message_id: int


class MembersBody(BaseModel):
    usernames: list[str] = Field(default_factory=list)
    user_ids: list[int] = Field(default_factory=list)


class RoleBody(BaseModel):
    role: Literal["admin", "member"]


class JoinBody(BaseModel):
    username: str


def _new_system(db: Session, chat: Chat, event: str, actor_id: int, **extra) -> Message:
    msg = Message(
        chat_id=chat.id, sender_id=None, kind="system", text="",
        meta={"event": event, "actor_id": actor_id, **extra},
    )
    db.add(msg)
    chat.last_message_at = utcnow()
    db.flush()
    return msg


def _resolve_users(db: Session, usernames: list[str], user_ids: list[int]) -> list[User]:
    users: list[User] = []
    seen: set[int] = set()
    for uid in user_ids:
        user = db.get(User, uid)
        if user and not user.is_deleted and user.id not in seen:
            users.append(user)
            seen.add(user.id)
    for raw in usernames:
        username = normalize_username(raw)
        user = db.query(User).filter(User.username == username, User.is_deleted.is_(False)).first()
        if user and user.id not in seen:
            users.append(user)
            seen.add(user.id)
    return users


def _may_add_to_chat(db: Session, target: User, actor_id: int) -> bool:
    if target.id == actor_id:
        return False
    mode = (target.privacy or {}).get("groups", "everybody")
    if mode == "nobody":
        return False
    if mode == "contacts" and not are_contacts(db, target.id, actor_id):
        return False
    return True


@router.get("")
def list_chats(
    scope: str = "main",
    q: str = "",
    auth: Auth = Depends(get_auth),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(Chat, ChatMember)
        .join(ChatMember, ChatMember.chat_id == Chat.id)
        .filter(ChatMember.user_id == auth.user.id)
        .all()
    )
    counts = {
        "main": sum(1 for c, m in rows if not m.hidden and not m.archived),
        "archive": sum(1 for c, m in rows if m.archived and not m.hidden),
        "hidden": sum(1 for c, m in rows if m.hidden),
    }
    if scope == "hidden" and not auth.hidden_ok:
        raise HTTPException(403, "hidden_locked")
    selected = []
    for chat, member in rows:
        if scope == "main" and (member.hidden or member.archived):
            continue
        if scope == "archive" and (not member.archived or member.hidden):
            continue
        if scope == "hidden" and not member.hidden:
            continue
        selected.append((chat, member))
    selected.sort(key=lambda pair: (pair[1].pinned, pair[0].last_message_at or pair[0].created_at), reverse=True)
    chats = [chat_dict(db, chat, member, auth.user) for chat, member in selected]
    if q:
        needle = q.strip().lower()
        chats = [
            c for c in chats
            if needle in (c["title"] or "").lower()
            or needle in (c["username"] or "").lower()
            or needle in (c["description"] or "").lower()
            or (c["peer"] and needle in (c["peer"].get("username") or "").lower())
        ]
    return {"chats": chats, "counts": counts}


@router.post("/direct")
async def create_direct(body: DirectBody, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    target = None
    if body.user_id:
        target = db.get(User, body.user_id)
    elif body.username:
        target = db.query(User).filter(
            User.username == normalize_username(body.username), User.is_deleted.is_(False)
        ).first()
    if not target or target.is_deleted:
        raise HTTPException(404, "user_not_found")
    if target.id == auth.user.id:
        saved = db.query(Chat).join(ChatMember, ChatMember.chat_id == Chat.id).filter(
            ChatMember.user_id == auth.user.id, Chat.kind == "saved"
        ).first()
        if saved:
            member = membership(db, saved.id, auth.user.id)
            return {"chat": chat_dict(db, saved, member, auth.user)}
        raise HTTPException(404, "saved_chat_missing")
    if blocked_between(db, auth.user.id, target.id):
        raise HTTPException(403, "blocked")
    mode = (target.privacy or {}).get("messages", "everybody")
    if mode == "nobody":
        raise HTTPException(403, "user_not_accepting_messages")
    if mode == "contacts" and not are_contacts(db, target.id, auth.user.id):
        raise HTTPException(403, "user_not_accepting_messages")
    key = f"{min(auth.user.id, target.id)}:{max(auth.user.id, target.id)}"
    chat = db.query(Chat).filter(Chat.direct_key == key).first()
    if not chat:
        chat = Chat(kind="direct", title="", owner_id=None, direct_key=key, permissions={}, settings={})
        db.add(chat)
        db.flush()
        db.add_all([
            ChatMember(chat_id=chat.id, user_id=auth.user.id, role="member"),
            ChatMember(chat_id=chat.id, user_id=target.id, role="member"),
        ])
        db.commit()
        await notify_chat(db, chat)
    member = membership(db, chat.id, auth.user.id)
    return {"chat": chat_dict(db, chat, member, auth.user)}


@router.post("", status_code=201)
async def create_chat(body: CreateChatBody, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    title = (body.title or "").strip()
    if not (1 <= len(title) <= 128):
        raise HTTPException(400, "invalid_title")
    username = None
    if body.username:
        username = normalize_username(body.username)
        if not valid_username(username):
            raise HTTPException(400, "invalid_username")
        ensure_chat_username_available(db, username)
    if body.is_public and not username:
        raise HTTPException(400, "public_chat_needs_username")
    permissions = {
        "send": "all", "add_members": "all", "pin": "all",
        "edit_info": "admins", "comments": "all",
    }
    if body.permissions:
        for key in permissions:
            if key in body.permissions and body.permissions[key] in ("all", "admins", "owner", "none"):
                permissions[key] = body.permissions[key]
    chat = Chat(
        kind=body.kind, title=title, description=(body.description or "").strip()[:1000],
        username=username, is_public=bool(body.is_public and username), owner_id=auth.user.id,
        permissions=permissions, settings={"comments_enabled": True},
    )
    db.add(chat)
    db.flush()
    db.add(ChatMember(chat_id=chat.id, user_id=auth.user.id, role="owner"))
    targets = _resolve_users(db, body.member_usernames, body.member_ids)
    added = []
    for target in targets:
        if target.id == auth.user.id:
            continue
        if not _may_add_to_chat(db, target, auth.user.id):
            continue
        db.add(ChatMember(chat_id=chat.id, user_id=target.id, role="member"))
        added.append(target.id)
    system = _new_system(db, chat, "chat_created", auth.user.id, kind=body.kind)
    db.commit()
    await notify_chat(db, chat)
    await notify_message(db, chat, system)
    member = membership(db, chat.id, auth.user.id)
    return {"chat": chat_dict(db, chat, member, auth.user), "added": added}


@router.get("/discover")
def discover(q: str = "", auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    query = (q or "").strip().lstrip("@")
    qs = db.query(Chat).filter(
        Chat.is_public.is_(True), Chat.username.isnot(None),
        Chat.kind.in_(("group", "channel")),
    )
    if query:
        like = f"%{query.lower()}%"
        qs = qs.filter(or_(Chat.username.ilike(like), Chat.title.ilike(like)))
    rows = qs.order_by(Chat.id.desc()).limit(30).all()
    out = []
    for chat in rows:
        member = membership(db, chat.id, auth.user.id)
        out.append({
            "id": chat.id,
            "kind": chat.kind,
            "title": chat.title,
            "username": chat.username,
            "description": chat.description,
            "avatar_url": chat.avatar_url,
            "members_count": int(db.query(func.count(ChatMember.id)).filter(ChatMember.chat_id == chat.id).scalar() or 0),
            "joined": member is not None,
        })
    return {"chats": out}


@router.post("/join")
async def join_public(body: JoinBody, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    username = normalize_username(body.username)
    chat = db.query(Chat).filter(
        Chat.username == username, Chat.is_public.is_(True), Chat.kind.in_(("group", "channel"))
    ).first()
    if not chat:
        raise HTTPException(404, "chat_not_found")
    member = membership(db, chat.id, auth.user.id)
    if not member:
        db.add(ChatMember(chat_id=chat.id, user_id=auth.user.id, role="member"))
        system = _new_system(db, chat, "member_joined", auth.user.id)
        db.commit()
        await notify_chat(db, chat)
        await notify_message(db, chat, system)
        member = membership(db, chat.id, auth.user.id)
    return {"chat": chat_dict(db, chat, member, auth.user)}


@router.get("/{chat_id}")
def get_chat_details(chat_id: int, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    chat, member = require_membership(db, chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    data = chat_dict(db, chat, member, auth.user)
    members = []
    if chat.kind in ("group", "channel"):
        rows = db.query(ChatMember).filter(ChatMember.chat_id == chat.id).order_by(
            ChatMember.role.asc(), ChatMember.joined_at.asc()
        ).limit(300).all()
        members = [member_dict(db, row, auth.user.id) for row in rows]
    data["members"] = members
    data["can_pin"] = can_pin(chat, member)
    data["can_add_members"] = can_add_members(chat, member)
    data["can_edit_info"] = can_edit_info(chat, member)
    data["can_manage"] = is_admin(member)
    data["is_admin"] = is_admin(member)
    return {"chat": data}


@router.patch("/{chat_id}")
async def update_chat(chat_id: int, body: UpdateChatBody, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    chat, member = require_membership(db, chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    if chat.kind in ("direct", "saved", "ai"):
        raise HTTPException(400, "cannot_edit_chat")
    if not can_edit_info(chat, member):
        raise HTTPException(403, "forbidden")
    if body.title is not None:
        title = body.title.strip()
        if not (1 <= len(title) <= 128):
            raise HTTPException(400, "invalid_title")
        chat.title = title
    if body.description is not None:
        chat.description = body.description.strip()[:1000]
    if body.username is not None:
        username = normalize_username(body.username)
        if username:
            if not valid_username(username):
                raise HTTPException(400, "invalid_username")
            ensure_chat_username_available(db, username, exclude_id=chat.id)
            chat.username = username
        else:
            chat.username = None
    if body.is_public is not None:
        if body.is_public and not chat.username:
            raise HTTPException(400, "public_chat_needs_username")
        chat.is_public = body.is_public
    if body.permissions:
        current = dict(chat.permissions or {})
        for key in ("send", "add_members", "pin", "edit_info", "comments"):
            if key in body.permissions and body.permissions[key] in ("all", "admins", "owner", "none"):
                current[key] = body.permissions[key]
        chat.permissions = current
    if body.comments_enabled is not None:
        settings = dict(chat.settings or {})
        settings["comments_enabled"] = bool(body.comments_enabled)
        chat.settings = settings
    db.commit()
    await notify_chat(db, chat)
    member = membership(db, chat.id, auth.user.id)
    return {"chat": chat_dict(db, chat, member, auth.user)}


@router.post("/{chat_id}/avatar")
async def upload_chat_avatar(
    chat_id: int, file: UploadFile = File(...),
    auth: Auth = Depends(get_auth), db: Session = Depends(get_db),
):
    chat, member = require_membership(db, chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    if chat.kind in ("direct", "saved", "ai"):
        raise HTTPException(400, "cannot_edit_chat")
    if not can_edit_info(chat, member):
        raise HTTPException(403, "forbidden")
    url = await save_chat_avatar(db, chat, file)
    await notify_chat(db, chat)
    return {"avatar_url": url}


@router.delete("/{chat_id}")
async def delete_chat(chat_id: int, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    chat, member = require_membership(db, chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    if chat.kind in ("saved", "ai"):
        raise HTTPException(400, "cannot_delete_chat")
    user_ids = chat_user_ids(db, chat.id)
    if chat.kind == "direct":
        db.delete(member)
        db.commit()
        remaining = db.query(ChatMember).filter(ChatMember.chat_id == chat.id).count()
        if remaining == 0:
            db.delete(chat)
            db.commit()
        await notify_simple(db, chat, {"type": "chat:deleted", "chat_id": chat.id}) if remaining else None
        return {"ok": True}
    if member.role != "owner":
        raise HTTPException(403, "owner_only")
    db.delete(chat)
    db.commit()
    for uid in user_ids:
        await hub.send_user(uid, {"type": "chat:deleted", "chat_id": chat_id})
    return {"ok": True}


@router.get("/{chat_id}/members")
def get_members(chat_id: int, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    chat, member = require_membership(db, chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    rows = db.query(ChatMember).filter(ChatMember.chat_id == chat.id).order_by(
        ChatMember.role.asc(), ChatMember.joined_at.asc()
    ).limit(500).all()
    return {"members": [member_dict(db, row, auth.user.id) for row in rows]}


@router.post("/{chat_id}/members")
async def add_members(chat_id: int, body: MembersBody, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    chat, member = require_membership(db, chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    if chat.kind not in ("group", "channel"):
        raise HTTPException(400, "not_supported")
    if not can_add_members(chat, member):
        raise HTTPException(403, "forbidden")
    targets = _resolve_users(db, body.usernames, body.user_ids)
    added = []
    for target in targets:
        if target.id == auth.user.id:
            continue
        if membership(db, chat.id, target.id):
            continue
        if not _may_add_to_chat(db, target, auth.user.id):
            continue
        db.add(ChatMember(chat_id=chat.id, user_id=target.id, role="member"))
        added.append(target.id)
    if added:
        system = _new_system(db, chat, "members_added", auth.user.id, count=len(added))
        db.commit()
        await notify_chat(db, chat)
        await notify_message(db, chat, system)
    return {"added": added}


@router.delete("/{chat_id}/members/{user_id}")
async def remove_member(chat_id: int, user_id: int, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    chat, member = require_membership(db, chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    if chat.kind not in ("group", "channel"):
        raise HTTPException(400, "not_supported")
    target = membership(db, chat.id, user_id)
    if not target:
        raise HTTPException(404, "member_not_found")
    leaving = user_id == auth.user.id
    if not leaving:
        if not is_admin(member):
            raise HTTPException(403, "forbidden")
        if target.role == "owner":
            raise HTTPException(400, "cannot_remove_owner")
        if target.role == "admin" and member.role != "owner":
            raise HTTPException(403, "owner_only")
    elif target.role == "owner":
        raise HTTPException(400, "owner_must_delete_chat")
    db.delete(target)
    system = _new_system(db, chat, "member_left" if leaving else "member_removed", auth.user.id, user_id=user_id)
    db.commit()
    await notify_chat(db, chat)
    await notify_message(db, chat, system)
    await hub.send_user(user_id, {"type": "chat:removed", "chat_id": chat_id})
    return {"ok": True}


@router.patch("/{chat_id}/members/{user_id}")
async def change_role(chat_id: int, user_id: int, body: RoleBody, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    chat, member = require_membership(db, chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    if chat.kind not in ("group", "channel"):
        raise HTTPException(400, "not_supported")
    if member.role != "owner":
        raise HTTPException(403, "owner_only")
    target = membership(db, chat.id, user_id)
    if not target or target.role == "owner":
        raise HTTPException(400, "invalid_target")
    target.role = body.role
    system = _new_system(
        db, chat, "role_changed" if body.role == "admin" else "role_revoked",
        auth.user.id, user_id=user_id,
    )
    db.commit()
    await notify_chat(db, chat)
    await notify_message(db, chat, system)
    return {"ok": True}


@router.post("/{chat_id}/archive")
async def archive_chat(chat_id: int, body: ArchiveBody, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    chat, member = require_membership(db, chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    member.archived = body.archived
    if body.archived:
        member.pinned = False
    db.commit()
    await hub.send_user(
        auth.user.id, {"type": "chat:changed", "chat_id": chat.id, "archived": member.archived}
    )
    return {"ok": True, "archived": member.archived}


@router.post("/{chat_id}/hidden")
async def hide_chat(chat_id: int, body: HiddenBody, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    chat, member = require_membership(db, chat_id, auth.user.id)
    if body.hidden:
        if not auth.user.pin_hash:
            raise HTTPException(400, "pin_required")
        member.hidden = True
        member.pinned = False
    else:
        if not auth.hidden_ok:
            raise HTTPException(403, "hidden_locked")
        member.hidden = False
    db.commit()
    await hub.send_user(
        auth.user.id, {"type": "chat:changed", "chat_id": chat.id, "hidden": member.hidden}
    )
    return {"ok": True, "hidden": member.hidden}


@router.post("/{chat_id}/pin")
async def pin_chat(chat_id: int, body: PinnedBody, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    chat, member = require_membership(db, chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    member.pinned = body.pinned
    db.commit()
    return {"ok": True, "pinned": member.pinned}


@router.post("/{chat_id}/mute")
async def mute_chat(chat_id: int, body: MuteBody, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    chat, member = require_membership(db, chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    member.muted = body.muted
    member.mute_until = utcnow() + timedelta(minutes=body.minutes) if (body.muted and body.minutes) else None
    db.commit()
    return {"ok": True, "muted": member.muted}


@router.post("/{chat_id}/notify")
async def set_notify(chat_id: int, body: NotifyBody, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    chat, member = require_membership(db, chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    member.notify_mode = body.mode
    db.commit()
    return {"ok": True, "mode": member.notify_mode}


@router.post("/{chat_id}/read")
async def mark_read(chat_id: int, body: ReadBody, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    chat, member = require_membership(db, chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    msg = db.get(Message, body.message_id)
    if not msg or msg.chat_id != chat.id:
        raise HTTPException(404, "message_not_found")
    changed = False
    if body.message_id > (member.last_read_id or 0):
        member.last_read_id = body.message_id
        changed = True
    if body.message_id > (member.last_delivered_id or 0):
        member.last_delivered_id = body.message_id
    db.commit()
    if changed:
        await notify_simple(db, chat, {
            "type": "read", "chat_id": chat.id, "user_id": auth.user.id,
            "message_id": member.last_read_id,
        })
        await hub.send_user(
            auth.user.id, {"type": "chat:read", "chat_id": chat.id, "message_id": member.last_read_id}
        )
    return {"ok": True, "last_read_id": member.last_read_id}


@router.get("/{chat_id}/pinned")
def pinned_messages(chat_id: int, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    chat, member = require_membership(db, chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    rows = db.query(Message).filter(
        Message.chat_id == chat.id, Message.is_pinned.is_(True), Message.deleted_at.is_(None)
    ).order_by(Message.pinned_at.desc()).limit(50).all()
    return {"messages": [message_dict(db, m, auth.user, chat) for m in rows]}


@router.get("/{chat_id}/media")
def chat_media(chat_id: int, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    chat, member = require_membership(db, chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    rows = db.query(Message).filter(
        Message.chat_id == chat.id, Message.attachment.isnot(None),
        Message.deleted_at.is_(None),
    ).order_by(Message.id.desc()).limit(80).all()
    items = []
    for msg in rows:
        att = msg.attachment or {}
        items.append({
            "message_id": msg.id,
            "url": att.get("url"),
            "thumb": att.get("thumb") or att.get("url"),
            "mime": att.get("mime"),
            "name": att.get("name"),
            "kind": msg.kind,
            "created_at": msg.created_at.isoformat() + "Z",
            "sender_id": msg.sender_id,
        })
    return {"items": items}


@router.get("/{chat_id}/stats")
def channel_stats(chat_id: int, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    chat, member = require_membership(db, chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    if chat.kind != "channel":
        raise HTTPException(400, "not_a_channel")
    if not is_admin(member):
        raise HTTPException(403, "forbidden")
    posts_q = db.query(Message).filter(
        Message.chat_id == chat.id, Message.reply_to_id.is_(None),
        Message.deleted_at.is_(None), Message.kind != "system"
    )
    posts = posts_q.count()
    total_views = int(db.query(func.coalesce(func.sum(Message.view_count), 0)).filter(
        Message.chat_id == chat.id, Message.reply_to_id.is_(None), Message.deleted_at.is_(None)
    ).scalar() or 0)
    subscribers = int(db.query(func.count(ChatMember.id)).filter(ChatMember.chat_id == chat.id).scalar() or 0)
    series = []
    since = utcnow() - timedelta(days=6)
    rows = (
        db.query(func.date(MessageView.created_at), func.count(MessageView.id))
        .join(Message, Message.id == MessageView.message_id)
        .filter(Message.chat_id == chat.id, MessageView.created_at >= since)
        .group_by(func.date(MessageView.created_at))
        .all()
    )
    by_day = {str(day): int(count) for day, count in rows}
    for offset in range(7):
        day = (since + timedelta(days=offset)).date().isoformat()
        series.append({"date": day, "views": by_day.get(day, 0)})
    return {
        "subscribers": subscribers,
        "posts": posts,
        "total_views": total_views,
        "average_views": round(total_views / posts, 1) if posts else 0,
        "series": series,
        "comments": int(db.query(func.count(Message.id)).filter(
            Message.chat_id == chat.id, Message.reply_to_id.isnot(None), Message.deleted_at.is_(None)
        ).scalar() or 0),
    }


@router.post("/{chat_id}/clear")
def clear_history(chat_id: int, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    chat, member = require_membership(db, chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    rows = db.query(Message.id).filter(Message.chat_id == chat.id).all()
    existing = {r[0] for r in db.query(MessageHidden.message_id).filter(
        MessageHidden.user_id == auth.user.id
    ).all()}
    for (mid,) in rows:
        if mid not in existing:
            db.add(MessageHidden(message_id=mid, user_id=auth.user.id))
    max_id = max((r[0] for r in rows), default=0)
    member.last_read_id = max(member.last_read_id or 0, max_id)
    db.commit()
    return {"ok": True}
