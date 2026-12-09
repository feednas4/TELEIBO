from __future__ import annotations

from datetime import datetime, timezone
from typing import Iterable

from fastapi import HTTPException
from sqlalchemy import and_, func, or_
from sqlalchemy.orm import Session

from .models import (
    Block, Call, Chat, ChatMember, Message, MessageHidden, MessageView, Reaction,
    Sticker, StickerFavorite, StickerInstall, StickerPack, User, utcnow,
)
from .realtime import hub
from .security import decode_token

# Accounts that always carry the «Разработчик» badge, permanent Premium and all
# keys. Keep the legacy username so the badge is never lost.
DEVELOPER_USERNAMES = {"ibo_uz", "ibrohim_rahimjonov", "developer", "ibrohim"}


def is_developer(user: User | None) -> bool:
    return bool(user and (user.username or "").lower() in DEVELOPER_USERNAMES)


def iso(value: datetime | None) -> str | None:
    if not value:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def get_user(db: Session, user_id: int) -> User:
    user = db.get(User, user_id)
    if not user or user.is_deleted:
        raise HTTPException(404, "user_not_found")
    return user


def get_chat(db: Session, chat_id: int) -> Chat:
    chat = db.get(Chat, chat_id)
    if not chat:
        raise HTTPException(404, "chat_not_found")
    return chat


def membership(db: Session, chat_id: int, user_id: int) -> ChatMember | None:
    return (
        db.query(ChatMember)
        .filter(ChatMember.chat_id == chat_id, ChatMember.user_id == user_id)
        .first()
    )


def require_membership(db: Session, chat_id: int, user_id: int) -> tuple[Chat, ChatMember]:
    chat = get_chat(db, chat_id)
    member = membership(db, chat_id, user_id)
    if not member:
        raise HTTPException(403, "not_a_member")
    return chat, member


def hidden_token_ok(token: str | None, user: User, session_id: int) -> bool:
    if not token:
        return False
    data = decode_token(token)
    if not data or data.get("typ") != "hidden":
        return False
    return data.get("sub") == str(user.id) and data.get("sid") == session_id


def ensure_chat_visible(member: ChatMember, hidden_ok: bool) -> None:
    if member.hidden and not hidden_ok:
        raise HTTPException(403, "hidden_locked")


def is_admin(member: ChatMember | None) -> bool:
    return bool(member and member.role in ("owner", "admin"))


def can_send(chat: Chat, member: ChatMember) -> bool:
    if chat.kind in ("saved", "ai", "direct"):
        return True
    if chat.kind == "channel":
        return is_admin(member)
    if chat.kind == "group":
        perms = chat.permissions or {}
        return perms.get("send", "all") == "all" or is_admin(member)
    return False


def can_pin(chat: Chat, member: ChatMember) -> bool:
    if is_admin(member):
        return True
    return (chat.permissions or {}).get("pin", "all") == "all" and chat.kind != "channel"


def can_add_members(chat: Chat, member: ChatMember) -> bool:
    if is_admin(member):
        return True
    return (chat.permissions or {}).get("add_members", "all") == "all" and chat.kind == "group"


def can_edit_info(chat: Chat, member: ChatMember) -> bool:
    if member.role == "owner":
        return True
    return is_admin(member) and (chat.permissions or {}).get("edit_info", "admins") == "admins"


def blocked_between(db: Session, a: int, b: int) -> bool:
    return db.query(Block.id).filter(
        or_(
            and_(Block.user_id == a, Block.blocked_id == b),
            and_(Block.user_id == b, Block.blocked_id == a),
        )
    ).first() is not None


def are_contacts(db: Session, a: int, b: int) -> bool:
    if a == b:
        return True
    key = f"{min(a, b)}:{max(a, b)}"
    return db.query(Chat.id).filter(Chat.direct_key == key).first() is not None


def _privacy_allows(privacy: dict, key: str, db: Session, owner: User, viewer_id: int) -> bool:
    value = (privacy or {}).get(key, "everybody")
    if value == "everybody":
        return True
    if value == "nobody":
        return False
    return are_contacts(db, owner.id, viewer_id)


