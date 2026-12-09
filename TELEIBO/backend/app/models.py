from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import (
    JSON, Boolean, Column, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint, Index
)
from sqlalchemy.orm import relationship

from .database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def default_settings() -> dict:
    return {
        "theme": "system",
        "accent": "#e5484d",
        "font_size": 16,
        "wallpaper": "aurora",
        "language": "ru",
        "sounds": True,
        "desktop_notifications": True,
        "message_preview": True,
        "hide_notification_content": False,
        "hidden_auto_lock": 5,
        "send_on_enter": True,
        "reduced_motion": False,
        "pinch_zoom": True,
    }


def default_privacy() -> dict:
    return {
        "last_seen": "everybody",   # everybody | contacts | nobody
        "online": "everybody",
        "messages": "everybody",
        "groups": "everybody",
    }


def default_permissions() -> dict:
    return {
        "send": "all",              # all | admins
        "add_members": "all",       # all | admins
        "pin": "all",               # all | admins
        "edit_info": "admins",      # admins | owner
        "comments": "all",          # all | admins | none
    }


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True)
    public_id = Column(String(24), unique=True, nullable=False, index=True)
    name = Column(String(64), nullable=False)
    username = Column(String(32), unique=True, nullable=False, index=True)
    phone = Column(String(32), unique=True, index=True)
    password_hash = Column(String(255), nullable=False)
    avatar_url = Column(String(512))
    bio = Column(String(280), default="")
    recovery_hash = Column(String(255))
    pin_hash = Column(String(255))
    settings = Column(JSON, default=default_settings)
    privacy = Column(JSON, default=default_privacy)
    is_deleted = Column(Boolean, default=False, nullable=False)
    created_at = Column(DateTime, default=utcnow, nullable=False)
    last_seen = Column(DateTime, default=utcnow, nullable=False)
    username_changed_at = Column(DateTime)


class AuthSession(Base):
    __tablename__ = "auth_sessions"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    token_hash = Column(String(64), unique=True, nullable=False, index=True)
    device = Column(String(255), default="")
    ip = Column(String(64), default="")
    created_at = Column(DateTime, default=utcnow, nullable=False)
    last_active = Column(DateTime, default=utcnow, nullable=False)
    expires_at = Column(DateTime, nullable=False)
    revoked = Column(Boolean, default=False, nullable=False)


class Block(Base):
    __tablename__ = "blocks"
    __table_args__ = (UniqueConstraint("user_id", "blocked_id", name="uq_block"),)

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    blocked_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    created_at = Column(DateTime, default=utcnow, nullable=False)


class Chat(Base):
    __tablename__ = "chats"

    id = Column(Integer, primary_key=True)
    kind = Column(String(16), nullable=False, index=True)  # direct|group|channel|saved|ai
    title = Column(String(128), default="")
    username = Column(String(32), unique=True, index=True)
    description = Column(Text, default="")
    avatar_url = Column(String(512))
    owner_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), index=True)
    is_public = Column(Boolean, default=False, nullable=False)
    direct_key = Column(String(64), unique=True, index=True)
    permissions = Column(JSON, default=default_permissions)
    settings = Column(JSON, default=dict)
    created_at = Column(DateTime, default=utcnow, nullable=False)
    last_message_at = Column(DateTime, default=utcnow, nullable=False, index=True)

    members = relationship("ChatMember", back_populates="chat", cascade="all, delete-orphan")


class ChatMember(Base):
    __tablename__ = "chat_members"
    __table_args__ = (
        UniqueConstraint("chat_id", "user_id", name="uq_chat_member"),
        Index("ix_member_user_chat", "user_id", "chat_id"),
    )

    id = Column(Integer, primary_key=True)
    chat_id = Column(Integer, ForeignKey("chats.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    role = Column(String(16), default="member", nullable=False)  # owner|admin|member
    joined_at = Column(DateTime, default=utcnow, nullable=False)
    archived = Column(Boolean, default=False, nullable=False)
    hidden = Column(Boolean, default=False, nullable=False)
    pinned = Column(Boolean, default=False, nullable=False)
    muted = Column(Boolean, default=False, nullable=False)
    mute_until = Column(DateTime)
    notify_mode = Column(String(16), default="all", nullable=False)  # all|mentions|none
    last_read_id = Column(Integer, default=0, nullable=False)
    last_delivered_id = Column(Integer, default=0, nullable=False)

    chat = relationship("Chat", back_populates="members")
    user = relationship("User")


class Message(Base):
    __tablename__ = "messages"
    __table_args__ = (
        UniqueConstraint("chat_id", "sender_id", "client_id", name="uq_message_client"),
        Index("ix_message_chat_id", "chat_id", "id"),
    )

    id = Column(Integer, primary_key=True)
    chat_id = Column(Integer, ForeignKey("chats.id", ondelete="CASCADE"), nullable=False, index=True)
    sender_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), index=True)
    kind = Column(String(16), default="text", nullable=False)
    text = Column(Text, default="")
    reply_to_id = Column(Integer, ForeignKey("messages.id", ondelete="SET NULL"))
    forwarded_from_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"))
    forwarded_from_name = Column(String(128))
    attachment = Column(JSON)
    meta = Column(JSON)
    client_id = Column(String(64))
    is_pinned = Column(Boolean, default=False, nullable=False)
    pinned_at = Column(DateTime)
    pinned_by = Column(Integer)
    view_count = Column(Integer, default=0, nullable=False)
    created_at = Column(DateTime, default=utcnow, nullable=False, index=True)
    edited_at = Column(DateTime)
    deleted_at = Column(DateTime)


