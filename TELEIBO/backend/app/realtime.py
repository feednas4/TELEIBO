from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass, field

from fastapi import WebSocket

log = logging.getLogger("teleibo.realtime")


@dataclass(eq=False)
class Connection:
    user_id: int
    ws: WebSocket
    unlocked_hidden: set[int] = field(default_factory=set)
    alive: bool = True

    async def send(self, payload: dict) -> bool:
        if not self.alive:
            return False
        try:
            await self.ws.send_json(payload)
            return True
        except Exception:
            self.alive = False
            return False


class Hub:
    def __init__(self) -> None:
        self.connections: dict[int, set[Connection]] = {}
        self._lock = asyncio.Lock()

    async def connect(self, user_id: int, ws: WebSocket) -> Connection:
        conn = Connection(user_id=user_id, ws=ws)
        async with self._lock:
            self.connections.setdefault(user_id, set()).add(conn)
        return conn

    async def disconnect(self, conn: Connection) -> bool:
        """Remove a connection. Returns True if the user is now fully offline."""
        conn.alive = False
        async with self._lock:
            bucket = self.connections.get(conn.user_id)
            if bucket:
                bucket.discard(conn)
                if not bucket:
                    self.connections.pop(conn.user_id, None)
                    return True
        return False

    def is_online(self, user_id: int) -> bool:
        return bool(self.connections.get(user_id))

    def online_users(self) -> set[int]:
        return set(self.connections.keys())

    def unlocked_connections(self, user_id: int, chat_id: int) -> list[Connection]:
        return [c for c in self.connections.get(user_id, set()) if c.alive and chat_id in c.unlocked_hidden]

    async def send_user(self, user_id: int, payload: dict, exclude: Connection | None = None) -> None:
        for conn in list(self.connections.get(user_id, set())):
            if conn is exclude:
                continue
            await conn.send(payload)

    async def send_users(self, user_ids, payload: dict, exclude: Connection | None = None) -> None:
        for uid in set(user_ids):
            await self.send_user(uid, payload, exclude=exclude)

    async def send_chat(
        self,
        user_ids,
        payload: dict,
        hidden_chat_id: int | None = None,
        hidden_payload: dict | None = None,
    ) -> None:
        """Send a payload to a set of users.

        If hidden_chat_id is given, connections that have not unlocked that
        hidden chat receive ``hidden_payload`` (a content-free notification)
        instead of the real event.
        """
        for uid in set(user_ids):
            for conn in list(self.connections.get(uid, set())):
                if hidden_chat_id is not None and hidden_chat_id not in conn.unlocked_hidden:
                    if hidden_payload is not None:
                        await conn.send(hidden_payload)
                    continue
                await conn.send(payload)

    async def broadcast_all(self, payload: dict) -> None:
        for uid in list(self.connections.keys()):
            await self.send_user(uid, payload)

    def unlock_chats(self, conn: Connection, chat_ids) -> None:
        conn.unlocked_hidden.update(chat_ids)

    def lock_chats(self, conn: Connection, chat_ids=None) -> None:
        if chat_ids is None:
            conn.unlocked_hidden.clear()
        else:
            for cid in chat_ids:
                conn.unlocked_hidden.discard(cid)


hub = Hub()
