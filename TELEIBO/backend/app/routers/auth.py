from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..config import settings
from ..database import get_db
from ..deps import Auth, get_auth
from ..models import AuthSession, Chat, ChatMember, Message, User, utcnow
from ..security import (
    create_access_token, hash_secret, normalize_code, normalize_phone, normalize_username,
    public_id, sha256, valid_phone, valid_username, verify_secret,
)
from ..services import (
    ensure_username_available, get_user, me_payload, user_brief,
)
from ..storage import delete_user_assets, delete_url, save_avatar

router = APIRouter(prefix="/api/auth", tags=["auth"])

RESERVED = {
    "teleibo", "admin", "administrator", "support", "help", "root", "system",
    "teleibo_ai", "ai", "saved", "favorites", "official", "news", "security",
    "api", "settings", "chats", "channel", "group", "moderator", "owner",
}


class LoginBody(BaseModel):
    username: str | None = None
    phone: str | None = None
    password: str
    device_name: str | None = None


class RecoverBody(BaseModel):
    username: str
    recovery_code: str
    new_password: str = Field(min_length=8, max_length=128)


class PasswordBody(BaseModel):
    current_password: str
    new_password: str = Field(min_length=8, max_length=128)


def _create_session(db: Session, user: User, request: Request, device_name: str | None = None) -> tuple[str, AuthSession]:
    ua = request.headers.get("user-agent", "")[:180]
    device = (device_name or ua or "TELEIBO Web")[:240]
    session = AuthSession(
        user_id=user.id,
        token_hash="pending",
        device=device,
        ip=(request.headers.get("x-forwarded-for", "").split(",")[0].strip() or (request.client.host if request.client else ""))[:60],
        expires_at=utcnow() + timedelta(days=settings.token_ttl_days),
    )
    db.add(session)
    db.flush()
    token = create_access_token(user.id, session.id)
    session.token_hash = sha256(token)
    db.commit()
    return token, session


def _validate_registration(name: str, username: str, password: str) -> tuple[str, str]:
    name = (name or "").strip()
    username = normalize_username(username)
    if not (1 <= len(name) <= 64):
        raise HTTPException(400, "invalid_name")
    if not valid_username(username):
        raise HTTPException(400, "invalid_username")
    if username in RESERVED:
        raise HTTPException(400, "username_reserved")
    if not (8 <= len(password or "") <= 128):
        raise HTTPException(400, "weak_password")
    return name, username


@router.post("/register", status_code=201)
async def register(
    request: Request,
    name: str = Form(...),
    username: str = Form(...),
    password: str = Form(...),
    phone: str | None = Form(default=None),
    device_name: str | None = Form(default=None),
    avatar: UploadFile | None = File(default=None),
    db: Session = Depends(get_db),
):
    name, username = _validate_registration(name, username, password)
    ensure_username_available(db, username)
    normalized_phone = normalize_phone(phone) if phone else None
    if normalized_phone:
        if not valid_phone(normalized_phone):
            raise HTTPException(400, "invalid_phone")
        if db.query(User.id).filter(User.phone == normalized_phone).first():
            raise HTTPException(409, "phone_taken")
    user = User(
        public_id="pending",
        name=name,
        username=username,
        phone=normalized_phone,
        password_hash=hash_secret(password),
        bio="",
    )
    for _ in range(12):
        candidate = public_id()
        if not db.query(User.id).filter(User.public_id == candidate).first():
            user.public_id = candidate
            break
    if user.public_id == "pending":
        raise HTTPException(500, "id_generation_failed")
    recovery_code = None
    from ..security import new_recovery_code
    recovery_code = new_recovery_code()
    user.recovery_hash = hash_secret(normalize_code(recovery_code))
    db.add(user)
    db.commit()
    db.refresh(user)

    if avatar is not None:
        try:
            await save_avatar(db, user, avatar)
        except HTTPException:
            raise
        except Exception:
            pass

    saved = Chat(kind="saved", title="Saved messages", owner_id=user.id, permissions={}, settings={})
    ai = Chat(kind="ai", title="TELEIBO AI", owner_id=user.id, permissions={}, settings={})
    db.add_all([saved, ai])
    db.flush()
    db.add_all([
        ChatMember(chat_id=saved.id, user_id=user.id, role="owner", pinned=True),
        ChatMember(chat_id=ai.id, user_id=user.id, role="owner", pinned=True),
    ])
    db.add(Message(
        chat_id=ai.id, sender_id=None, kind="text",
        text=(
            f"Привет, {user.name}! Я TELEIBO AI — встроенный помощник.\n\n"
            "Я могу ответить на вопрос, перевести текст, сделать краткое содержание переписки, "
            "исправить ошибки или помочь написать сообщение. Просто напишите мне."
        ),
    ))
    saved.last_message_at = utcnow()
    ai.last_message_at = utcnow()
    db.commit()

    token, session = _create_session(db, user, request, device_name)
    return {
        "token": token,
        "recovery_code": recovery_code,
        "me": me_payload(db, user, session.id),
    }


