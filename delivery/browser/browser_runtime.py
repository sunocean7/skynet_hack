"""Small browser adapter to the same Desk used in the Python demo."""
import base64
from contextlib import closing
import json
import os
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

os.environ["SKYNET_LANGUAGE"] = "rules"

from server import Desk, Problem
import casework
import grounding
import language
import self_check


def open_session(saved):
    global desk, sid
    db_path = Path("/tmp/browser-demo.sqlite")
    saved = json.loads(saved) if saved else {}
    if saved.get("db"):
        db_path.write_bytes(base64.b64decode(saved["db"]))
    desk = Desk(db_path)
    sid = desk.session_key(saved.get("sid"))
    if saved.get("sid") == sid and saved.get("chat"):
        desk.chats[sid] = saved["chat"]


def save_session():
    # Persist only within this browser tab. No connection or external DB exists.
    with closing(desk.connect()) as db:
        db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    return {"sid": sid, "chat": desk.chat(sid),
            "db": base64.b64encode(desk.path.read_bytes()).decode("ascii")}


def needs_help_search(text):
    return grounding.question_only(text) and not grounding.retrieve(text)


def cloud_state_json():
    state = desk.read(sid)["state"]
    shared = {key: state.get(key) if state.get(key) in language.FIELDS[key] else None
              for key in ("router", "usage", "offer", "equipment")}
    shared["home"] = "known" if state.get("home") in language.FIELDS["home"] and state["home"] != "UNKNOWN" else None
    return json.dumps(shared)


def respond(method, url, payload, support_hint=None, cloud_hint_json=None):
    parts = urlsplit(url)
    key = parts.path.removeprefix("/api/")
    body = json.loads(payload) if payload else {}
    try:
        if method == "POST":
            if key == "status":
                result = desk.set_status(sid, body)
            elif key == "self-check":
                result = self_check.run(Desk)
            elif key in {"action", "message", "reset", "handoff", "confirm"}:
                cloud_hint = None
                if key == "message" and isinstance(cloud_hint_json, str) and len(cloud_hint_json) <= 512:
                    try:
                        cloud_hint = json.loads(cloud_hint_json)
                    except (ValueError, RecursionError):
                        pass
                result = desk.mutate(sid, key, body, support_hint=support_hint, cloud_hint=cloud_hint)
            else:
                raise Problem(404, "Неизвестное действие.")
        elif key == "session":
            result = desk.read(sid)
        elif key == "tickets":
            result = desk.tickets(sid)
        elif key == "orders":
            result = desk.orders(sid)
        elif key == "application":
            result = casework.form_packet(desk.read(sid))
        elif key == "compare-home":
            result = desk.compare_home(sid, parse_qs(parts.query).get("home", [""])[0])
        elif key == "metrics":
            result = desk.metrics()
        elif key == "review-metrics":
            with closing(desk.connect()) as db:
                result = casework.review_metrics(db)
        else:
            raise Problem(404, "Неизвестная страница.")
        reply = {"status": 200, "value": result}
        if method == "POST" or key == "session":
            reply["save"] = save_session()
    except Problem as err:
        reply = {"status": err.status, "value": {"error": err.message}}
    return json.dumps(reply, ensure_ascii=False)
