import json
import os
import random
import sys
import time

import httpx

sys.stdout.reconfigure(encoding="utf-8")
BASE = os.environ.get("TELEIBO_TEST_BASE", "http://127.0.0.1:8000").rstrip("/")
c = httpx.Client(base_url=BASE, timeout=120)
suffix = str(random.randint(1000, 9999))

def reg(name, username):
    r = c.post("/api/auth/register", data={
        "name": name, "username": username, "password": "secret1234", "device_name": "smoke",
    })
    assert r.status_code == 201, r.text
    d = r.json()
    return {"token": d["token"], "me": d["me"], "recovery": d["recovery_code"], "username": username}

def H(u):
    return {"Authorization": f"Bearer {u['token']}"}

a = reg("Алиса Тест", "alice" + suffix)
b = reg("Боб Тест", "bob" + suffix)
print("registered", a["me"]["user"]["public_id"], b["me"]["user"]["public_id"])

# search + direct
r = c.get("/api/users/search", params={"q": b["username"]}, headers=H(a))
assert r.status_code == 200 and len(r.json()["users"]) == 1, r.text
r = c.post("/api/chats/direct", json={"username": b["username"]}, headers=H(a))
assert r.status_code == 200, r.text
chat = r.json()["chat"]
cid = chat["id"]
print("direct chat", cid)

# message + reply + reaction
r = c.post(f"/api/chats/{cid}/messages", headers=H(a), json={"text": "Привет, Боб! 👋", "client_id": "m1"})
assert r.status_code == 201, r.text
m1 = r.json()["message"]
r = c.post(f"/api/chats/{cid}/messages", headers=H(b), json={"text": "Привет, Алиса!", "reply_to_id": m1["id"], "client_id": "m2"})
assert r.status_code == 201, r.text
m2 = r.json()["message"]
r = c.post(f"/api/messages/{m1['id']}/reactions", headers=H(b), json={"emoji": "❤️"})
assert r.status_code == 200, r.text
r = c.get(f"/api/chats/{cid}/messages", headers=H(a))
msgs = r.json()["messages"]
assert len(msgs) == 2 and msgs[0]["reactions"][0]["emoji"] == "❤️", msgs
print("messages+reply+reaction ok")

# read
r = c.post(f"/api/chats/{cid}/read", headers=H(b), json={"message_id": m2["id"]})
assert r.status_code == 200, r.text
r = c.get(f"/api/chats/{cid}/messages", headers=H(a))
statuses = {m["id"]: m["status"] for m in r.json()["messages"]}
assert statuses[m1["id"]] == "read", statuses
print("read receipts ok")

# edit
r = c.patch(f"/api/messages/{m1['id']}", headers=H(a), json={"text": "Привет, Боб! 👋 (edited)"})
assert r.status_code == 200 and r.json()["message"]["edited_at"], r.text
# pin
r = c.post(f"/api/messages/{m1['id']}/pin", headers=H(a), json={"pinned": True})
assert r.status_code == 200, r.text
r = c.get(f"/api/chats/{cid}/pinned", headers=H(a))
assert len(r.json()["messages"]) == 1, r.text
print("edit+pin ok")

# forward to saved
saved = [ch for ch in c.get("/api/chats", headers=H(a)).json()["chats"] if ch["kind"] == "saved"][0]
r = c.post(f"/api/messages/{m2['id']}/forward", headers=H(a), json={"chat_ids": [saved["id"]]})
assert r.status_code == 200 and r.json()["forwarded"] == 1, r.text
print("forward ok")

# archive
r = c.post(f"/api/chats/{cid}/archive", headers=H(a), json={"archived": True})
assert r.status_code == 200, r.text
main_ids = [x["id"] for x in c.get("/api/chats", headers=H(a)).json()["chats"]]
arch_ids = [x["id"] for x in c.get("/api/chats", params={"scope": "archive"}, headers=H(a)).json()["chats"]]
assert cid not in main_ids and cid in arch_ids, (main_ids, arch_ids)
c.post(f"/api/chats/{cid}/archive", headers=H(a), json={"archived": False})
print("archive ok")

# pin + hidden
r = c.post("/api/users/me/pin", headers=H(a), json={"pin": "2468", "password": "secret1234"})
assert r.status_code == 200, r.text
r = c.post(f"/api/chats/{cid}/hidden", headers=H(a), json={"hidden": True})
assert r.status_code == 200, r.text
r = c.get("/api/chats", params={"scope": "hidden"}, headers=H(a))
assert r.status_code == 403, r.text
r = c.post("/api/users/me/pin/verify", headers=H(a), json={"pin": "2468"})
assert r.status_code == 200, r.text
hidden_token = r.json()["hidden_token"]
hh = {**H(a), "X-Hidden-Token": hidden_token}
r = c.get("/api/chats", params={"scope": "hidden"}, headers=hh)
assert r.status_code == 200 and len(r.json()["chats"]) == 1, r.text
r = c.get(f"/api/chats/{cid}/messages", headers=H(a))
assert r.status_code == 403, r.text
r = c.get(f"/api/chats/{cid}/messages", headers=hh)
assert r.status_code == 200, r.text
r = c.post(f"/api/chats/{cid}/hidden", headers=hh, json={"hidden": False})
assert r.status_code == 200, r.text
print("hidden chat + pin ok")

