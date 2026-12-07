from __future__ import annotations

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from sqlalchemy.orm import Session

from ..config import settings
from ..database import get_db
from ..deps import Auth, get_auth
from ..storage import KIND_LIMITS, save_upload, user_storage

router = APIRouter(prefix="/api/uploads", tags=["uploads"])


@router.get("/limits")
def limits(auth: Auth = Depends(get_auth)):
    return {
        "max_bytes": settings.max_upload_bytes,
        "max_mb": settings.max_upload_mb,
        "kinds": {key: value or settings.max_upload_bytes for key, value in KIND_LIMITS.items()},
    }


@router.post("")
async def upload_file(
    file: UploadFile = File(...),
    kind: str = "file",
    auth: Auth = Depends(get_auth),
    db: Session = Depends(get_db),
):
    if kind not in ("file", "photo", "video", "voice", "audio", "sticker"):
        raise HTTPException(400, "invalid_kind")
    meta = await save_upload(db, auth.user, file, kind=kind)
    return {"file": meta, "storage": user_storage(db, auth.user.id)}
