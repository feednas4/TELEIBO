from __future__ import annotations

import json
import time

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from sqlalchemy.orm import Session

from ..database import SessionLocal
from ..models import AuthSession, Call, CallParticipant, ChatMember, User, utcnow
from ..realtime import Connection, hub
from ..security import decode_token, sha256, verify_secret
from ..services import iso, membership, related_user_ids, user_brief

router = APIRouter()


def _authenticate(token: str) -> tuple[User, AuthSession] | None:
    data = decode_token(token)
    if not data or data.get("typ") != "access":
        return None
    try:
        user_id = int(data.get("sub", "0"))
        session_id = int(data.get("sid", "0"))
    except (TypeError, ValueError):
        return None
    db = SessionLocal()
    try:
        session = db.get(AuthSession, session_id)
        if not session or session.user_id != user_id or session.revoked:
            return None
        if session.token_hash != sha256(token):
            return None
        if session.expires_at < utcnow():
            return None
        user = db.get(User, user_id)
        if not user or user.is_deleted:
            return None
        db.expunge(user)
        db.expunge(session)
        return user, session
    finally:
        db.close()


async def _presence(db: Session, user: User, online: bool) -> None:
    if not online:
        user.last_seen = utcnow()
        db.commit()
    payload = {
        "type": "presence",
        "user_id": user.id,
        "online": online,
        "last_seen": iso(user.last_seen),
    }
    for uid in related_user_ids(db, user.id):
        await hub.send_user(uid, payload)
    await hub.send_user(user.id, payload)


async def _typing(db: Session, conn: Connection, data: dict) -> None:
    try:
        chat_id = int(data.get("chat_id"))
    except (TypeError, ValueError):
        return
    chat, member = None, membership(db, chat_id, conn.user_id)
    if not member:
        return
    if member.hidden and chat_id not in conn.unlocked_hidden:
        return
    payload = {
        "type": "typing", "chat_id": chat_id, "user_id": conn.user_id,
        "name": conn.user_id, "state": bool(data.get("state")),
    }
    user = db.get(User, conn.user_id)
    if user:
        payload["name"] = user.name
    recipients = [
        row.user_id for row in db.query(ChatMember).filter(
            ChatMember.chat_id == chat_id, ChatMember.user_id != conn.user_id
        ).all()
    ]
    if member.hidden:
        await hub.send_chat(recipients, payload, hidden_chat_id=chat_id, hidden_payload=None)
    else:
        await hub.send_users(recipients, payload)


async def _read(db: Session, conn: Connection, data: dict) -> None:
    try:
        chat_id = int(data.get("chat_id"))
        message_id = int(data.get("message_id"))
    except (TypeError, ValueError):
        return
    member = membership(db, chat_id, conn.user_id)
    if not member:
        return
    if member.hidden and chat_id not in conn.unlocked_hidden:
        return
    changed = False
    if message_id > (member.last_read_id or 0):
        member.last_read_id = message_id
        changed = True
    if message_id > (member.last_delivered_id or 0):
        member.last_delivered_id = message_id
    db.commit()
    if not changed:
        return
    payload = {
        "type": "read", "chat_id": chat_id, "user_id": conn.user_id,
        "message_id": member.last_read_id,
    }
    recipients = [
        row.user_id for row in db.query(ChatMember).filter(
            ChatMember.chat_id == chat_id, ChatMember.user_id != conn.user_id
        ).all()
    ]
    if member.hidden:
        await hub.send_chat(recipients, payload, hidden_chat_id=chat_id, hidden_payload=None)
    else:
        await hub.send_users(recipients, payload)
    await hub.send_user(conn.user_id, {
        "type": "chat:read", "chat_id": chat_id, "message_id": member.last_read_id,
    }, exclude=conn)


