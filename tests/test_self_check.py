from contextlib import closing
import json
import os
from pathlib import Path
import tempfile
from threading import Thread
from urllib.error import HTTPError
from urllib.request import Request, urlopen
import unittest
from unittest.mock import patch

from server import make_server


class LiveCheck(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.dict(os.environ, SKYNET_LANGUAGE="rules", SKYNET_COVERAGE_STATUS="available"))
        self.server = self.enterContext(make_server(0, Path(folder) / "visitors.sqlite3"))
        self.origin = f"http://127.0.0.1:{self.server.server_port}"
        thread = Thread(target=self.server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join, 3)
        self.addCleanup(self.server.shutdown)

    def post(self, origin, body=None):
        headers = {"Content-Type": "application/json"}
        if origin is not None:
            headers["Origin"] = origin
        request = Request(self.origin + "/api/self-check", json.dumps(body or {}).encode(), headers)
        with urlopen(request, timeout=15) as response:
            return json.load(response)

    def test_receipts_are_live_and_visitors_database_is_untouched(self):
        visitor = self.server.desk.session_key(None)
        self.server.desk.mutate(visitor, "action", {"revision": 0, "changes": {"home": "UNKNOWN"}})
        self.server.desk.mutate(visitor, "confirm", {"revision": self.server.desk.read(visitor)["revision"]})
        before = self.server.desk.orders(visitor)
        with closing(self.server.desk.connect()) as db:
            for _ in range(2):
                result = self.post(self.origin)
                self.assertTrue(result["passed"])
                turns = [s for s in result["steps"] if "utterance" in s]
                self.assertEqual([s["engine"] for s in turns], ["rules", "rules"])
                self.assertEqual([s["actual"]["upfront_rub"] for s in turns], [5300, 1800])
                first, second = result["steps"][-1]["receipts"]
                self.assertTrue(first)
                self.assertEqual(first, second)
                self.assertFalse(db.execute("SELECT 1 FROM orders WHERE id=?", (first,)).fetchone())
                self.assertEqual(db.execute("SELECT count(*) FROM sessions").fetchone()[0], 1)
        self.assertEqual(before, self.server.desk.orders(visitor))

    def test_no_same_origin_no_parameters_and_one_run_at_a_time(self):
        for origin, body, expected in [(None, {}, 403), ("https://other.invalid", {}, 403),
                                       (self.origin, {"anything": "ignored?"}, 400)]:
            with self.assertRaises(HTTPError) as err:
                self.post(origin, body)
            self.assertEqual(err.exception.code, expected)
        with self.server.self_check_lock:
            with self.assertRaises(HTTPError) as err:
                self.post(self.origin)
        self.assertEqual(err.exception.code, 409)

    def test_failure_is_reported_and_next_run_is_available(self):
        with patch.dict(os.environ, SKYNET_COVERAGE_STATUS="unavailable"):
            failed = self.post(self.origin)
        self.assertFalse(failed["passed"])
        self.assertTrue(failed["error"]["stage"])
        self.assertTrue(self.post(self.origin)["passed"])
