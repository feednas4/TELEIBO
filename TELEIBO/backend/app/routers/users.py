from __future__ import annotations

import re

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import or_
from sqlalchemy.orm import Session

from ..database import get_db
from ..deps import Auth, get_auth
from ..models import Block, Chat, ChatMember, User, utcnow
from ..security import (
    create_hidden_token, hash_secret, normalize_phone, normalize_username,
    valid_phone, valid_username, verify_secret,
)
from ..services import (
    blocked_between, ensure_username_available, get_user, me_payload, user_brief,
)
from ..storage import clear_orphans, delete_url, save_avatar, user_storage

router = APIRouter(prefix="/api/users", tags=["users"])

RESERVED = {
    "teleibo", "admin", "administrator", "support", "help", "root", "system",
    "teleibo_ai", "ai", "saved", "favorites", "official", "news", "security",
    "api", "settings", "chats", "channel", "group", "moderator", "owner",
}


def direct_chat_id(db: Session, a: int, b: int) -> int | None:
    row = db.query(Chat.id).filter(Chat.direct_key == f"{min(a, b)}:{max(a, b)}").first()
    return row[0] if row else None


def _can_message(db: Session, owner: User, viewer_id: int) -> bool:
    if owner.id == viewer_id:
        return True
    if blocked_between(db, owner.id, viewer_id):
        return False
    mode = (owner.privacy or {}).get("messages", "everybody")
    if mode == "nobody":
        return False
    if mode == "contacts":
        return direct_chat_id(db, owner.id, viewer_id) is not None
    return True


