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

    def test_short_corpus_answer_uses_the_address_from_the_last_question(self):
        self.assertIsNone(self.message("Второй.")["state"]["home"])
        self.assertIsNone(self.message("Корпус второй.")["state"]["home"])
        self.assertIsNone(self.message("Второй.")["state"]["home"])
        result = self.message("Учебная, дом 10.")
        self.assertIn("первый или второй", result["messages"][-1]["text"])
        chosen = self.message("Во втором корпусе.")
        self.assertEqual(chosen["state"]["home"], "H2")
        self.assertIsNone(chosen["pending_clarification"])
        self.assertEqual(self.desk.orders(self.sid)["orders"], [])

    def test_number_after_a_tariff_question_does_not_switch_address(self):
        self.act({"home": "H1", "usage": "downloads", "router": "C64"})
        self.message("Учебная, дом 10.")
        self.message("Сколько стоит роутер?")
        self.assertEqual(self.message("2.")["state"]["home"], "H1")

    def test_optional_concurrency_question_keeps_the_answer_in_the_quote(self):
        prompt = self.message("Учебная, 10, корпус 1")["messages"][-1]["text"]
        self.assertIn("сколько человек", prompt.lower())
        answered = self.message("Двое")
        self.assertIn("Одновременно в сети — 2", answered["view"]["household"])
        self.assertNotIn("сколько человек", answered["messages"][-1]["text"].lower())
        ready = self.act({"usage": "work", "router": "C64"})
        self.assertTrue(ready["view"]["ready"])
        self.assertIn("Одновременно в сети — 2", self.confirm(ready["revision"])["quote"]["household"])

    def test_concurrency_question_can_be_skipped_and_does_not_repeat(self):
        self.act({"home": "H1"})
        skipped = self.message("Пока не знаю")
        self.assertNotIn("сколько человек", skipped["messages"][-1]["text"].lower())
        ready = self.act({"usage": "work", "router": "C64"})
        self.assertTrue(ready["view"]["ready"])
        unrelated_number = self.message("Трое")
        self.assertNotIn("Одновременно в сети", unrelated_number["view"]["household"])

    def test_concurrent_users_supplied_with_the_address_are_not_asked_again(self):
        result = self.message("Учебная, 10, корпус 1. Одновременно в сети трое.")
        self.assertIn("Одновременно в сети — 3", result["view"]["household"])
        self.assertNotIn("сколько человек", result["messages"][-1]["text"].lower())

    def test_compound_answer_records_activity_and_concurrent_users_together(self):
        self.act({"home": "H1", "router": "C64"})
        result = self.message("Двое, смотрим фильмы.")
        self.assertEqual(result["state"]["usage"], "basic")
        self.assertIn("Одновременно в сети — 2", result["view"]["quote"]["household"])
        self.assertTrue(result["view"]["ready"])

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

    def test_compare_home_is_read_only_and_preserves_active_account_rules(self):
        self.act({"home":"H5", "router":"C64", "usage":"family"})
        first = self.message("Я уже ваш абонент.")
        result = self.desk.compare_home(self.sid, "H1")
        self.assertEqual(result["current"]["first"], 1950)
        self.assertEqual(result["alternative"]["offers"], [])
        self.assertEqual(self.desk.read(self.sid), first)
        self.assertEqual(self.desk.orders(self.sid)["orders"], [])

    def test_structured_unknown_address_and_operator_review(self):
        packet = self.desk.mutate(self.sid, "action", {"revision":0,"changes":{"home":"UNKNOWN"},
                                 "address_fixture":{"street":"Тестовая","number":77,"corpus":3}})
        self.assertEqual(packet["view"]["home_label"], "Тестовая, 77, корпус 3")
        order = self.confirm(packet["revision"])
        self.assertEqual(order["quote"]["address_ref"], "TEST-077-K3")
        self.assertEqual(order["kind"], "coverage")
        other_sid = self.desk.session_key(None)
        with self.assertRaises(Problem) as other:
            self.desk.set_status(other_sid, {"id":order["id"],"status":"working"})
        self.assertEqual(other.exception.status, 404)
        with self.assertRaises(Problem) as skipped:
            self.desk.set_status(self.sid, {"id":order["id"],"status":"closed","outcome":"clean"})
        self.assertEqual(skipped.exception.status, 409)
        self.desk.set_status(self.sid, {"id":order["id"],"status":"working"})
        self.desk.set_status(self.sid, {"id":order["id"],"status":"closed","outcome":"clean"})
        with closing(self.desk.connect()) as db:
            import casework
            self.assertEqual(casework.review_metrics(db)["reviewed"], 0)
        packet = self.act({"home":"H4","usage":"family","router":"C64"})
        order = self.confirm(packet["revision"])
        self.desk.set_status(self.sid, {"id":order["id"],"status":"working"})
        for _ in range(2):
            self.desk.set_status(self.sid, {"id":order["id"],"status":"closed","outcome":"clean"})
        with closing(self.desk.connect()) as db:
            self.assertEqual(casework.review_metrics(db), {"reviewed":1,"clean":1,"declined":0,"clarification":0})

    def test_known_address_in_form_needs_building_and_resolves_exact_match(self):
        body = {"revision":0,"changes":{"home":"UNKNOWN"},"address_fixture":{"street":"Учебная","number":10}}
        with self.assertRaises(Problem) as err:
            self.desk.mutate(self.sid, "action", body)
        self.assertEqual(err.exception.status, 422)
        body["address_fixture"]["corpus"] = 2
        self.assertEqual(self.desk.mutate(self.sid, "action", body)["view"]["home"], "H2")

    def test_known_home_without_offers_keeps_its_directory_id(self):
        packet = self.message("Тестовая, дом 20, корпус 2. Хотим подключить интернет.")
        self.assertEqual(packet["view"]["coverage"], "no_offers")
        receipt = self.confirm(packet["revision"])
        self.assertEqual(receipt["kind"], "coverage")
        self.assertEqual(receipt["quote"]["address_ref"], "H6")
        self.assertEqual(receipt["quote"]["coverage_check_reason"], "no_active_offers")
        self.assertIsNone(receipt["quote"]["upfront_rub"])

    def test_directory_outage_pauses_confirmation_and_does_not_generate_leads(self):
        first = self.act({"home":"H4","router":"C64","usage":"family"})
        with patch.dict(os.environ, SKYNET_COVERAGE_STATUS="unavailable"):
            stalled = self.desk.read(self.sid)
            self.assertFalse(stalled["view"]["ready"])
            self.assertEqual(stalled["view"]["coverage"], "unavailable")
            self.assertIsNone(stalled["view"]["quote"])
            with self.assertRaises(Problem) as unavailable:
                self.confirm(first["revision"])
            self.assertEqual(unavailable.exception.status, 503)
            self.assertEqual(self.desk.tickets(self.sid)["tickets"], [])
        self.assertEqual(self.confirm(first["revision"])["quote"]["upfront_rub"], 3200)

    def test_status_by_message_reads_only_the_current_browsers_receipt(self):
        first = self.act({"home":"H2","router":"C54","usage":"basic"})
        order = self.confirm(first["revision"])
        self.desk.set_status(self.sid, {"id":order["id"],"status":"working"})
        result = self.message("Что с моей заявкой?")
        answer = result["messages"][-1]
        self.assertEqual(result["revision"], first["revision"])
        self.assertEqual(answer["trace"]["mode"], "ticket-status")
        self.assertIn("В работе", answer["text"])
        self.assertIn(order["id"], answer["text"])
        stranger = self.desk.session_key(None)
        other = self.desk.mutate(stranger, "message", {"revision":0, "text":"Статус заявки " + order["id"]})
        self.assertNotIn(order["id"], other["messages"][-1]["text"])
        self.assertEqual(self.desk.metrics()["connections"], 1)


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