def user_brief(db: Session, user: User | None, viewer_id: int, include_bio: bool = False) -> dict:
    if not user:
        return {
            "id": 0, "public_id": "", "name": "TELEIBO", "username": "teleibo",
            "avatar_url": None, "online": False, "last_seen": None, "is_deleted": True,
            "bio": "", "blocked": False,
        }
    is_self = user.id == viewer_id
    blocked = False if is_self else blocked_between(db, viewer_id, user.id)
    privacy = user.privacy or {}
    online = False
    last_seen = None
    if is_self:
        online = hub.is_online(user.id)
        last_seen = iso(user.last_seen)
    elif not blocked:
        if _privacy_allows(privacy, "online", db, user, viewer_id):
            online = hub.is_online(user.id)
        if _privacy_allows(privacy, "last_seen", db, user, viewer_id):
            last_seen = iso(user.last_seen)
    data = {
        "id": user.id,
        "public_id": user.public_id,
        "name": user.name,
        "username": user.username,
        "avatar_url": user.avatar_url,
        "online": online,
        "last_seen": last_seen,
        "is_deleted": user.is_deleted,
        "blocked": blocked,
        "bio": user.bio if (include_bio or is_self) else "",
        "developer": is_developer(user),
        "premium": is_developer(user),
    }
    if is_self:
        data["phone"] = user.phone
    return data


def chat_user_ids(db: Session, chat_id: int) -> list[int]:
    rows = db.query(ChatMember.user_id).filter(ChatMember.chat_id == chat_id).all()
    return [r[0] for r in rows]


def related_user_ids(db: Session, user_id: int) -> set[int]:
    chat_ids = [r[0] for r in db.query(ChatMember.chat_id).filter(ChatMember.user_id == user_id).all()]
    if not chat_ids:
        return set()
    rows = db.query(ChatMember.user_id).filter(
        ChatMember.chat_id.in_(chat_ids), ChatMember.user_id != user_id
    ).distinct().all()
    return {r[0] for r in rows}


def direct_peer(db: Session, chat: Chat, viewer_id: int) -> User | None:
    row = (
        db.query(User)
        .join(ChatMember, ChatMember.user_id == User.id)
        .filter(ChatMember.chat_id == chat.id, ChatMember.user_id != viewer_id)
        .first()
    )
    return row


def message_preview(msg: Message | None) -> dict | None:
    if not msg:
        return None
    kind = msg.kind
    attachment = msg.attachment or {}
    if msg.deleted_at:
        return {
            "id": msg.id, "kind": "deleted", "text": "", "sender_id": msg.sender_id,
            "created_at": iso(msg.created_at), "deleted": True,
        }
    return {
        "id": msg.id,
        "kind": kind,
        "text": (msg.text or "")[:180],
        "sender_id": msg.sender_id,
        "created_at": iso(msg.created_at),
        "deleted": False,
        "attachment": {
            "mime": attachment.get("mime"),
            "name": attachment.get("name"),
            "duration": attachment.get("duration"),
        } if attachment else None,
    }


def _reactions(db: Session, message_id: int, viewer_id: int) -> list[dict]:
    rows = db.query(Reaction).filter(Reaction.message_id == message_id).all()
    grouped: dict[str, dict] = {}
    for r in rows:
        item = grouped.setdefault(r.emoji, {"emoji": r.emoji, "count": 0, "me": False})
        item["count"] += 1
        if r.user_id == viewer_id:
            item["me"] = True
    return sorted(grouped.values(), key=lambda x: (-x["count"], x["emoji"]))


def message_status(db: Session, chat: Chat, msg: Message) -> str | None:
    if chat.kind not in ("direct", "group"):
        return None
    others = db.query(ChatMember).filter(
        ChatMember.chat_id == chat.id, ChatMember.user_id != msg.sender_id
    ).all()
    if not others:
        return "sent"
    if all(m.last_read_id >= msg.id for m in others):
        return "read"
    if all(m.last_delivered_id >= msg.id for m in others):
        return "delivered"
    return "sent"