@router.get("/search")
def search_users(q: str = "", auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    query = (q or "").strip().lstrip("@")
    if len(query) < 2:
        return {"users": []}
    like = f"%{query.lower()}%"
    rows = db.query(User).filter(
        User.is_deleted.is_(False),
        User.id != auth.user.id,
        or_(User.username.ilike(like), User.name.ilike(like), User.public_id.ilike(like)),
    ).order_by(User.username.asc()).limit(24).all()
    blocked_ids = {
        r[0] for r in db.query(Block.blocked_id).filter(Block.user_id == auth.user.id).all()
    } | {
        r[0] for r in db.query(Block.user_id).filter(Block.blocked_id == auth.user.id).all()
    }
    out = []
    for user in rows:
        if user.id in blocked_ids:
            continue
        data = user_brief(db, user, auth.user.id, include_bio=True)
        data["chat_id"] = direct_chat_id(db, auth.user.id, user.id)
        data["can_message"] = _can_message(db, user, auth.user.id)
        out.append(data)
    return {"users": out}


@router.get("/blocked")
def blocked_users(auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    rows = db.query(Block).filter(Block.user_id == auth.user.id).order_by(Block.created_at.desc()).all()
    users = []
    for row in rows:
        user = db.get(User, row.blocked_id)
        if user:
            users.append(user_brief(db, user, auth.user.id, include_bio=True))
    return {"users": users}


@router.get("/{user_id}")
def get_profile(user_id: int, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    user = get_user(db, user_id)
    data = user_brief(db, user, auth.user.id, include_bio=True)
    data["chat_id"] = direct_chat_id(db, auth.user.id, user.id)
    data["can_message"] = _can_message(db, user, auth.user.id)
    data["is_blocked"] = db.query(Block.id).filter(
        Block.user_id == auth.user.id, Block.blocked_id == user.id
    ).first() is not None
    data["common_chats"] = int(
        db.query(ChatMember.chat_id).filter(ChatMember.user_id == user.id).filter(
            ChatMember.chat_id.in_(
                db.query(ChatMember.chat_id).filter(ChatMember.user_id == auth.user.id)
            )
        ).count()
    )
    return {"user": data}


class ProfileBody(BaseModel):
    name: str | None = None
    username: str | None = None
    bio: str | None = None
    phone: str | None = None


@router.patch("/me")
def update_profile(body: ProfileBody, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    user = auth.user
    if body.name is not None:
        name = body.name.strip()
        if not (1 <= len(name) <= 64):
            raise HTTPException(400, "invalid_name")
        user.name = name
    if body.bio is not None:
        user.bio = body.bio.strip()[:280]
    if body.phone is not None:
        phone = normalize_phone(body.phone)
        if phone and not valid_phone(phone):
            raise HTTPException(400, "invalid_phone")
        if phone and phone != user.phone:
            taken = db.query(User.id).filter(User.phone == phone, User.id != user.id).first()
            if taken:
                raise HTTPException(409, "phone_taken")
        user.phone = phone or None
    if body.username is not None:
        username = normalize_username(body.username)
        if username != user.username:
            if not valid_username(username):
                raise HTTPException(400, "invalid_username")
            if username in RESERVED:
                raise HTTPException(400, "username_reserved")
            ensure_username_available(db, username, exclude_id=user.id)
            user.username = username
            user.username_changed_at = utcnow()
    db.commit()
    return me_payload(db, user, auth.session.id)


@router.post("/me/avatar")
async def upload_avatar(
    file: UploadFile = File(...),
    auth: Auth = Depends(get_auth),
    db: Session = Depends(get_db),
):
    url = await save_avatar(db, auth.user, file)
    return {"avatar_url": url, "me": me_payload(db, auth.user, auth.session.id)}


@router.delete("/me/avatar")
def remove_avatar(auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    old = auth.user.avatar_url
    auth.user.avatar_url = None
    db.commit()
    delete_url(old)
    return {"ok": True, "me": me_payload(db, auth.user, auth.session.id)}


THEMES = {"light", "dark", "system"}
WALLPAPERS = {"aurora", "midnight", "paper", "crimson", "forest", "ocean", "none", "custom"}
LANGS = {"ru", "en", "uz"}


class SettingsBody(BaseModel):
    theme: str | None = None
    accent: str | None = None
    font_size: int | None = None
    wallpaper: str | None = None
    language: str | None = None
    sounds: bool | None = None
    desktop_notifications: bool | None = None
    message_preview: bool | None = None
    hide_notification_content: bool | None = None
    hidden_auto_lock: int | None = None
    send_on_enter: bool | None = None
    reduced_motion: bool | None = None
    pinch_zoom: bool | None = None


@router.get("/me/settings")
def get_settings(auth: Auth = Depends(get_auth)):
    return {"settings": auth.user.settings or {}, "privacy": auth.user.privacy or {}}


@router.patch("/me/settings")
def update_settings(body: SettingsBody, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    current = dict(auth.user.settings or {})
    updates = body.model_dump(exclude_none=True)
    if "theme" in updates and updates["theme"] not in THEMES:
        raise HTTPException(400, "invalid_theme")
    if "accent" in updates and not re.match(r"^#[0-9a-fA-F]{6}$", updates["accent"]):
        raise HTTPException(400, "invalid_accent")
    if "font_size" in updates and not (12 <= int(updates["font_size"]) <= 22):
        raise HTTPException(400, "invalid_font_size")
    if "wallpaper" in updates and updates["wallpaper"] not in WALLPAPERS:
        raise HTTPException(400, "invalid_wallpaper")
    if "language" in updates and updates["language"] not in LANGS:
        raise HTTPException(400, "invalid_language")
    if "hidden_auto_lock" in updates and not (0 <= int(updates["hidden_auto_lock"]) <= 120):
        raise HTTPException(400, "invalid_auto_lock")
    current.update(updates)
    auth.user.settings = current
    db.commit()
    return {"settings": current}


class PrivacyBody(BaseModel):
    last_seen: str | None = None
    online: str | None = None
    messages: str | None = None
    groups: str | None = None


@router.patch("/me/privacy")
def update_privacy(body: PrivacyBody, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    allowed = {"everybody", "contacts", "nobody"}
    updates = body.model_dump(exclude_none=True)
    for key, value in updates.items():
        if value not in allowed:
            raise HTTPException(400, f"invalid_{key}")
    current = dict(auth.user.privacy or {})
    current.update(updates)
    auth.user.privacy = current
    db.commit()
    return {"privacy": current}


class PinBody(BaseModel):
    pin: str = Field(min_length=4, max_length=8)
    password: str


class PinVerifyBody(BaseModel):
    pin: str


class PasswordOnly(BaseModel):
    password: str


@router.post("/me/pin")
def set_pin(body: PinBody, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    if not re.match(r"^\d{4,8}$", body.pin):
        raise HTTPException(400, "invalid_pin")
    if not verify_secret(body.password, auth.user.password_hash):
        raise HTTPException(400, "wrong_password")
    auth.user.pin_hash = hash_secret(body.pin)
    db.commit()
    return {"ok": True}


@router.delete("/me/pin")
def remove_pin(body: PasswordOnly, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    if not verify_secret(body.password, auth.user.password_hash):
        raise HTTPException(400, "wrong_password")
    auth.user.pin_hash = None
    for member in db.query(ChatMember).filter(ChatMember.user_id == auth.user.id, ChatMember.hidden.is_(True)).all():
        member.hidden = False
    db.commit()
    return {"ok": True}


@router.post("/me/pin/verify")
def verify_pin(body: PinVerifyBody, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    if not auth.user.pin_hash:
        raise HTTPException(400, "pin_not_set")
    if not verify_secret(body.pin, auth.user.pin_hash):
        raise HTTPException(400, "wrong_pin")
    hidden_ids = [
        r[0] for r in db.query(ChatMember.chat_id).filter(
            ChatMember.user_id == auth.user.id, ChatMember.hidden.is_(True)
        ).all()
    ]
    token = create_hidden_token(auth.user.id, auth.session.id)
    return {"hidden_token": token, "chat_ids": hidden_ids, "expires_in": 60 * 15}


@router.get("/me/storage")
def storage(auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    return user_storage(db, auth.user.id)


@router.post("/me/storage/clean")
def clean_storage(auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    removed = clear_orphans(db, auth.user.id)
    return {"removed": removed, "storage": user_storage(db, auth.user.id)}


@router.post("/{user_id}/block")
def block_user(user_id: int, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    if user_id == auth.user.id:
        raise HTTPException(400, "cannot_block_self")
    get_user(db, user_id)
    exists = db.query(Block).filter(Block.user_id == auth.user.id, Block.blocked_id == user_id).first()
    if not exists:
        db.add(Block(user_id=auth.user.id, blocked_id=user_id))
        db.commit()
    return {"ok": True, "blocked": True}


@router.delete("/{user_id}/block")
def unblock_user(user_id: int, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    row = db.query(Block).filter(Block.user_id == auth.user.id, Block.blocked_id == user_id).first()
    if row:
        db.delete(row)
        db.commit()
    return {"ok": True, "blocked": False}
