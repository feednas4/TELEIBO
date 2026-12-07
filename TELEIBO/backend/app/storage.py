from __future__ import annotations

import io
import mimetypes
import os
import secrets
import shutil
from pathlib import Path

from fastapi import HTTPException, UploadFile
from PIL import Image, UnidentifiedImageError
from sqlalchemy.orm import Session

from .config import UPLOAD_DIR, settings
from .models import FileAsset, User, utcnow

IMAGE_EXT = {"png", "jpg", "jpeg", "webp", "gif", "bmp"}
VIDEO_EXT = {"mp4", "webm", "mov", "m4v", "ogv"}
AUDIO_EXT = {"mp3", "ogg", "oga", "wav", "m4a", "webm", "weba", "opus", "aac", "flac"}
DOC_EXT = {
    "pdf", "zip", "rar", "7z", "txt", "csv", "md", "json", "doc", "docx",
    "xls", "xlsx", "ppt", "pptx", "rtf", "epub", "djvu",
}
DANGEROUS_EXT = {
    "html", "htm", "xhtml", "svg", "xml", "js", "mjs", "cjs", "php", "py", "rb",
    "sh", "bat", "cmd", "ps1", "exe", "dll", "msi", "scr", "jar", "apk", "com",
    "vbs", "wsf", "lnk", "reg", "hta", "asp", "aspx", "jsp", "cgi", "pl",
}

KIND_LIMITS = {
    "avatar": 8 * 1024 * 1024,
    "sticker": 4 * 1024 * 1024,
    "photo": 20 * 1024 * 1024,
    "video": None,
    "voice": 30 * 1024 * 1024,
    "audio": 30 * 1024 * 1024,
    "file": None,
}


def _ext(filename: str) -> str:
    return (Path(filename or "").suffix or "").lower().lstrip(".")


def _public_url(relative: str) -> str:
    return f"{settings.media_url.rstrip('/')}/{relative}"


def _relative_path(url: str) -> Path | None:
    prefix = settings.media_url.rstrip("/") + "/"
    if not url or not url.startswith(prefix):
        return None
    rel = url[len(prefix):]
    target = (UPLOAD_DIR / rel).resolve()
    try:
        target.relative_to(UPLOAD_DIR.resolve())
    except ValueError:
        return None
    return target


def delete_url(url: str | None) -> None:
    if not url:
        return
    target = _relative_path(url)
    if target and target.exists():
        try:
            target.unlink()
        except OSError:
            pass


def _validate_image(data: bytes, ext: str) -> tuple[Image.Image | None, bool]:
    try:
        image = Image.open(io.BytesIO(data))
        image.verify()
        image = Image.open(io.BytesIO(data))
        animated = bool(getattr(image, "is_animated", False))
        return image, animated
    except (UnidentifiedImageError, OSError, ValueError):
        raise HTTPException(415, "invalid_image")


def _save_bytes(relative: str, data: bytes) -> None:
    target = UPLOAD_DIR / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    with open(target, "wb") as f:
        f.write(data)


async def _square_avatar(upload: UploadFile) -> str:
    data = await _read_limited(upload, KIND_LIMITS["avatar"])
    ext = _ext(upload.filename)
    if ext not in IMAGE_EXT:
        raise HTTPException(415, "unsupported_image")
    image, _ = _validate_image(data, ext)
    if not image:
        raise HTTPException(415, "invalid_image")
    image = image.convert("RGB")
    side = min(image.width, image.height)
    left = (image.width - side) // 2
    top = (image.height - side) // 2
    image = image.crop((left, top, left + side, top + side)).resize((512, 512), Image.LANCZOS)
    buf = io.BytesIO()
    image.save(buf, format="WEBP", quality=88, method=4)
    rel = f"avatars/{secrets.token_hex(16)}.webp"
    _save_bytes(rel, buf.getvalue())
    return _public_url(rel)


async def save_avatar(db: Session, user: User, upload: UploadFile) -> str:
    url = await _square_avatar(upload)
    old = user.avatar_url
    user.avatar_url = url
    db.commit()
    if old:
        delete_url(old)
    return user.avatar_url


async def save_chat_avatar(db: Session, chat, upload: UploadFile) -> str:
    url = await _square_avatar(upload)
    old = chat.avatar_url
    chat.avatar_url = url
    db.commit()
    if old:
        delete_url(old)
    return chat.avatar_url


