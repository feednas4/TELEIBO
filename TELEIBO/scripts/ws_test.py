import asyncio
import json
import os
import random
import sys

import httpx
import websockets

sys.stdout.reconfigure(encoding="utf-8")
BASE = os.environ.get("TELEIBO_TEST_BASE", "http://127.0.0.1:8000").rstrip("/")
WS = BASE.replace("https://", "wss://").replace("http://", "ws://") + "/ws"
c = httpx.Client(base_url=BASE, timeout=60)
suffix = str(random.randint(1000, 9999))


def H(u):
    return {"Authorization": f"Bearer {u['token']}"}


def reg(name, username):
    r = c.post("/api/auth/register", data={"name": name, "username": username, "password": "secret1234"})
    assert r.status_code == 201, r.text
    return {"token": r.json()["token"], "me": r.json()["me"]}


a = reg("WS Алиса", "wsa" + suffix)
b = reg("WS Боб", "wsbob" + suffix)
r = c.post("/api/chats/direct", headers=H(a), json={"username": "wsbob" + suffix})
assert r.status_code == 200, r.text
cid = r.json()["chat"]["id"]


async def wait_for(ws, wanted, timeout=8):
    seen = []
    end = asyncio.get_event_loop().time() + timeout
    while asyncio.get_event_loop().time() < end:
        try:
            raw = await asyncio.wait_for(ws.recv(), timeout=max(0.1, end - asyncio.get_event_loop().time()))
        except asyncio.TimeoutError:
            break
        data = json.loads(raw)
        seen.append(data.get("type"))
        if data.get("type") == wanted:
            return data
    raise AssertionError(f"did not get {wanted}, saw {seen}")


async def main():
    async with websockets.connect(f"{WS}?token={a['token']}") as wa, websockets.connect(f"{WS}?token={b['token']}") as wb:
        ra = await wait_for(wa, "ready")
        rb = await wait_for(wb, "ready")
        print("ready", ra["user_id"], rb["user_id"])
        # drain initial presence
        await asyncio.sleep(0.3)
        while True:
            try:
                await asyncio.wait_for(wa.recv(), timeout=0.2)
            except Exception:
                break
        while True:
            try:
                await asyncio.wait_for(wb.recv(), timeout=0.2)
            except Exception:
                break

        # typing
        await wb.send(json.dumps({"type": "typing", "chat_id": cid, "state": True}))
        ev = await wait_for(wa, "typing")
        assert ev["chat_id"] == cid and ev["state"] is True, ev
        print("typing ok")

        # message realtime
        r = c.post(f"/api/chats/{cid}/messages", headers=H(a), json={"text": "Realtime привет"})
        assert r.status_code == 201, r.text
        mid = r.json()["message"]["id"]
        ev = await wait_for(wb, "message:new")
        assert ev["message"]["id"] == mid, ev
        print("message:new ok")

        # delivered + read
        await wb.send(json.dumps({"type": "delivered", "chat_id": cid, "message_id": mid}))
        await wait_for(wa, "delivered")
        await wb.send(json.dumps({"type": "read", "chat_id": cid, "message_id": mid}))
        ev = await wait_for(wa, "read")
        assert ev["message_id"] == mid, ev
        print("delivered+read ok")

        # hidden filtering
        r = c.post("/api/users/me/pin", headers=H(b), json={"pin": "1357", "password": "secret1234"})
        assert r.status_code == 200, r.text
        r = c.post(f"/api/chats/{cid}/hidden", headers=H(b), json={"hidden": True})
        assert r.status_code == 200, r.text
        await asyncio.sleep(0.3)
        r = c.post(f"/api/chats/{cid}/messages", headers=H(a), json={"text": "Скрытое сообщение"})
        assert r.status_code == 201, r.text
        ev = await wait_for(wb, "chat:activity")
        assert ev["hidden"] is True and ev.get("message_id"), ev
        print("hidden content filtered ok")

        await wb.send(json.dumps({"type": "hidden:unlock", "pin": "1357"}))
        ev = await wait_for(wb, "hidden:unlocked")
        assert cid in ev["chat_ids"], ev
        r = c.post(f"/api/chats/{cid}/messages", headers=H(a), json={"text": "Открытое сообщение"})
        ev = await wait_for(wb, "message:new")
        assert ev["message"]["text"] == "Открытое сообщение", ev
        print("hidden unlock + realtime ok")

        # call signaling
        r = c.post("/api/calls/start", headers=H(a), json={"chat_id": cid, "kind": "video"})
        assert r.status_code == 200, r.text
        call_id = r.json()["call"]["id"]
        inc = await wait_for(wb, "call:incoming")
        assert inc["call"]["id"] == call_id, inc
        r = c.post(f"/api/calls/{call_id}/accept", headers=H(b))
        assert r.status_code == 200, r.text
        await wait_for(wa, "call:accepted")
        await wa.send(json.dumps({"type": "call:offer", "call_id": call_id, "to": b["me"]["user"]["id"], "payload": {"sdp": "v=0 test"}}))
        offer = await wait_for(wb, "call:offer")
        assert offer["payload"]["sdp"] == "v=0 test" and offer["from"] == a["me"]["user"]["id"], offer
        r = c.post(f"/api/calls/{call_id}/end", headers=H(a))
        assert r.status_code == 200, r.text
        await wait_for(wb, "call:ended")
        print("call signaling ok")

        # presence on disconnect
        await wb.close()
        ev = await wait_for(wa, "presence", timeout=6)
        assert ev["user_id"] == b["me"]["user"]["id"] and ev["online"] is False, ev
        print("presence offline ok")

    print("\nALL WEBSOCKET TESTS PASSED")


asyncio.run(main())
