from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import and_, or_
from sqlalchemy.orm import Session

from .. import ai_service
from ..database import get_db
from ..deps import Auth, get_auth
from ..events import notify_message, notify_message_update, notify_simple
from ..models import (
    Chat, ChatMember, FileAsset, Message, MessageHidden, Reaction, Sticker, StickerRecent,
    User, utcnow,
)
from ..realtime import hub
from ..services import (
    add_message_view, blocked_between, can_pin, can_send, chat_dict, ensure_chat_visible,
    get_chat, is_admin, membership, message_dict, paginate_messages, require_membership,
)

router = APIRouter(prefix="/api", tags=["messages"])

ALLOWED_KINDS = {"text", "photo", "video", "file", "voice", "gif", "sticker"}


class Attachment(BaseModel):
    url: str
    name: str | None = None
    size: int | None = None
    mime: str | None = None
    width: int | None = None
    height: int | None = None
    duration: float | None = None
    wave: list[float] | None = None
    thumb: str | None = None


class SendBody(BaseModel):
    text: str = ""
    kind: Literal["text", "photo", "video", "file", "voice", "gif", "sticker"] = "text"
    reply_to_id: int | None = None
    client_id: str | None = None
    attachment: Attachment | None = None
    sticker_id: int | None = None


class EditBody(BaseModel):
    text: str = Field(min_length=1, max_length=8000)


class ReactionBody(BaseModel):
    emoji: str = Field(min_length=1, max_length=24)


class PinBody(BaseModel):
    pinned: bool


class ForwardBody(BaseModel):
    chat_ids: list[int]


class TypingBody(BaseModel):
    state: bool


def _comment_allowed(chat: Chat, member: ChatMember, reply_to: Message | None) -> bool:
    if chat.kind != "channel" or not reply_to or reply_to.reply_to_id is not None:
        return False
    settings = chat.settings or {}
    if not settings.get("comments_enabled", True):
        return False
    mode = (chat.permissions or {}).get("comments", "all")
    if mode == "none":
        return False
    if mode == "admins":
        return is_admin(member)
    return True


def _prepare_attachment(db: Session, user: User, attachment: Attachment | None) -> dict | None:
    if not attachment:
        return None
    url = attachment.url.strip()
    if not (url.startswith("/media/") or url.startswith("/assets/")):
        raise HTTPException(400, "invalid_attachment")
    data = attachment.model_dump(exclude_none=True)
    data["url"] = url
    return data


def _link_asset(db: Session, user: User, url: str | None, message_id: int) -> None:
    if not url:
        return
    asset = db.query(FileAsset).filter(
        FileAsset.user_id == user.id, FileAsset.url == url
    ).order_by(FileAsset.id.desc()).first()
    if asset and not asset.message_id:
        asset.message_id = message_id
        db.commit()


def _ai_history(db: Session, chat_id: int, limit: int = 20) -> list[dict]:
    rows = db.query(Message).filter(
        Message.chat_id == chat_id, Message.deleted_at.is_(None), Message.kind == "text"
    ).order_by(Message.id.desc()).limit(limit).all()
    rows.reverse()
    history = []
    for msg in rows:
        if not (msg.text or "").strip():
            continue
        history.append({
            "role": "assistant" if msg.sender_id is None else "user",
            "content": msg.text,
        })
    return history