@router.post("/login")
def login(body: LoginBody, request: Request, db: Session = Depends(get_db)):
    user = None
    if body.phone:
        phone = normalize_phone(body.phone)
        if not valid_phone(phone):
            raise HTTPException(400, "invalid_phone")
        digits = phone.lstrip("+")
        user = db.query(User).filter(User.phone.in_({phone, digits, f"+{digits}"})).first()
        if user is None and len(digits) >= 7:
            user = db.query(User).filter(User.phone.like(f"%{digits}")).order_by(User.id).first()
    if user is None and body.username:
        username = normalize_username(body.username)
        user = db.query(User).filter(User.username == username).first()
    if not user or user.is_deleted or not verify_secret(body.password, user.password_hash):
        raise HTTPException(401, "invalid_credentials")
    token, session = _create_session(db, user, request, body.device_name)
    user.last_seen = utcnow()
    db.commit()
    return {"token": token, "me": me_payload(db, user, session.id)}


@router.post("/logout")
def logout(auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    auth.session.revoked = True
    db.commit()
    return {"ok": True}


@router.get("/me")
def me(auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    return me_payload(db, auth.user, auth.session.id)


@router.get("/username")
def check_username(value: str, db: Session = Depends(get_db)):
    username = normalize_username(value)
    if not valid_username(username):
        return {"available": False, "reason": "invalid"}
    if username in RESERVED:
        return {"available": False, "reason": "reserved"}
    taken = db.query(User.id).filter(User.username == username).first() is not None
    return {"available": not taken, "reason": "taken" if taken else None}


@router.post("/recover")
def recover(body: RecoverBody, db: Session = Depends(get_db)):
    username = normalize_username(body.username)
    user = db.query(User).filter(User.username == username).first()
    if not user or user.is_deleted or not user.recovery_hash:
        raise HTTPException(400, "recovery_failed")
    if not verify_secret(normalize_code(body.recovery_code), user.recovery_hash):
        raise HTTPException(400, "recovery_failed")
    user.password_hash = hash_secret(body.new_password)
    from ..security import new_recovery_code
    new_code = new_recovery_code()
    user.recovery_hash = hash_secret(normalize_code(new_code))
    for session in db.query(AuthSession).filter(AuthSession.user_id == user.id).all():
        session.revoked = True
    db.commit()
    return {"ok": True, "recovery_code": new_code}


@router.post("/password")
def change_password(body: PasswordBody, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    if not verify_secret(body.current_password, auth.user.password_hash):
        raise HTTPException(400, "wrong_password")
    auth.user.password_hash = hash_secret(body.new_password)
    for session in db.query(AuthSession).filter(
        AuthSession.user_id == auth.user.id, AuthSession.id != auth.session.id
    ).all():
        session.revoked = True
    db.commit()
    return {"ok": True}


@router.get("/sessions")
def sessions(auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    rows = db.query(AuthSession).filter(
        AuthSession.user_id == auth.user.id, AuthSession.revoked.is_(False)
    ).order_by(AuthSession.last_active.desc()).all()
    return {
        "sessions": [
            {
                "id": s.id,
                "device": s.device,
                "ip": s.ip,
                "created_at": s.created_at.isoformat() + "Z",
                "last_active": s.last_active.isoformat() + "Z",
                "current": s.id == auth.session.id,
            }
            for s in rows
        ]
    }


@router.delete("/sessions/{session_id}")
def revoke_session(session_id: int, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    session = db.get(AuthSession, session_id)
    if not session or session.user_id != auth.user.id:
        raise HTTPException(404, "session_not_found")
    session.revoked = True
    db.commit()
    return {"ok": True}


@router.post("/sessions/revoke-others")
def revoke_other_sessions(auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    rows = db.query(AuthSession).filter(
        AuthSession.user_id == auth.user.id,
        AuthSession.id != auth.session.id,
        AuthSession.revoked.is_(False),
    ).all()
    for session in rows:
        session.revoked = True
    db.commit()
    return {"ok": True, "revoked": len(rows)}


class DeleteAccountBody(BaseModel):
    password: str


@router.post("/delete-account")
def delete_account(body: DeleteAccountBody, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    if not verify_secret(body.password, auth.user.password_hash):
        raise HTTPException(400, "wrong_password")
    user = auth.user
    delete_user_assets(db, user.id)
    delete_url(user.avatar_url)
    user.is_deleted = True
    user.name = "Удалённый аккаунт"
    user.username = f"deleted_{user.id}"
    user.avatar_url = None
    user.bio = ""
    user.password_hash = hash_secret(sha256(f"{user.id}-{utcnow().isoformat()}"))
    user.recovery_hash = None
    user.pin_hash = None
    for session in db.query(AuthSession).filter(AuthSession.user_id == user.id).all():
        session.revoked = True
    db.commit()
    return {"ok": True}
