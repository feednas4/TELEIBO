"""TELEIBO backend configuration.

Everything is environment-driven; the defaults are a self-contained local
installation (SQLite + local disk storage).  Point DATABASE_URL at a Supabase
Postgres connection string to run on Supabase.
"""
from __future__ import annotations

import os
import secrets
from dataclasses import dataclass, field
from pathlib import Path


BASE_DIR = Path(__file__).resolve().parent.parent          # backend/
PROJECT_DIR = BASE_DIR.parent                              # TELEIBO/
DATA_DIR = Path(os.environ.get("TELEIBO_DATA_DIR", BASE_DIR / "data"))
UPLOAD_DIR = Path(os.environ.get("TELEIBO_UPLOAD_DIR", BASE_DIR / "uploads"))
FRONTEND_DIR = Path(os.environ.get("TELEIBO_FRONTEND_DIR", PROJECT_DIR / "frontend"))


def load_env() -> None:
    """Tiny .env loader (no external dependency)."""
    for candidate in (PROJECT_DIR / ".env", BASE_DIR / ".env"):
        if not candidate.exists():
            continue
        for raw in candidate.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            key = key.strip()
            value = value.strip().strip('"').strip("'")
            if key and key not in os.environ:
                os.environ[key] = value


load_env()
DATA_DIR.mkdir(parents=True, exist_ok=True)
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)


def _secret() -> str:
    env = os.environ.get("TELEIBO_SECRET")
    if env:
        return env
    path = DATA_DIR / "jwt_secret.txt"
    if path.exists():
        return path.read_text(encoding="utf-8").strip()
    value = secrets.token_urlsafe(48)
    path.write_text(value, encoding="utf-8")
    return value


def _database_url() -> str:
    env = os.environ.get("DATABASE_URL", "").strip()
    if env:
        # Supabase gives postgres:// URLs; SQLAlchemy wants postgresql+psycopg://
        if env.startswith("postgres://"):
            env = "postgresql+psycopg://" + env[len("postgres://"):]
        elif env.startswith("postgresql://"):
            env = "postgresql+psycopg://" + env[len("postgresql://"):]
        return env
    return "sqlite:///" + (DATA_DIR / "teleibo.db").as_posix()


@dataclass
class Settings:
    app_name: str = "TELEIBO"
    version: str = "2.0.0"
    database_url: str = field(default_factory=_database_url)
    jwt_secret: str = field(default_factory=_secret)
    token_ttl_days: int = int(os.environ.get("TELEIBO_TOKEN_TTL_DAYS", "30"))
    hidden_token_ttl_minutes: int = int(os.environ.get("TELEIBO_HIDDEN_TTL_MINUTES", "15"))
    max_upload_mb: int = int(os.environ.get("TELEIBO_MAX_UPLOAD_MB", "50"))
    media_url: str = os.environ.get("TELEIBO_MEDIA_URL", "/media")
    cors_origins: list[str] = field(default_factory=lambda: [
        o.strip() for o in os.environ.get("TELEIBO_CORS", "*").split(",") if o.strip()
    ])
    # AI: any OpenAI-compatible endpoint.  If no key is configured TELEIBO
    # falls back to the free Pollinations endpoint (can be disabled) and then
    # to a fully local, offline assistant.
    ai_api_key: str = os.environ.get("AI_API_KEY", "")
    ai_base_url: str = os.environ.get("AI_BASE_URL", "https://text.pollinations.ai/openai")
    ai_model: str = os.environ.get("AI_MODEL", "openai")
    ai_free_provider: bool = os.environ.get("TELEIBO_AI_FREE", "1") not in ("0", "false", "no")
    ai_timeout: float = float(os.environ.get("TELEIBO_AI_TIMEOUT", "40"))
    # WebRTC
    stun_urls: list[str] = field(default_factory=lambda: [
        u.strip() for u in os.environ.get(
            "TELEIBO_STUN", "stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302"
        ).split(",") if u.strip()
    ])
    turn_url: str = os.environ.get("TELEIBO_TURN_URL", "")
    turn_username: str = os.environ.get("TELEIBO_TURN_USERNAME", "")
    turn_password: str = os.environ.get("TELEIBO_TURN_PASSWORD", "")
    max_upload_bytes: int = 0

    def __post_init__(self) -> None:
        self.max_upload_bytes = self.max_upload_mb * 1024 * 1024


settings = Settings()