def message_dict(
    db: Session,
    msg: Message,
    viewer: User,
    chat: Chat | None = None,
    include_reply: bool = True,
) -> dict:
    chat = chat or get_chat(db, msg.chat_id)
    sender = db.get(User, msg.sender_id) if msg.sender_id else None
    deleted = msg.deleted_at is not None
    hidden = db.query(MessageHidden.id).filter(
        MessageHidden.message_id == msg.id, MessageHidden.user_id == viewer.id
    ).first() is not None
    attachment = None if deleted else (msg.attachment or None)
    reply = None
    if include_reply and msg.reply_to_id and not deleted:
        parent = db.get(Message, msg.reply_to_id)
        if parent and not parent.deleted_at:
            parent_sender = db.get(User, parent.sender_id) if parent.sender_id else None
            reply = {
                "id": parent.id,
                "text": (parent.text or "")[:160],
                "kind": parent.kind,
                "sender_id": parent.sender_id,
                "sender_name": parent_sender.name if parent_sender else "TELEIBO AI",
            }
    member = membership(db, chat.id, viewer.id)
    can_mod = bool(member and (is_admin(member) or chat.owner_id == viewer.id))
    data = {
        "id": msg.id,
        "chat_id": msg.chat_id,
        "kind": msg.kind,
        "text": None if deleted else (msg.text or ""),
        "created_at": iso(msg.created_at),
        "edited_at": iso(msg.edited_at),
        "deleted": deleted,
        "sender": user_brief(db, sender, viewer.id) if sender else {
            "id": 0, "public_id": "", "name": "TELEIBO AI", "username": "teleibo_ai",
            "avatar_url": None, "online": False, "last_seen": None, "is_deleted": False,
            "blocked": False, "bio": "", "ai": True,
        },
        "reply_to": reply,
        "forwarded_from": {
            "id": msg.forwarded_from_id,
            "name": msg.forwarded_from_name,
        } if msg.forwarded_from_name else None,
        "attachment": attachment,
        "meta": None if deleted else (msg.meta or None),
        "reactions": [] if deleted else _reactions(db, msg.id, viewer.id),
        "pinned": bool(msg.is_pinned),
        "pinned_at": iso(msg.pinned_at),
        "views": msg.view_count,
        "status": message_status(db, chat, msg) if msg.sender_id == viewer.id else None,
        "can_edit": (not deleted and msg.sender_id == viewer.id and msg.kind in ("text", "ai")),
        "can_delete": (not deleted and (msg.sender_id == viewer.id or can_mod)),
        "hidden_for_me": hidden,
        "client_id": msg.client_id,
    }
    return data


def last_message_for(db: Session, chat: Chat, viewer_id: int) -> Message | None:
    q = db.query(Message).filter(
        Message.chat_id == chat.id, Message.deleted_at.is_(None), Message.kind != "system"
    )
    if chat.kind == "channel":
        q = q.filter(Message.reply_to_id.is_(None))
    return q.order_by(Message.id.desc()).first()


def unread_count(db: Session, chat_id: int, member: ChatMember) -> int:
    return int(
        db.query(func.count(Message.id)).filter(
            Message.chat_id == chat_id,
            Message.id > (member.last_read_id or 0),
            Message.deleted_at.is_(None),
            Message.kind != "system",
            or_(Message.sender_id != member.user_id, Message.sender_id.is_(None)),
        ).scalar() or 0
    )


def chat_dict(db: Session, chat: Chat, member: ChatMember, viewer: User, light: bool = False) -> dict:
    peer = None
    title = chat.title
    avatar = chat.avatar_url
    online = False
    peer_id = None
    if chat.kind == "direct":
        peer = direct_peer(db, chat, viewer.id)
        if peer:
            peer_id = peer.id
            title = peer.name
            avatar = peer.avatar_url
            brief = user_brief(db, peer, viewer.id)
            online = brief["online"]
        else:
            title = "Deleted account"
    members_count = int(
        db.query(func.count(ChatMember.id)).filter(ChatMember.chat_id == chat.id).scalar() or 0
    )
    last = last_message_for(db, chat, viewer.id)
    last_sender = db.get(User, last.sender_id) if last and last.sender_id else None
    unread = unread_count(db, chat.id, member)
    return {
        "id": chat.id,
        "kind": chat.kind,
        "title": title or "",
        "username": chat.username,
        "description": chat.description or "",
        "avatar_url": avatar,
        "owner_id": chat.owner_id,
        "is_public": bool(chat.is_public),
        "permissions": chat.permissions or {},
        "settings": chat.settings or {},
        "members_count": members_count,
        "peer": user_brief(db, peer, viewer.id) if peer else None,
        "peer_id": peer_id,
        "online": online,
        "role": member.role,
        "archived": bool(member.archived),
        "hidden": bool(member.hidden),
        "pinned": bool(member.pinned),
        "muted": bool(member.muted and (not member.mute_until or member.mute_until > utcnow())),
        "mute_until": iso(member.mute_until),
        "notify_mode": member.notify_mode,
        "last_read_id": member.last_read_id,
        "unread": unread,
        "last_message": message_preview(last),
        "last_sender_name": last_sender.name if last_sender else None,
        "last_message_at": iso(chat.last_message_at),
        "created_at": iso(chat.created_at),
        "can_send": can_send(chat, member),
    }


