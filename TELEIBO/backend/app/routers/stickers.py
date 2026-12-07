from __future__ import annotations

import re
import secrets

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import or_
from sqlalchemy.orm import Session

from ..database import get_db
from ..deps import Auth, get_auth
from ..models import Sticker, StickerFavorite, StickerInstall, StickerPack, StickerRecent, utcnow
from ..services import pack_dict, sticker_dict
from ..storage import save_sticker

router = APIRouter(prefix="/api/stickers", tags=["stickers"])


class PackBody(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    description: str = ""
    is_public: bool = True


class PackUpdate(BaseModel):
    name: str | None = None
    description: str | None = None
    is_public: bool | None = None


def _slug(db: Session, name: str) -> str:
    base = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:40] or "pack"
    for _ in range(20):
        slug = f"{base}-{secrets.token_hex(3)}"
        if not db.query(StickerPack.id).filter(StickerPack.slug == slug).first():
            return slug
    return f"pack-{secrets.token_hex(8)}"


def _owned_pack(db: Session, pack_id: int, user_id: int) -> StickerPack:
    pack = db.get(StickerPack, pack_id)
    if not pack:
        raise HTTPException(404, "pack_not_found")
    if pack.owner_id != user_id:
        raise HTTPException(403, "not_pack_owner")
    return pack


def _recent(db: Session, user_id: int, limit: int = 18) -> list[dict]:
    rows = (
        db.query(StickerRecent, Sticker)
        .join(Sticker, Sticker.id == StickerRecent.sticker_id)
        .filter(StickerRecent.user_id == user_id)
        .order_by(StickerRecent.used_at.desc())
        .limit(limit)
        .all()
    )
    return [sticker_dict(db, sticker, user_id) for _recent, sticker in rows]


def _favorites(db: Session, user_id: int) -> list[dict]:
    rows = (
        db.query(Sticker)
        .join(StickerFavorite, StickerFavorite.sticker_id == Sticker.id)
        .filter(StickerFavorite.user_id == user_id)
        .order_by(StickerFavorite.created_at.desc())
        .all()
    )
    return [sticker_dict(db, sticker, user_id) for sticker in rows]