class Reaction(Base):
    __tablename__ = "reactions"
    __table_args__ = (UniqueConstraint("message_id", "user_id", name="uq_reaction_user"),)

    id = Column(Integer, primary_key=True)
    message_id = Column(Integer, ForeignKey("messages.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    emoji = Column(String(32), nullable=False)
    created_at = Column(DateTime, default=utcnow, nullable=False)


class MessageHidden(Base):
    __tablename__ = "message_hidden"
    __table_args__ = (UniqueConstraint("message_id", "user_id", name="uq_message_hidden"),)

    id = Column(Integer, primary_key=True)
    message_id = Column(Integer, ForeignKey("messages.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)


class MessageView(Base):
    __tablename__ = "message_views"
    __table_args__ = (UniqueConstraint("message_id", "user_id", name="uq_message_view"),)

    id = Column(Integer, primary_key=True)
    message_id = Column(Integer, ForeignKey("messages.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    created_at = Column(DateTime, default=utcnow, nullable=False)


class FileAsset(Base):
    __tablename__ = "file_assets"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    url = Column(String(512), nullable=False)
    name = Column(String(255), default="")
    mime = Column(String(128), default="application/octet-stream")
    size = Column(Integer, default=0)
    kind = Column(String(24), default="file")
    message_id = Column(Integer, ForeignKey("messages.id", ondelete="SET NULL"))
    created_at = Column(DateTime, default=utcnow, nullable=False)


class StickerPack(Base):
    __tablename__ = "sticker_packs"

    id = Column(Integer, primary_key=True)
    owner_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name = Column(String(80), nullable=False)
    slug = Column(String(80), unique=True, index=True)
    description = Column(String(255), default="")
    cover_url = Column(String(512))
    is_public = Column(Boolean, default=True, nullable=False)
    is_default = Column(Boolean, default=False, nullable=False)
    created_at = Column(DateTime, default=utcnow, nullable=False)


class Sticker(Base):
    __tablename__ = "stickers"

    id = Column(Integer, primary_key=True)
    pack_id = Column(Integer, ForeignKey("sticker_packs.id", ondelete="CASCADE"), nullable=False, index=True)
    url = Column(String(512), nullable=False)
    emoji = Column(String(32), default="🙂")
    mime = Column(String(64), default="image/webp")
    animated = Column(Boolean, default=False, nullable=False)
    created_at = Column(DateTime, default=utcnow, nullable=False)


class StickerInstall(Base):
    __tablename__ = "sticker_installs"
    __table_args__ = (UniqueConstraint("user_id", "pack_id", name="uq_sticker_install"),)

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    pack_id = Column(Integer, ForeignKey("sticker_packs.id", ondelete="CASCADE"), nullable=False, index=True)
    created_at = Column(DateTime, default=utcnow, nullable=False)


class StickerFavorite(Base):
    __tablename__ = "sticker_favorites"
    __table_args__ = (UniqueConstraint("user_id", "sticker_id", name="uq_sticker_favorite"),)

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    sticker_id = Column(Integer, ForeignKey("stickers.id", ondelete="CASCADE"), nullable=False, index=True)
    created_at = Column(DateTime, default=utcnow, nullable=False)


class StickerRecent(Base):
    __tablename__ = "sticker_recent"
    __table_args__ = (UniqueConstraint("user_id", "sticker_id", name="uq_sticker_recent"),)

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    sticker_id = Column(Integer, ForeignKey("stickers.id", ondelete="CASCADE"), nullable=False, index=True)
    used_at = Column(DateTime, default=utcnow, nullable=False)


class Call(Base):
    __tablename__ = "calls"

    id = Column(Integer, primary_key=True)
    chat_id = Column(Integer, ForeignKey("chats.id", ondelete="CASCADE"), nullable=False, index=True)
    initiator_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    kind = Column(String(16), default="audio", nullable=False)  # audio|video
    status = Column(String(16), default="ringing", nullable=False)  # ringing|active|ended|missed|rejected
    created_at = Column(DateTime, default=utcnow, nullable=False)
    started_at = Column(DateTime)
    ended_at = Column(DateTime)
    duration = Column(Integer, default=0, nullable=False)


class CallParticipant(Base):
    __tablename__ = "call_participants"
    __table_args__ = (UniqueConstraint("call_id", "user_id", name="uq_call_user"),)

    id = Column(Integer, primary_key=True)
    call_id = Column(Integer, ForeignKey("calls.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    joined_at = Column(DateTime)
    left_at = Column(DateTime)
    state = Column(String(16), default="invited")  # invited|joined|left|missed|rejected