def member_dict(db: Session, member: ChatMember, viewer_id: int) -> dict:
    user = db.get(User, member.user_id)
    return {
        "user": user_brief(db, user, viewer_id, include_bio=True),
        "role": member.role,
        "joined_at": iso(member.joined_at),
        "last_read_id": member.last_read_id,
    }


def pack_dict(db: Session, pack: StickerPack, viewer_id: int) -> dict:
    stickers = db.query(Sticker).filter(Sticker.pack_id == pack.id).order_by(Sticker.id).all()
    installed = db.query(StickerInstall.id).filter(
        StickerInstall.user_id == viewer_id, StickerInstall.pack_id == pack.id
    ).first() is not None
    return {
        "id": pack.id,
        "name": pack.name,
        "slug": pack.slug,
        "description": pack.description or "",
        "cover_url": pack.cover_url,
        "is_public": bool(pack.is_public),
        "is_default": bool(pack.is_default),
        "is_owner": pack.owner_id == viewer_id,
        "installed": installed or bool(pack.is_default),
        "stickers": [sticker_dict(db, s, viewer_id) for s in stickers],
    }


def sticker_dict(db: Session, sticker: Sticker, viewer_id: int) -> dict:
    favorite = db.query(StickerFavorite.id).filter(
        StickerFavorite.user_id == viewer_id, StickerFavorite.sticker_id == sticker.id
    ).first() is not None
    return {
        "id": sticker.id,
        "pack_id": sticker.pack_id,
        "url": sticker.url,
        "emoji": sticker.emoji,
        "mime": sticker.mime,
        "animated": bool(sticker.animated),
        "favorite": favorite,
    }


def call_dict(db: Session, call: Call, viewer_id: int) -> dict:
    chat = db.get(Chat, call.chat_id)
    peer = direct_peer(db, chat, viewer_id) if chat else None
    initiator = db.get(User, call.initiator_id)
    return {
        "id": call.id,
        "chat_id": call.chat_id,
        "kind": call.kind,
        "status": call.status,
        "created_at": iso(call.created_at),
        "ended_at": iso(call.ended_at),
        "duration": call.duration,
        "outgoing": call.initiator_id == viewer_id,
        "peer": user_brief(db, peer, viewer_id) if peer else user_brief(db, initiator, viewer_id),
    }


def me_payload(db: Session, user: User, session_id: int | None = None) -> dict:
    return {
        "user": user_brief(db, user, user.id, include_bio=True),
        "settings": user.settings or {},
        "privacy": user.privacy or {},
        "has_pin": bool(user.pin_hash),
        "has_recovery": bool(user.recovery_hash),
        "session_id": session_id,
    }


def ensure_username_available(db: Session, username: str, exclude_id: int | None = None) -> None:
    q = db.query(User.id).filter(User.username == username)
    if exclude_id:
        q = q.filter(User.id != exclude_id)
    if q.first():
        raise HTTPException(409, "username_taken")


def ensure_chat_username_available(db: Session, username: str, exclude_id: int | None = None) -> None:
    q = db.query(Chat.id).filter(Chat.username == username)
    if exclude_id:
        q = q.filter(Chat.id != exclude_id)
    if q.first():
        raise HTTPException(409, "chat_username_taken")


def paginate_messages(db: Session, chat: Chat, viewer: User, before: int | None, limit: int = 40,
                      thread: int | None = None, after: int | None = None) -> list[dict]:
    q = db.query(Message).filter(Message.chat_id == chat.id)
    hidden_ids = db.query(MessageHidden.message_id).filter(MessageHidden.user_id == viewer.id)
    q = q.filter(~Message.id.in_(hidden_ids))
    if thread:
        q = q.filter(Message.reply_to_id == thread)
    elif chat.kind == "channel":
        q = q.filter(Message.reply_to_id.is_(None), Message.kind != "system")
    if before:
        q = q.filter(Message.id < before)
    if after:
        q = q.filter(Message.id > after).order_by(Message.id.asc()).limit(limit)
        return [message_dict(db, m, viewer, chat) for m in q.all()]
    rows = q.order_by(Message.id.desc()).limit(limit).all()
    rows.reverse()
    return [message_dict(db, m, viewer, chat) for m in rows]


def add_message_view(db: Session, message: Message, user_id: int) -> bool:
    exists = db.query(MessageView.id).filter(
        MessageView.message_id == message.id, MessageView.user_id == user_id
    ).first()
    if exists:
        return False
    db.add(MessageView(message_id=message.id, user_id=user_id))
    message.view_count = (message.view_count or 0) + 1
    return True