@router.get("")
def my_stickers(auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    installed_ids = {
        r[0] for r in db.query(StickerInstall.pack_id).filter(StickerInstall.user_id == auth.user.id).all()
    }
    packs = db.query(StickerPack).filter(
        or_(StickerPack.is_default.is_(True), StickerPack.id.in_(installed_ids))
    ).order_by(StickerPack.is_default.desc(), StickerPack.id.asc()).all()
    own = db.query(StickerPack).filter(
        StickerPack.owner_id == auth.user.id, StickerPack.id.notin_([p.id for p in packs] or [0])
    ).all()
    return {
        "packs": [pack_dict(db, p, auth.user.id) for p in packs + own],
        "recent": _recent(db, auth.user.id),
        "favorites": _favorites(db, auth.user.id),
    }


@router.get("/discover")
def discover(q: str = "", auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    qs = db.query(StickerPack).filter(StickerPack.is_public.is_(True))
    if q:
        like = f"%{q.strip().lower()}%"
        qs = qs.filter(or_(StickerPack.name.ilike(like), StickerPack.description.ilike(like)))
    rows = qs.order_by(StickerPack.is_default.desc(), StickerPack.id.desc()).limit(40).all()
    return {"packs": [pack_dict(db, p, auth.user.id) for p in rows]}


@router.post("/packs", status_code=201)
def create_pack(body: PackBody, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    pack = StickerPack(
        owner_id=auth.user.id,
        name=body.name.strip(),
        slug=_slug(db, body.name),
        description=body.description.strip()[:255],
        is_public=body.is_public,
    )
    db.add(pack)
    db.commit()
    db.refresh(pack)
    return {"pack": pack_dict(db, pack, auth.user.id)}


@router.get("/packs/{pack_id}")
def get_pack(pack_id: int, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    pack = db.get(StickerPack, pack_id)
    if not pack or (not pack.is_public and pack.owner_id != auth.user.id):
        raise HTTPException(404, "pack_not_found")
    return {"pack": pack_dict(db, pack, auth.user.id)}


@router.patch("/packs/{pack_id}")
def update_pack(pack_id: int, body: PackUpdate, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    pack = _owned_pack(db, pack_id, auth.user.id)
    if body.name is not None:
        pack.name = body.name.strip()[:80] or pack.name
    if body.description is not None:
        pack.description = body.description.strip()[:255]
    if body.is_public is not None:
        pack.is_public = body.is_public
    db.commit()
    return {"pack": pack_dict(db, pack, auth.user.id)}


@router.delete("/packs/{pack_id}")
def delete_pack(pack_id: int, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    pack = _owned_pack(db, pack_id, auth.user.id)
    if pack.is_default:
        raise HTTPException(400, "cannot_delete_default")
    db.query(StickerInstall).filter(StickerInstall.pack_id == pack.id).delete()
    db.query(StickerFavorite).filter(
        StickerFavorite.sticker_id.in_(
            db.query(Sticker.id).filter(Sticker.pack_id == pack.id)
        )
    ).delete(synchronize_session=False)
    db.query(StickerRecent).filter(
        StickerRecent.sticker_id.in_(
            db.query(Sticker.id).filter(Sticker.pack_id == pack.id)
        )
    ).delete(synchronize_session=False)
    db.query(Sticker).filter(Sticker.pack_id == pack.id).delete()
    db.delete(pack)
    db.commit()
    return {"ok": True}


@router.post("/packs/{pack_id}/stickers", status_code=201)
async def add_sticker(
    pack_id: int,
    file: UploadFile = File(...),
    emoji: str = Form("🙂"),
    auth: Auth = Depends(get_auth),
    db: Session = Depends(get_db),
):
    pack = _owned_pack(db, pack_id, auth.user.id)
    meta = await save_sticker(db, auth.user, file)
    sticker = Sticker(
        pack_id=pack.id, url=meta["url"], emoji=(emoji or "🙂")[:16],
        mime=meta["mime"], animated=bool(meta.get("animated")),
    )
    db.add(sticker)
    if not pack.cover_url:
        pack.cover_url = meta["url"]
    db.commit()
    db.refresh(sticker)
    return {"sticker": sticker_dict(db, sticker, auth.user.id), "pack": pack_dict(db, pack, auth.user.id)}


@router.delete("/{sticker_id}")
def delete_sticker(sticker_id: int, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    sticker = db.get(Sticker, sticker_id)
    if not sticker:
        raise HTTPException(404, "sticker_not_found")
    pack = _owned_pack(db, sticker.pack_id, auth.user.id)
    db.query(StickerFavorite).filter(StickerFavorite.sticker_id == sticker.id).delete()
    db.query(StickerRecent).filter(StickerRecent.sticker_id == sticker.id).delete()
    db.delete(sticker)
    if pack.cover_url == sticker.url:
        first = db.query(Sticker).filter(Sticker.pack_id == pack.id, Sticker.id != sticker.id).first()
        pack.cover_url = first.url if first else None
    db.commit()
    return {"ok": True}


@router.post("/packs/{pack_id}/install")
def install_pack(pack_id: int, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    pack = db.get(StickerPack, pack_id)
    if not pack or (not pack.is_public and pack.owner_id != auth.user.id):
        raise HTTPException(404, "pack_not_found")
    exists = db.query(StickerInstall).filter(
        StickerInstall.user_id == auth.user.id, StickerInstall.pack_id == pack.id
    ).first()
    if not exists:
        db.add(StickerInstall(user_id=auth.user.id, pack_id=pack.id))
        db.commit()
    return {"ok": True, "installed": True}


@router.delete("/packs/{pack_id}/install")
def uninstall_pack(pack_id: int, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    pack = db.get(StickerPack, pack_id)
    if not pack:
        raise HTTPException(404, "pack_not_found")
    if pack.is_default:
        raise HTTPException(400, "cannot_uninstall_default")
    db.query(StickerInstall).filter(
        StickerInstall.user_id == auth.user.id, StickerInstall.pack_id == pack.id
    ).delete()
    db.commit()
    return {"ok": True, "installed": False}


@router.post("/{sticker_id}/favorite")
def toggle_favorite(sticker_id: int, auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    sticker = db.get(Sticker, sticker_id)
    if not sticker:
        raise HTTPException(404, "sticker_not_found")
    row = db.query(StickerFavorite).filter(
        StickerFavorite.user_id == auth.user.id, StickerFavorite.sticker_id == sticker.id
    ).first()
    if row:
        db.delete(row)
        db.commit()
        return {"favorite": False}
    db.add(StickerFavorite(user_id=auth.user.id, sticker_id=sticker.id))
    db.commit()
    return {"favorite": True}


@router.get("/recent")
def recent(auth: Auth = Depends(get_auth), db: Session = Depends(get_db)):
    return {"recent": _recent(db, auth.user.id), "favorites": _favorites(db, auth.user.id)}
