from __future__ import annotations

from sqlalchemy.orm import Session

from .models import Sticker, StickerPack

DEFAULT_PACKS = [
    {
        "slug": "teleibo-planes",
        "name": "TELEIBO Planes",
        "description": "The original crimson paper-plane pack.",
        "cover": "/assets/stickers/plane-smile.svg",
        "stickers": [
            ("plane-smile.svg", "🙂"), ("plane-love.svg", "😍"), ("plane-laugh.svg", "😂"),
            ("plane-cool.svg", "😎"), ("plane-sad.svg", "🥺"), ("plane-angry.svg", "😡"),
            ("plane-sleepy.svg", "😴"), ("plane-party.svg", "🎉"), ("plane-think.svg", "🤔"),
            ("plane-happy.svg", "😄"),
        ],
    },
    {
        "slug": "crimson-orbs",
        "name": "Crimson Orbs",
        "description": "Glossy reaction orbs for every mood.",
        "cover": "/assets/stickers/orb-smile.svg",
        "stickers": [
            ("orb-smile.svg", "🙂"), ("orb-love.svg", "❤️"), ("orb-party.svg", "🎉"),
            ("orb-cool.svg", "😎"), ("orb-sad.svg", "😢"), ("orb-angry.svg", "😤"),
            ("orb-sleepy.svg", "🌙"), ("orb-think.svg", "💭"),
        ],
    },
]


def seed_defaults(db: Session) -> None:
    for data in DEFAULT_PACKS:
        pack = db.query(StickerPack).filter(StickerPack.slug == data["slug"]).first()
        if not pack:
            pack = StickerPack(
                owner_id=None, name=data["name"], slug=data["slug"],
                description=data["description"], cover_url=data["cover"],
                is_public=True, is_default=True,
            )
            db.add(pack)
            db.flush()
        existing = {s.url for s in db.query(Sticker).filter(Sticker.pack_id == pack.id).all()}
        for filename, emoji in data["stickers"]:
            url = f"/assets/stickers/{filename}"
            if url in existing:
                continue
            db.add(Sticker(
                pack_id=pack.id, url=url, emoji=emoji,
                mime="image/svg+xml", animated=False,
            ))
    db.commit()
