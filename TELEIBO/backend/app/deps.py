from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone

from fastapi import Depends, Header, HTTPException
from sqlalchemy.orm import Session

from .database import get_db
from .models import AuthSession, User, utcnow
from .security import decode_token, sha256
from .services import hidden_token_ok


@dataclass
class Auth:
    user: User
    session: AuthSession
    token: str
    hidden_ok: bool = False


def get_auth(
    authorization: str | None = Header(default=None),
    x_hidden_token: str | None = Header(default=None),
    db: Session = Depends(get_db),
) -> Auth:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(401, "not_authenticated")
    token = authorization.split(" ", 1)[1].strip()
    data = decode_token(token)
    if not data or data.get("typ") != "access":
        raise HTTPException(401, "invalid_token")
    try:
        user_id = int(data.get("sub", "0"))
        session_id = int(data.get("sid", "0"))
    except (TypeError, ValueError):
        raise HTTPException(401, "invalid_token")
    session = db.get(AuthSession, session_id)
    if not session or session.user_id != user_id or session.revoked:
        raise HTTPException(401, "session_revoked")
    if session.token_hash != sha256(token):
        raise HTTPException(401, "invalid_token")
    if session.expires_at < utcnow():
        raise HTTPException(401, "session_expired")
    user = db.get(User, user_id)
    if not user or user.is_deleted:
        raise HTTPException(401, "account_unavailable")
    now = utcnow()
    if not session.last_active or (now - session.last_active).total_seconds() > 45:
        session.last_active = now
        user.last_seen = now
        db.commit()
    hidden_ok = hidden_token_ok(x_hidden_token, user, session.id)
    return Auth(user=user, session=session, token=token, hidden_ok=hidden_ok)


def client_ip(request) -> str:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"
