from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import or_
from sqlalchemy.orm import Session

from ..config import settings
from ..database import get_db
from ..deps import Auth, get_auth
from ..events import notify_message
from ..models import Call, CallParticipant, Chat, ChatMember, Message, User, utcnow
from ..realtime import hub
from ..services import (
    blocked_between, call_dict, ensure_chat_visible, require_membership, user_brief,
)

router = APIRouter(prefix="/api/calls", tags=["calls"])


class StartBody(BaseModel):
    chat_id: int
    kind: Literal["audio", "video"] = "audio"


def ice_config() -> dict:
    servers = [{"urls": url} for url in settings.stun_urls]
    if settings.turn_url:
        servers.append({
            "urls": settings.turn_url,
            "username": settings.turn_username,
            "credential": settings.turn_password,
        })
    return {"iceServers": servers}


@router.get("/ice")
def ice(auth: Auth = Depends(get_auth)):
    return ice_config()


@router.get("")
def history(auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    rows = (
        db.query(Call)
        .join(ChatMember, ChatMember.chat_id == Call.chat_id)
        .filter(ChatMember.user_id == auth.user.id)
        .order_by(Call.id.desc())
        .limit(60)
        .all()
    )
    return {"calls": [call_dict(db, call, auth.user.id) for call in rows]}


@router.get("/{call_id}")
def get_call(call_id: int, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    call = db.get(Call, call_id)
    if not call:
        raise HTTPException(404, "call_not_found")
    participant = db.query(CallParticipant).filter(
        CallParticipant.call_id == call.id, CallParticipant.user_id == auth.user.id
    ).first()
    if not participant:
        raise HTTPException(403, "not_in_call")
    return {"call": call_dict(db, call, auth.user.id), "ice": ice_config()}


@router.post("/start")
async def start_call(body: StartBody, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    chat, member = require_membership(db, body.chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    if chat.kind != "direct":
        raise HTTPException(400, "calls_direct_only")
    peer_row = db.query(ChatMember).filter(
        ChatMember.chat_id == chat.id, ChatMember.user_id != auth.user.id
    ).first()
    if not peer_row:
        raise HTTPException(400, "peer_not_found")
    peer = db.get(User, peer_row.user_id)
    if not peer or peer.is_deleted:
        raise HTTPException(400, "peer_not_found")
    if blocked_between(db, auth.user.id, peer.id):
        raise HTTPException(403, "blocked")
    active = db.query(Call).filter(
        Call.chat_id == chat.id, Call.status.in_(("ringing", "active"))
    ).order_by(Call.id.desc()).first()
    if active:
        if (utcnow() - active.created_at).total_seconds() > 120:
            active.status = "missed"
            active.ended_at = utcnow()
            db.commit()
        else:
            raise HTTPException(409, "already_in_call")
    call = Call(chat_id=chat.id, initiator_id=auth.user.id, kind=body.kind, status="ringing")
    db.add(call)
    db.flush()
    db.add_all([
        CallParticipant(call_id=call.id, user_id=auth.user.id, state="joined", joined_at=utcnow()),
        CallParticipant(call_id=call.id, user_id=peer.id, state="invited"),
    ])
    db.commit()
    db.refresh(call)
    payload = {
        "type": "call:incoming",
        "call": call_dict(db, call, peer.id),
        "from": user_brief(db, auth.user, peer.id, include_bio=True),
        "ice": ice_config(),
    }
    await hub.send_user(peer.id, payload)
    await hub.send_user(auth.user.id, {"type": "call:ringing", "call": call_dict(db, call, auth.user.id)})
    return {"call": call_dict(db, call, auth.user.id), "ice": ice_config()}


@router.post("/{call_id}/accept")
async def accept_call(call_id: int, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    call = db.get(Call, call_id)
    if not call:
        raise HTTPException(404, "call_not_found")
    participant = db.query(CallParticipant).filter(
        CallParticipant.call_id == call.id, CallParticipant.user_id == auth.user.id
    ).first()
    if not participant:
        raise HTTPException(403, "not_in_call")
    if call.status not in ("ringing", "active"):
        raise HTTPException(409, "call_finished")
    if call.initiator_id == auth.user.id:
        raise HTTPException(400, "initiator_cannot_accept")
    if call.status == "ringing":
        call.status = "active"
        call.started_at = utcnow()
        participant.state = "joined"
        participant.joined_at = utcnow()
        db.commit()
        await hub.send_user(call.initiator_id, {
            "type": "call:accepted",
            "call": call_dict(db, call, call.initiator_id),
            "by": user_brief(db, auth.user, call.initiator_id),
        })
    return {"call": call_dict(db, call, auth.user.id), "ice": ice_config()}


async def _finish(db: Session, call: Call, status: str, actor_id: int) -> None:
    if call.status in ("ended", "missed", "rejected"):
        return
    call.status = status
    call.ended_at = utcnow()
    if call.started_at:
        call.duration = max(0, int((call.ended_at - call.started_at).total_seconds()))
    for participant in db.query(CallParticipant).filter(CallParticipant.call_id == call.id).all():
        if participant.state == "joined":
            participant.state = "left"
            participant.left_at = utcnow()
        elif participant.state == "invited":
            participant.state = "missed" if status == "missed" else "rejected"
    chat = db.get(Chat, call.chat_id)
    message = Message(
        chat_id=call.chat_id,
        sender_id=call.initiator_id,
        kind="call",
        text="",
        meta={
            "call_id": call.id,
            "call_kind": call.kind,
            "status": status,
            "duration": call.duration,
            "actor_id": actor_id,
        },
    )
    db.add(message)
    if chat:
        chat.last_message_at = utcnow()
    db.commit()
    db.refresh(message)
    if chat:
        await notify_message(db, chat, message)
    for participant in db.query(CallParticipant).filter(CallParticipant.call_id == call.id).all():
        await hub.send_user(participant.user_id, {
            "type": "call:ended",
            "call": call_dict(db, call, participant.user_id),
        })


@router.post("/{call_id}/reject")
async def reject_call(call_id: int, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    call = db.get(Call, call_id)
    if not call:
        raise HTTPException(404, "call_not_found")
    participant = db.query(CallParticipant).filter(
        CallParticipant.call_id == call.id, CallParticipant.user_id == auth.user.id
    ).first()
    if not participant:
        raise HTTPException(403, "not_in_call")
    if call.initiator_id == auth.user.id:
        raise HTTPException(400, "initiator_cannot_reject")
    await _finish(db, call, "rejected", auth.user.id)
    return {"ok": True}


@router.post("/{call_id}/end")
async def end_call(call_id: int, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    call = db.get(Call, call_id)
    if not call:
        raise HTTPException(404, "call_not_found")
    participant = db.query(CallParticipant).filter(
        CallParticipant.call_id == call.id, CallParticipant.user_id == auth.user.id
    ).first()
    if not participant:
        raise HTTPException(403, "not_in_call")
    status = "ended" if call.status == "active" else "missed"
    await _finish(db, call, status, auth.user.id)
    return {"ok": True, "status": status}