async def _delivered(db: Session, conn: Connection, data: dict) -> None:
    try:
        chat_id = int(data.get("chat_id"))
        message_id = int(data.get("message_id"))
    except (TypeError, ValueError):
        return
    member = membership(db, chat_id, conn.user_id)
    if not member:
        return
    if member.hidden and chat_id not in conn.unlocked_hidden:
        return
    if message_id <= (member.last_delivered_id or 0):
        return
    member.last_delivered_id = message_id
    if message_id > (member.last_read_id or 0):
        pass
    db.commit()
    payload = {
        "type": "delivered", "chat_id": chat_id, "user_id": conn.user_id,
        "message_id": message_id,
    }
    recipients = [
        row.user_id for row in db.query(ChatMember).filter(
            ChatMember.chat_id == chat_id, ChatMember.user_id != conn.user_id
        ).all()
    ]
    if member.hidden:
        await hub.send_chat(recipients, payload, hidden_chat_id=chat_id, hidden_payload=None)
    else:
        await hub.send_users(recipients, payload)


async def _hidden_unlock(db: Session, conn: Connection, data: dict) -> None:
    user = db.get(User, conn.user_id)
    if user:
        db.refresh(user)
    if not user or not user.pin_hash:
        await conn.send({"type": "hidden:error", "error": "pin_not_set"})
        return
    pin = str(data.get("pin") or "")
    if not verify_secret(pin, user.pin_hash):
        await conn.send({"type": "hidden:error", "error": "wrong_pin"})
        return
    chat_ids = [
        row[0] for row in db.query(ChatMember.chat_id).filter(
            ChatMember.user_id == conn.user_id, ChatMember.hidden.is_(True)
        ).all()
    ]
    hub.unlock_chats(conn, chat_ids)
    await conn.send({"type": "hidden:unlocked", "chat_ids": chat_ids})


async def _call_signal(db: Session, conn: Connection, data: dict) -> None:
    event = data.get("type")
    try:
        call_id = int(data.get("call_id"))
        to = int(data.get("to"))
    except (TypeError, ValueError):
        return
    call = db.get(Call, call_id)
    if not call or call.status in ("ended", "missed", "rejected"):
        return
    participants = {
        row.user_id for row in db.query(CallParticipant).filter(
            CallParticipant.call_id == call.id
        ).all()
    }
    if conn.user_id not in participants or to not in participants:
        return
    await hub.send_user(to, {
        "type": event,
        "call_id": call.id,
        "from": conn.user_id,
        "payload": data.get("payload"),
    })


@router.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    token = ws.query_params.get("token", "")
    auth = _authenticate(token)
    await ws.accept()
    if not auth:
        await ws.close(code=4401)
        return
    user, session = auth
    db = SessionLocal()
    conn = await hub.connect(user.id, ws)
    try:
        db_user = db.get(User, user.id)
        if not db_user:
            await ws.close(code=4401)
            return
        db_user.last_seen = utcnow()
        db.commit()
        await conn.send({"type": "ready", "user_id": user.id, "server_time": iso(utcnow())})
        related = related_user_ids(db, user.id)
        await conn.send({
            "type": "presence:list",
            "user_ids": [uid for uid in related if hub.is_online(uid)],
        })
        if len(hub.connections.get(user.id, set())) == 1:
            await _presence(db, db_user, True)

        bucket = 0
        window = time.monotonic()
        while True:
            raw = await ws.receive_text()
            now = time.monotonic()
            if now - window > 1:
                window = now
                bucket = 0
            bucket += 1
            if bucket > 40:
                await conn.send({"type": "error", "error": "rate_limited"})
                continue
            try:
                data = json.loads(raw)
            except json.JSONDecodeError:
                continue
            if not isinstance(data, dict):
                continue
            event = data.get("type")
            if event == "ping":
                await conn.send({"type": "pong", "t": data.get("t")})
            elif event == "typing":
                await _typing(db, conn, data)
            elif event == "read":
                await _read(db, conn, data)
            elif event == "delivered":
                await _delivered(db, conn, data)
            elif event == "hidden:unlock":
                await _hidden_unlock(db, conn, data)
            elif event == "hidden:lock":
                hub.lock_chats(conn)
                await conn.send({"type": "hidden:locked"})
            elif event in ("call:offer", "call:answer", "call:ice"):
                await _call_signal(db, conn, data)
            elif event == "call:reject":
                await _call_signal(db, conn, data)
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        db.close()
        offline = await hub.disconnect(conn)
        if offline:
            db2 = SessionLocal()
            try:
                db_user = db2.get(User, user.id)
                if db_user:
                    db_user.last_seen = utcnow()
                    db2.commit()
                    await _presence(db2, db_user, False)
            finally:
                db2.close()