async def _read_limited(upload: UploadFile, limit: int | None) -> bytes:
    limit = min(limit or settings.max_upload_bytes, settings.max_upload_bytes)
    chunks = []
    total = 0
    while True:
        chunk = await upload.read(1024 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > limit:
            raise HTTPException(413, "file_too_large")
        chunks.append(chunk)
    if total == 0:
        raise HTTPException(400, "empty_file")
    return b"".join(chunks)


async def save_upload(db: Session, user: User, upload: UploadFile, kind: str = "file") -> dict:
    filename = upload.filename or "file"
    ext = _ext(filename)
    if ext in DANGEROUS_EXT:
        raise HTTPException(415, "file_type_not_allowed")
    content_type = (upload.content_type or mimetypes.guess_type(filename)[0] or "").lower()
    if not ext and content_type:
        ext = (mimetypes.guess_extension(content_type) or "").lstrip(".")
    if ext in DANGEROUS_EXT:
        raise HTTPException(415, "file_type_not_allowed")

    limit = KIND_LIMITS.get(kind)
    data = await _read_limited(upload, limit)

    detected_kind = "file"
    width = height = None
    duration = None
    animated = False
    mime = content_type or "application/octet-stream"

    if ext in IMAGE_EXT or content_type.startswith("image/"):
        image, animated = _validate_image(data, ext)
        width, height = image.size
        detected_kind = "sticker" if kind == "sticker" else ("gif" if ext == "gif" else "photo")
        if ext == "gif" or animated:
            safe_ext = ext if ext in ("gif", "webp", "png") else "gif"
            rel = f"{utcnow():%Y/%m}/{secrets.token_hex(16)}.{safe_ext}"
            _save_bytes(rel, data)
            mime = mimetypes.guess_type("x." + safe_ext)[0] or "image/gif"
            ext = safe_ext
        else:
            image = image.convert("RGB")
            if max(image.size) > 2048:
                image.thumbnail((2048, 2048), Image.LANCZOS)
                width, height = image.size
            buf = io.BytesIO()
            image.save(buf, format="WEBP", quality=88, method=4)
            data = buf.getvalue()
            rel = f"{utcnow():%Y/%m}/{secrets.token_hex(16)}.webp"
            mime = "image/webp"
            ext = "webp"
    elif ext in VIDEO_EXT or content_type.startswith("video/"):
        rel = f"{utcnow():%Y/%m}/{secrets.token_hex(16)}.{ext or 'mp4'}"
        detected_kind = "video"
        mime = content_type or f"video/{ext}"
    elif ext in AUDIO_EXT or content_type.startswith("audio/"):
        rel = f"{utcnow():%Y/%m}/{secrets.token_hex(16)}.{ext or 'ogg'}"
        detected_kind = "voice" if kind == "voice" else "audio"
        mime = content_type or f"audio/{ext}"
    elif ext in DOC_EXT:
        if ext == "pdf" and not data.startswith(b"%PDF"):
            raise HTTPException(415, "invalid_pdf")
        if ext in ("zip", "docx", "xlsx", "pptx", "epub") and not data.startswith(b"PK"):
            raise HTTPException(415, "invalid_archive")
        rel = f"{utcnow():%Y/%m}/{secrets.token_hex(16)}.{ext}"
        detected_kind = "file"
        mime = content_type if content_type and content_type != "application/octet-stream" else (
            mimetypes.guess_type("x." + ext)[0] or "application/octet-stream"
        )
    else:
        raise HTTPException(415, "file_type_not_allowed")

    _save_bytes(rel, data)
    url = _public_url(rel)
    asset = FileAsset(
        user_id=user.id, url=url, name=filename[:255], mime=mime,
        size=len(data), kind=detected_kind,
    )
    db.add(asset)
    db.commit()
    db.refresh(asset)
    return {
        "id": asset.id,
        "url": url,
        "name": filename[:255],
        "size": len(data),
        "mime": mime,
        "kind": detected_kind,
        "width": width,
        "height": height,
        "animated": animated,
        "duration": duration,
    }


async def save_sticker(db: Session, user: User, upload: UploadFile) -> dict:
    meta = await save_upload(db, user, upload, kind="sticker")
    if meta["kind"] not in ("sticker", "gif"):
        delete_url(meta["url"])
        raise HTTPException(415, "sticker_must_be_image")
    return meta


def user_storage(db: Session, user_id: int) -> dict:
    rows = db.query(FileAsset).filter(FileAsset.user_id == user_id).all()
    total = sum(r.size or 0 for r in rows)
    by_kind: dict[str, int] = {}
    for r in rows:
        by_kind[r.kind] = by_kind.get(r.kind, 0) + (r.size or 0)
    return {
        "files": len(rows),
        "bytes": total,
        "by_kind": by_kind,
        "limit_bytes": 5 * 1024 * 1024 * 1024,
    }


def delete_user_assets(db: Session, user_id: int) -> None:
    for asset in db.query(FileAsset).filter(FileAsset.user_id == user_id).all():
        delete_url(asset.url)
        db.delete(asset)
    db.commit()


def clear_orphans(db: Session, user_id: int) -> int:
    """Remove uploaded files that were never attached to a message (cache cleanup)."""
    from datetime import timedelta
    cutoff = utcnow() - timedelta(hours=24)
    removed = 0
    for asset in db.query(FileAsset).filter(
        FileAsset.user_id == user_id, FileAsset.message_id.is_(None), FileAsset.created_at < cutoff
    ).all():
        delete_url(asset.url)
        db.delete(asset)
        removed += 1
    db.commit()
    return removed
