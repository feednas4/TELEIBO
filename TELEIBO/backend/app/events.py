from __future__ import annotations

from sqlalchemy.orm import Session

from .models import Chat, ChatMember, Message, User
from .realtime import hub
from .services import chat_dict, message_dict


async def notify_message(db: Session, chat: Chat, message: Message) -> None:
    members = db.query(ChatMember).filter(ChatMember.chat_id == chat.id).all()
    for member in members:
        user = db.get(User, member.user_id)
        if not user:
            continue
        payload = {"type": "message:new", "message": message_dict(db, message, user, chat)}
        if member.hidden:
            await hub.send_chat(
                [member.user_id], payload, hidden_chat_id=chat.id,
                hidden_payload={
                    "type": "chat:activity", "chat_id": chat.id,
                    "message_id": message.id, "hidden": True,
                },
            )
        else:
            await hub.send_user(member.user_id, payload)


async def notify_message_update(db: Session, chat: Chat, message: Message, event: str = "message:update") -> None:
    members = db.query(ChatMember).filter(ChatMember.chat_id == chat.id).all()
    for member in members:
        user = db.get(User, member.user_id)
        if not user:
            continue
        payload = {"type": event, "message": message_dict(db, message, user, chat)}
        if member.hidden:
            await hub.send_chat(
                [member.user_id], payload, hidden_chat_id=chat.id,
                hidden_payload={"type": "chat:activity", "chat_id": chat.id, "message_id": message.id, "hidden": True},
            )
        else:
            await hub.send_user(member.user_id, payload)


async def notify_chat(db: Session, chat: Chat, event: str = "chat:update", extra: dict | None = None) -> None:
    members = db.query(ChatMember).filter(ChatMember.chat_id == chat.id).all()
    for member in members:
        user = db.get(User, member.user_id)
        if not user:
            continue
        payload = {"type": event, "chat": chat_dict(db, chat, member, user)}
        if extra:
            payload.update(extra)
        if member.hidden:
            await hub.send_chat(
                [member.user_id], payload, hidden_chat_id=chat.id,
                hidden_payload={"type": "chat:changed", "chat_id": chat.id, "hidden": True},
            )
        else:
            await hub.send_user(member.user_id, payload)


async def notify_simple(db: Session, chat: Chat, payload: dict, hidden_payload: dict | None = None) -> None:
    members = db.query(ChatMember).filter(ChatMember.chat_id == chat.id).all()
    for member in members:
        if member.hidden:
            await hub.send_chat(
                [member.user_id], payload, hidden_chat_id=chat.id,
                hidden_payload=hidden_payload or {"type": "chat:changed", "chat_id": chat.id, "hidden": True},
            )
        else:
            await hub.send_user(member.user_id, payload)
