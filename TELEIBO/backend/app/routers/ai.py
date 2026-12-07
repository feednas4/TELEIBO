from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from .. import ai_service
from ..database import get_db
from ..deps import Auth, get_auth
from ..models import Message, User
from ..services import ensure_chat_visible, require_membership

router = APIRouter(prefix="/api/ai", tags=["ai"])


class AssistBody(BaseModel):
    action: Literal["ask", "translate", "summarize", "fix", "compose", "explain"] = "ask"
    text: str = Field(min_length=1, max_length=12000)
    target_language: str = "ru"


class SummaryBody(BaseModel):
    chat_id: int
    limit: int = 80


@router.get("/status")
def status(auth: Auth = Depends(get_auth)):
    return ai_service.provider_info()


@router.post("/assist")
async def assist(body: AssistBody, auth: Auth = Depends(get_auth)):
    result = await ai_service.assist(body.action, body.text, body.target_language)
    return result


@router.post("/summarize-chat")
async def summarize_chat(body: SummaryBody, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    chat, member = require_membership(db, body.chat_id, auth.user.id)
    ensure_chat_visible(member, auth.hidden_ok)
    limit = max(10, min(body.limit, 200))
    rows = db.query(Message).filter(
        Message.chat_id == chat.id, Message.deleted_at.is_(None),
        Message.kind.in_(("text", "photo", "video", "file", "voice", "call")),
    ).order_by(Message.id.desc()).limit(limit).all()
    rows.reverse()
    if not rows:
        raise HTTPException(400, "nothing_to_summarize")
    lines = []
    for msg in rows:
        sender = db.get(User, msg.sender_id) if msg.sender_id else None
        name = sender.name if sender else "TELEIBO AI"
        content = msg.text or f"[{msg.kind}]"
        lines.append(f"{name}: {content}")
    transcript = "\n".join(lines)
    language = (auth.user.settings or {}).get("language", "ru")
    result = await ai_service.assist("summarize", transcript, language)
    result["messages"] = len(rows)
    result["chat_id"] = chat.id
    return result