@router.get("/chats/{chat_id}/messages")
def get_messages(
    chat_id: int,
    before: int | None = None,
    after: int | None = None,
    thread: int | None = None,
    limit: int = 40,
    auth: Auth = Depends(get_auth),
    db: Session = Depends(get_db),
):
    chat, member = require_membership(db, chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    limit = max(1, min(limit, 100))
    if thread:
        parent = db.get(Message, thread)
        if not parent or parent.chat_id != chat.id:
            raise HTTPException(404, "message_not_found")
    messages = paginate_messages(db, chat, auth.user, before, limit, thread=thread, after=after)
    return {"messages": messages, "has_more": len(messages) == limit}


@router.post("/chats/{chat_id}/messages", status_code=201)
async def send_message(
    chat_id: int,
    body: SendBody,
    auth: Auth = Depends(get_auth),
    db: Session = Depends(get_db),
):
    chat, member = require_membership(db, chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    reply_to = None
    if body.reply_to_id:
        reply_to = db.get(Message, body.reply_to_id)
        if not reply_to or reply_to.chat_id != chat.id:
            raise HTTPException(400, "invalid_reply")
    allowed = can_send(chat, member) or _comment_allowed(chat, member, reply_to)
    if not allowed:
        raise HTTPException(403, "cannot_send")
    if chat.kind == "direct":
        peer = db.query(ChatMember).filter(
            ChatMember.chat_id == chat.id, ChatMember.user_id != auth.user.id
        ).first()
        if peer and blocked_between(db, auth.user.id, peer.user_id):
            raise HTTPException(403, "blocked")

    if body.client_id:
        existing = db.query(Message).filter(
            Message.chat_id == chat.id, Message.sender_id == auth.user.id,
            Message.client_id == body.client_id,
        ).first()
        if existing:
            return {"message": message_dict(db, existing, auth.user, chat)}

    kind = body.kind
    attachment = _prepare_attachment(db, auth.user, body.attachment)
    sticker = None
    if body.sticker_id:
        sticker = db.get(Sticker, body.sticker_id)
        if not sticker:
            raise HTTPException(404, "sticker_not_found")
        kind = "sticker"
        attachment = {
            "url": sticker.url, "mime": sticker.mime, "animated": sticker.animated,
            "emoji": sticker.emoji, "name": "sticker", "size": 0,
        }
    text = (body.text or "").strip()
    if kind == "text" and not text:
        raise HTTPException(400, "empty_message")
    if len(text) > 8000:
        raise HTTPException(400, "message_too_long")
    if kind not in ("text", "sticker") and not attachment:
        raise HTTPException(400, "attachment_required")
    if kind == "text" and body.attachment:
        raise HTTPException(400, "unexpected_attachment")

    message = Message(
        chat_id=chat.id,
        sender_id=auth.user.id,
        kind=kind,
        text=text[:8000],
        reply_to_id=body.reply_to_id,
        attachment=attachment,
        client_id=body.client_id,
        meta={"ai": False} if chat.kind == "ai" else None,
    )
    db.add(message)
    chat.last_message_at = utcnow()
    member.last_read_id = message.id or member.last_read_id
    db.flush()
    member.last_read_id = message.id
    member.last_delivered_id = message.id
    if attachment and attachment.get("url"):
        asset = db.query(FileAsset).filter(
            FileAsset.user_id == auth.user.id, FileAsset.url == attachment["url"]
        ).order_by(FileAsset.id.desc()).first()
        if asset and not asset.message_id:
            asset.message_id = message.id
    if sticker:
        recent = db.query(StickerRecent).filter(
            StickerRecent.user_id == auth.user.id, StickerRecent.sticker_id == sticker.id
        ).first()
        if recent:
            recent.used_at = utcnow()
        else:
            db.add(StickerRecent(user_id=auth.user.id, sticker_id=sticker.id))
    db.commit()
    db.refresh(message)
    await notify_message(db, chat, message)

    ai_message = None
    if chat.kind == "ai" and kind == "text" and text:
        history = _ai_history(db, chat.id)
        result = await ai_service.chat_reply(history, (auth.user.settings or {}).get("language", "ru"))
        ai_message = Message(
            chat_id=chat.id,
            sender_id=None,
            kind="text",
            text=result["text"][:12000],
            meta={"ai": True, "mode": result["mode"]},
        )
        db.add(ai_message)
        chat.last_message_at = utcnow()
        db.commit()
        db.refresh(ai_message)
        await notify_message(db, chat, ai_message)

    return {
        "message": message_dict(db, message, auth.user, chat),
        "ai_message": message_dict(db, ai_message, auth.user, chat) if ai_message else None,
    }


@router.patch("/messages/{message_id}")
async def edit_message(
    message_id: int, body: EditBody,
    auth: Auth = Depends(get_auth), db: Session = Depends(get_db),
):
    msg = db.get(Message, message_id)
    if not msg or msg.deleted_at:
        raise HTTPException(404, "message_not_found")
    chat, member = require_membership(db, msg.chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    if msg.sender_id != auth.user.id:
        raise HTTPException(403, "not_your_message")
    if msg.kind not in ("text", "ai"):
        raise HTTPException(400, "cannot_edit_media")
    msg.text = body.text.strip()
    msg.edited_at = utcnow()
    db.commit()
    await notify_message_update(db, chat, msg)
    return {"message": message_dict(db, msg, auth.user, chat)}


@router.delete("/messages/{message_id}")
async def delete_message(
    message_id: int, scope: str = "all",
    auth: Auth = Depends(get_auth), db: Session = Depends(get_db),
):
    msg = db.get(Message, message_id)
    if not msg:
        raise HTTPException(404, "message_not_found")
    chat, member = require_membership(db, msg.chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    if scope == "me":
        exists = db.query(MessageHidden.id).filter(
            MessageHidden.message_id == msg.id, MessageHidden.user_id == auth.user.id
        ).first()
        if not exists:
            db.add(MessageHidden(message_id=msg.id, user_id=auth.user.id))
            db.commit()
        return {"ok": True, "scope": "me"}
    if msg.sender_id != auth.user.id and not is_admin(member):
        raise HTTPException(403, "forbidden")
    if msg.deleted_at:
        return {"ok": True}
    msg.deleted_at = utcnow()
    msg.text = ""
    msg.attachment = None
    msg.is_pinned = False
    db.query(Reaction).filter(Reaction.message_id == msg.id).delete()
    db.commit()
    await notify_simple(db, chat, {
        "type": "message:delete", "chat_id": chat.id, "message_id": msg.id,
    })
    return {"ok": True, "scope": "all"}


@router.post("/messages/{message_id}/reactions")
async def react(
    message_id: int, body: ReactionBody,
    auth: Auth = Depends(get_auth), db: Session = Depends(get_db),
):
    msg = db.get(Message, message_id)
    if not msg or msg.deleted_at:
        raise HTTPException(404, "message_not_found")
    chat, member = require_membership(db, msg.chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    emoji = body.emoji.strip()
    existing = db.query(Reaction).filter(
        Reaction.message_id == msg.id, Reaction.user_id == auth.user.id
    ).first()
    if existing and existing.emoji == emoji:
        db.delete(existing)
        action = "removed"
    elif existing:
        existing.emoji = emoji
        action = "changed"
    else:
        db.add(Reaction(message_id=msg.id, user_id=auth.user.id, emoji=emoji))
        action = "added"
    db.commit()
    payload = {
        "type": "message:reaction", "chat_id": chat.id, "message_id": msg.id,
        "reactions": message_dict(db, msg, auth.user, chat)["reactions"],
        "user_id": auth.user.id, "action": action, "emoji": emoji,
    }
    await notify_simple(db, chat, payload)
    return {"ok": True, "action": action}


@router.post("/messages/{message_id}/pin")
async def pin_message(
    message_id: int, body: PinBody,
    auth: Auth = Depends(get_auth), db: Session = Depends(get_db),
):
    msg = db.get(Message, message_id)
    if not msg or msg.deleted_at:
        raise HTTPException(404, "message_not_found")
    chat, member = require_membership(db, msg.chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    if not can_pin(chat, member):
        raise HTTPException(403, "forbidden")
    msg.is_pinned = body.pinned
    msg.pinned_at = utcnow() if body.pinned else None
    msg.pinned_by = auth.user.id if body.pinned else None
    db.commit()
    await notify_message_update(db, chat, msg)
    return {"ok": True, "pinned": msg.is_pinned}


@router.post("/messages/{message_id}/forward")
async def forward_message(
    message_id: int, body: ForwardBody,
    auth: Auth = Depends(get_auth), db: Session = Depends(get_db),
):
    src = db.get(Message, message_id)
    if not src or src.deleted_at:
        raise HTTPException(404, "message_not_found")
    src_chat, src_member = require_membership(db, src.chat_id, auth.user.id)
    ensure_chat_visible(src_member, auth.hidden_ok)
    sender = db.get(User, src.sender_id) if src.sender_id else None
    forwarded_name = sender.name if sender else "TELEIBO AI"
    created = []
    for chat_id in body.chat_ids[:20]:
        chat = db.get(Chat, chat_id)
        member = membership(db, chat_id, auth.user.id) if chat else None
        if not chat or not member:
            continue
        if member.hidden and not auth.hidden_ok:
            continue
        if not can_send(chat, member):
            continue
        if chat.kind == "direct":
            peer = db.query(ChatMember).filter(
                ChatMember.chat_id == chat.id, ChatMember.user_id != auth.user.id
            ).first()
            if peer and blocked_between(db, auth.user.id, peer.user_id):
                continue
        copy = Message(
            chat_id=chat.id, sender_id=auth.user.id, kind=src.kind, text=src.text,
            attachment=dict(src.attachment) if src.attachment else None,
            forwarded_from_id=src.sender_id, forwarded_from_name=forwarded_name,
            meta={"forwarded": True},
        )
        db.add(copy)
        chat.last_message_at = utcnow()
        member.last_read_id = copy.id or member.last_read_id
        db.flush()
        member.last_read_id = copy.id
        member.last_delivered_id = copy.id
        created.append((chat, copy))
    db.commit()
    for chat, copy in created:
        db.refresh(copy)
        await notify_message(db, chat, copy)
    return {"forwarded": len(created), "messages": [message_dict(db, m, auth.user, c) for c, m in created]}


@router.post("/messages/{message_id}/view")
async def view_message(
    message_id: int,
    auth: Auth = Depends(get_auth), db: Session = Depends(get_db),
):
    msg = db.get(Message, message_id)
    if not msg or msg.deleted_at:
        raise HTTPException(404, "message_not_found")
    chat, member = require_membership(db, msg.chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    added = add_message_view(db, msg, auth.user.id)
    if added:
        db.commit()
        await notify_simple(db, chat, {
            "type": "message:views", "chat_id": chat.id, "message_id": msg.id,
            "views": msg.view_count,
        })
    return {"views": msg.view_count, "counted": added}


@router.post("/chats/{chat_id}/typing")
async def typing(
    chat_id: int, body: TypingBody,
    auth: Auth = Depends(get_auth), db: Session = Depends(get_db),
):
    chat, member = require_membership(db, chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    payload = {
        "type": "typing", "chat_id": chat.id, "user_id": auth.user.id,
        "name": auth.user.name, "state": body.state,
    }
    if member.hidden:
        await hub.send_chat(
            [uid for uid in [m.user_id for m in db.query(ChatMember).filter(
                ChatMember.chat_id == chat.id, ChatMember.user_id != auth.user.id
            ).all()]],
            payload, hidden_chat_id=chat.id, hidden_payload=None,
        )
    else:
        for row in db.query(ChatMember).filter(
            ChatMember.chat_id == chat.id, ChatMember.user_id != auth.user.id
        ).all():
            await hub.send_user(row.user_id, payload)
    return {"ok": True}


@router.get("/messages/search")
def search_messages(
    q: str,
    chat_id: int | None = None,
    auth: Auth = Depends(get_auth),
    db: Session = Depends(get_db),
):
    query = (q or "").strip()
    if len(query) < 2:
        return {"results": []}
    qs = (
        db.query(Message, Chat, ChatMember)
        .join(Chat, Chat.id == Message.chat_id)
        .join(ChatMember, and_(ChatMember.chat_id == Chat.id, ChatMember.user_id == auth.user.id))
        .filter(
            Message.deleted_at.is_(None),
            Message.text.ilike(f"%{query}%"),
        )
    )
    if not auth.hidden_ok:
        qs = qs.filter(ChatMember.hidden.is_(False))
    if chat_id:
        qs = qs.filter(Message.chat_id == chat_id)
    hidden_ids = db.query(MessageHidden.message_id).filter(MessageHidden.user_id == auth.user.id)
    qs = qs.filter(~Message.id.in_(hidden_ids))
    rows = qs.order_by(Message.id.desc()).limit(50).all()
    results = []
    for msg, chat, member in rows:
        results.append({
            "message": message_dict(db, msg, auth.user, chat),
            "chat": {
                "id": chat.id, "kind": chat.kind, "title": chat.title,
                "avatar_url": chat.avatar_url, "username": chat.username,
                "peer": chat_dict(db, chat, member, auth.user)["peer"] if chat.kind == "direct" else None,
            },
        })
    return {"results": results}
