import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import installation
from casework import service_outage
from evaluate_product import run_case
from server import Desk, Problem


class PurchaseConditions(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, SKYNET_LANGUAGE="rules"))
        db = Path(self.enterContext(tempfile.TemporaryDirectory())) / "demo.sqlite"
        self.desk = Desk(db)
        self.sid = self.desk.session_key(None)
        self.session = self.desk.read(self.sid)
        self.perform("action", changes=dict(home="H1", offer="H1000", router="C64", usage="downloads"))

    def perform(self, op, **body):
        self.session = self.desk.mutate(self.sid, op, {"revision": self.session["revision"], **body})
        return self.session["view"]

    def test_two_proposed_dates_need_a_choice_before_checkout(self):
        view = self.perform("message", text="Подключить 29 ноября или 5 декабря.")
        self.assertFalse(view["ready"])
        with self.assertRaises(Problem):
            self.perform("confirm")
        self.assertTrue(self.perform("message", text="29 ноября")["ready"])
        self.perform("confirm")
        self.assertEqual(self.session["order"]["quote"]["requested_connection_window"], "2026-11-29")

    def test_rejected_and_relative_dates_cannot_reinstate_an_expired_discount(self):
        for words in ("Подключение не 29 ноября, а 5 декабря", "Подключение 05.12",
                      "Подключиться через неделю"):
            self.assertEqual(installation.requested(words, "2026-11-28"), "2026-12-05")
        view = self.perform("message", text="Подключение 05.12")
        self.assertNotIn("H1000", view["available_offer_ids"])
        with self.assertRaises(Problem):
            self.perform("confirm")

    def test_100_mbit_terminal_caps_both_equipment_options_and_the_receipt(self):
        view = self.perform("message", text="У моего оптического терминала порт только 100 Мбит/с.")
        self.assertEqual([r["limit_mbps"] for r in view["comparison"]], [100, 100])
        self.assertEqual(view["quote"]["download_minutes"], 66.7)
        self.assertTrue(view["plan_comparison"]["equal_limit"])
        self.perform("message", text="Терминал установлен.")
        self.perform("confirm")
        self.assertEqual(self.session["order"]["quote"]["limit_mbps"], 100)

    def test_present_incident_and_resolved_incident_are_distinguished(self):
        self.assertTrue(service_outage("Раньше связь работала. Сегодня дома пропал интернет."))
        self.assertFalse(service_outage("Сегодня дома пропал интернет, но сейчас всё работает."))
        self.assertFalse(service_outage("Раньше у соседа пропал интернет."))

    def test_receipt_mismatch_counts_even_when_the_price_matches(self):
        # Deliberately false expectation exercises the scorer rather than the calculator.
        case = {"id": "oracle", "case": "Проверка счётчика", "setup":
                    {"home": "H1", "usage": "downloads", "router": "C64", "offer": "H1000"},
                "steps": [{"confirm": True, "expect":
                    {"orders": 1, "receipt_first": 1800, "receipt_router": "C54"}}]}
        result, _, _ = run_case(self.desk, case)
        self.assertFalse(result["passed"])
        self.assertTrue(result["wrong_or_unrequested_order"])