# group
r = c.post("/api/chats", headers=H(a), json={
    "kind": "group", "title": "Команда TELEIBO", "member_usernames": [b["username"]],
})
assert r.status_code == 201, r.text
group = r.json()["chat"]
gid = group["id"]
assert group["members_count"] == 2, group
r = c.post(f"/api/chats/{gid}/messages", headers=H(b), json={"text": "Я в группе!"})
assert r.status_code == 201, r.text
r = c.patch(f"/api/chats/{gid}/members/{b['me']['user']['id']}", headers=H(a), json={"role": "admin"})
assert r.status_code == 200, r.text
r = c.get(f"/api/chats/{gid}", headers=H(a))
assert r.json()["chat"]["members_count"] == 2, r.text
print("group ok", gid)

# channel
r = c.post("/api/chats", headers=H(a), json={
    "kind": "channel", "title": "TELEIBO News", "username": "tbo_news" + suffix, "is_public": True,
})
assert r.status_code == 201, r.text
channel = r.json()["chat"]
chid = channel["id"]
r = c.post("/api/chats/join", headers=H(b), json={"username": "tbo_news" + suffix})
assert r.status_code == 200, r.text
r = c.post(f"/api/chats/{chid}/messages", headers=H(a), json={"text": "Первый пост канала 🚀"})
assert r.status_code == 201, r.text
post = r.json()["message"]
r = c.post(f"/api/chats/{chid}/messages", headers=H(b), json={"text": "Комментарий подписчика", "reply_to_id": post["id"]})
assert r.status_code == 201, r.text
r = c.get(f"/api/chats/{chid}/messages", headers=H(b))
assert len(r.json()["messages"]) == 1, r.text
r = c.get(f"/api/chats/{chid}/messages", params={"thread": post["id"]}, headers=H(b))
assert len(r.json()["messages"]) == 1, r.text
r = c.post(f"/api/messages/{post['id']}/view", headers=H(b))
assert r.status_code == 200, r.text
r = c.get(f"/api/chats/{chid}/stats", headers=H(a))
assert r.status_code == 200 and r.json()["subscribers"] == 2, r.text
print("channel ok", chid)

# stickers
r = c.get("/api/stickers", headers=H(a))
packs = r.json()["packs"]
assert len(packs) >= 2, r.text
sticker = packs[0]["stickers"][0]
r = c.post(f"/api/chats/{cid}/messages", headers=H(a), json={"sticker_id": sticker["id"]})
assert r.status_code == 201 and r.json()["message"]["kind"] == "sticker", r.text
print("stickers ok")

# upload photo + send
from PIL import Image
import io
img = Image.new("RGB", (320, 240), (229, 72, 77))
buf = io.BytesIO(); img.save(buf, "PNG")
r = c.post("/api/uploads", headers=H(a), files={"file": ("photo.png", buf.getvalue(), "image/png")}, params={"kind": "photo"})
assert r.status_code == 200, r.text
meta = r.json()["file"]
assert meta["url"].startswith("/media/") and meta["width"] == 320, meta
r = c.post(f"/api/chats/{cid}/messages", headers=H(a), json={"kind": "photo", "text": "Фото", "attachment": meta})
assert r.status_code == 201, r.text
print("upload+photo ok", meta["url"])

# AI assist
r = c.post("/api/ai/assist", headers=H(a), json={"action": "translate", "text": "Привет, как дела?", "target_language": "en"})
assert r.status_code == 200 and r.json()["text"], r.text
print("ai translate mode:", r.json()["mode"], "->", r.json()["text"][:80])

# call
r = c.post("/api/calls/start", headers=H(a), json={"chat_id": cid, "kind": "audio"})
assert r.status_code == 200, r.text
call = r.json()["call"]
r = c.post(f"/api/calls/{call['id']}/accept", headers=H(b))
assert r.status_code == 200, r.text
r = c.post(f"/api/calls/{call['id']}/end", headers=H(a))
assert r.status_code == 200, r.text
r = c.get("/api/calls", headers=H(a))
assert r.json()["calls"], r.text
print("calls ok", call["id"])

# privacy + block
r = c.post(f"/api/users/{a['me']['user']['id']}/block", headers=H(b))
assert r.status_code == 200, r.text
r = c.get("/api/users/blocked", headers=H(b))
assert len(r.json()["users"]) == 1, r.text
r = c.post(f"/api/users/{a['me']['user']['id']}/block", headers=H(b))
print("block ok")

# profile settings
r = c.patch("/api/users/me/settings", headers=H(a), json={"theme": "dark", "accent": "#ff5b63", "font_size": 17})
assert r.status_code == 200 and r.json()["settings"]["theme"] == "dark", r.text
r = c.patch("/api/users/me", headers=H(a), json={"name": "Алиса Обновлённая", "bio": "QA"})
assert r.status_code == 200 and r.json()["user"]["name"] == "Алиса Обновлённая", r.text
print("settings+profile ok")

# recovery
r = c.post("/api/auth/recover", json={"username": b["username"], "recovery_code": b["recovery"], "new_password": "newsecret123"})
assert r.status_code == 200, r.text
new_code = r.json()["recovery_code"]
r = c.post("/api/auth/login", json={"username": b["username"], "password": "newsecret123"})
assert r.status_code == 200, r.text
print("recovery ok", new_code[:8], "...")

print("\nALL REST TESTS PASSED")
