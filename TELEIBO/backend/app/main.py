from __future__ import annotations

import time
from collections import defaultdict
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import inspect, text

from .config import FRONTEND_DIR, UPLOAD_DIR, settings
from .database import Base, SessionLocal, engine
from .routers import ai, auth, calls, chats, messages, stickers, uploads, users, ws
from .seed import seed_defaults

RATE_RULES = {
    ("POST", "/api/auth/login"): (20, 60),
    ("POST", "/api/auth/register"): (10, 60),
    ("POST", "/api/auth/recover"): (10, 60),
    ("POST", "/api/uploads"): (60, 60),
    ("POST", "/api/ai/assist"): (30, 60),
    ("POST", "/api/ai/summarize-chat"): (15, 60),
}
GLOBAL_LIMIT = (900, 60)

hits: dict[str, list[float]] = defaultdict(list)


def _client_key(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _rate_ok(key: str, limit: int, window: int) -> bool:
    now = time.monotonic()
    bucket = hits[key]
    while bucket and now - bucket[0] > window:
        bucket.pop(0)
    if len(bucket) >= limit:
        return False
    bucket.append(now)
    return True


def _migrate_schema() -> None:
    """Lightweight migrations for existing SQLite databases.

    ``create_all`` never alters existing tables, so new columns must be added
    explicitly. Every statement is idempotent.
    """
    inspector = inspect(engine)
    if "users" not in inspector.get_table_names():
        return
    columns = {column["name"] for column in inspector.get_columns("users")}
    with engine.begin() as conn:
        if "phone" not in columns:
            conn.execute(text("ALTER TABLE users ADD COLUMN phone VARCHAR(32)"))
        conn.execute(text(
            "CREATE UNIQUE INDEX IF NOT EXISTS ix_users_phone ON users (phone)"
        ))


@asynccontextmanager
async def lifespan(app: FastAPI):
    Base.metadata.create_all(bind=engine)
    _migrate_schema()
    db = SessionLocal()
    try:
        seed_defaults(db)
    finally:
        db.close()
    yield


app = FastAPI(
    title="TELEIBO API",
    version=settings.version,
    docs_url="/api/docs",
    redoc_url=None,
    openapi_url="/api/openapi.json",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins or ["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def security_and_rate_limit(request: Request, call_next):
    path = request.url.path
    if path.startswith("/api/"):
        key = f"{_client_key(request)}:{request.method}:{path}"
        rule = RATE_RULES.get((request.method, path))
        if rule and not _rate_ok(key, *rule):
            return JSONResponse({"detail": "rate_limited"}, status_code=429, headers={"Retry-After": "30"})
        if not _rate_ok(f"{_client_key(request)}:global", *GLOBAL_LIMIT):
            return JSONResponse({"detail": "rate_limited"}, status_code=429, headers={"Retry-After": "30"})
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "SAMEORIGIN"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "camera=(self), microphone=(self), geolocation=()"
    if path.startswith("/media/"):
        response.headers["Content-Security-Policy"] = (
            "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'"
        )
        response.headers["Cache-Control"] = "private, max-age=86400"
    else:
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' ws: wss:; "
            "font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; "
            "frame-ancestors 'self'"
        )
        if path.startswith(("/assets/", "/css/", "/js/")):
            response.headers["Cache-Control"] = "public, max-age=0, must-revalidate"
    return response


@app.get("/api/health")
@app.get("/health")
def health():
    return {"status": "ok", "name": settings.app_name, "version": settings.version}


for module in (auth, users, chats, messages, uploads, stickers, calls, ai, ws):
    app.include_router(module.router)

app.mount("/media", StaticFiles(directory=str(UPLOAD_DIR)), name="media")
if FRONTEND_DIR.exists():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend")
