import concurrent.futures
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from urllib.error import HTTPError
from urllib.request import HTTPCookieProcessor, Request, build_opener
from unittest.mock import patch

from server import Desk, Problem, make_server


class Transactions(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.db = Path(temp.name) / "desk.db"
        self.desk = Desk(self.db)
        self.sid = self.desk.session_key(None)
        env = patch.dict(os.environ, SKYNET_LANGUAGE="rules")
        env.start()
        self.addCleanup(env.stop)

    def act(self, changes):
        rev = self.desk.read(self.sid)["revision"]
        return self.desk.mutate(self.sid, "action", {"changes": changes, "revision": rev})

    def message(self, text):
        rev = self.desk.read(self.sid)["revision"]
        return self.desk.mutate(self.sid, "message", {"text": text, "revision": rev})

    def confirm(self, revision):
        return self.desk.mutate(self.sid, "confirm", {"revision": revision})["order"]

    def test_simultaneous_double_click_has_one_receipt(self):
        packet = self.act({"home":"H1", "usage":"downloads", "router":"C64"})
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            receipts = list(pool.map(self.confirm, [packet["revision"]] * 8))
        self.assertEqual(len({order["id"] for order in receipts}), 1)
        self.assertEqual(self.desk.metrics()["connections"], 1)
        self.assertEqual(len(self.desk.orders(self.sid)["orders"]), 1)

    def test_wrong_tab_cannot_submit_old_expensive_offer(self):
        prev = self.act({"home":"H1", "usage":"downloads", "router":"C54", "equipment":"add"})
        self.assertEqual(prev["view"]["quote"]["upfront_rub"], 5300)
        changed = self.act({"router":"C64"})
        self.assertEqual(changed["view"]["quote"]["upfront_rub"], 1800)
        with self.assertRaises(Problem) as exc:
            self.confirm(prev["revision"])
        self.assertEqual(exc.exception.status, 409)
        self.assertEqual(self.desk.orders(self.sid)["orders"], [])

    def test_restart_preserves_receipt_but_not_raw_chat(self):
        self.act({"home":"H1", "router":"C64", "usage":"downloads"})
        marker = "Контрольный маркер для временной истории диалога"
        packet = self.message(marker)
        self.assertIn(marker, str(packet["messages"]))
        order = self.confirm(packet["revision"])
        restarted = Desk(self.db)
        self.assertEqual(restarted.session_key(self.sid), self.sid)
        self.assertEqual(restarted.read(self.sid)["order"], order)
        self.assertNotIn(marker, str(restarted.read(self.sid)["messages"]))
        with closing(sqlite3.connect(self.db)) as db:
            self.assertNotIn(marker, str(list(db.iterdump())))

    def test_separate_browser_and_immutable_receipt(self):
        first = self.act({"home":"H1", "router":"C54", "usage":"downloads", "equipment":"add"})
        order = self.confirm(first["revision"])
        self.act({"router":"C64"})
        self.assertEqual(self.desk.orders(self.sid)["orders"][0]["quote"]["upfront_rub"], 5300)
        self.assertEqual(self.desk.orders(self.desk.session_key(None))["orders"], [])
        self.assertEqual(order["quote"], first["view"]["quote"])

    def test_one_funnel_entry_per_draft(self):
        self.assertEqual(self.desk.metrics()["started"], 0)
        self.act({"home":"H1", "router":"C54", "usage":"downloads"})
        self.message("Сколько стоит активация?")
        changed = self.act({"router":"C64"})
        self.confirm(changed["revision"])
        self.confirm(changed["revision"])
        self.desk.mutate(self.sid, "reset", {})
        second = self.act({"home":"UNKNOWN"})
        order = self.confirm(second["revision"])
        self.assertEqual(order["quote"]["address_ref"], "DEMO-099")
        self.assertEqual(self.desk.metrics(), {"started":2, "quoted":1, "ready":1,
                                               "connections":1, "coverage_requests":1, "corrected":1})

    def test_ambiguous_correction_persists_and_blocks_a_stale_card(self):
        self.act({"home":"H1", "router":"C64", "usage":"downloads"})
        packet = self.message("Адрес исправь, Учебная, 10")
        self.assertEqual(packet["pending_clarification"], "home")
        self.assertFalse(packet["view"]["ready"])
        restarted = Desk(self.db)
        with self.assertRaises(Problem) as exc:
            restarted.mutate(self.sid, "confirm", {"revision":packet["revision"]})
        self.assertEqual(exc.exception.status, 422)
        self.assertTrue(self.act({"home":"H2"})["view"]["ready"])


class HttpInterface(unittest.TestCase):
    def test_initial_page_order_and_body_validation(self):
        with tempfile.TemporaryDirectory() as work, make_server(0, Path(work)/"http.db") as app:
            thread = threading.Thread(target=app.serve_forever, daemon=True)
            thread.start()
            try:
                opener = build_opener(HTTPCookieProcessor())
                base = f"http://127.0.0.1:{app.server_port}"
                for path in ("/", "/site", "/operator", "/api/health", "/static/sky.webp"):
                    with opener.open(base+path) as response:
                        self.assertEqual(response.status, 200)
                with opener.open(base+"/api/session") as first:
                    self.assertIn("HttpOnly", first.headers["Set-Cookie"])
                    rev = json.load(first)["revision"]
                data = json.dumps({"revision": rev, "changes":{"upfront_rub":1}}).encode()
                request = Request(base+"/api/action", data, {"Content-Type":"application/json"})
                with self.assertRaises(HTTPError) as exc:
                    opener.open(request)
                self.assertEqual(exc.exception.code, 400)
                with opener.open(base+"/api/orders") as response:
                    self.assertEqual(json.load(response)["orders"], [])
            finally:
                app.shutdown()
                thread.join(timeout=3)


if __name__ == "__main__":
    unittest.main()
