import os
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from server import Desk, Problem


class GuestHandoff(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "guest.sqlite"
        self.desk = Desk(self.path)
        self.guest = self.desk.session_key(None)
        mode = patch.dict(os.environ, SKYNET_LANGUAGE="rules")
        mode.start()
        self.addCleanup(mode.stop)

    def send(self, kind, **data):
        revision = self.desk.read(self.guest)["revision"]
        return self.desk.mutate(self.guest, kind, {"revision": revision, **data})

    def test_offline_directory_hands_the_selected_conditions_to_a_human_once(self):
        selected = self.send("action", changes={"home": "H1", "usage": "downloads", "router": "C54",
                                                "offer": "H1000", "equipment": "add"})
        price = selected["view"]["quote"]["upfront_rub"]
        rev = selected["revision"]
        with patch.dict(os.environ, SKYNET_COVERAGE_STATUS="unavailable"):
            response = self.send("message", text="Оператора, пожалуйста")
            self.assertEqual(response["messages"][-1]["handoff_reason"], "coverage")
            self.assertEqual(response["view"]["open_consultations"], {})
            self.assertEqual(self.desk.tickets(self.guest)["tickets"], [])
            with self.assertRaises(Problem) as failed_sale:
                self.send("confirm")
            self.assertEqual(failed_sale.exception.status, 503)

            def request(_):
                return self.desk.mutate(self.guest, "handoff", {"revision": rev, "reason": "coverage"})["handoff"]

            with ThreadPoolExecutor(max_workers=4) as pool:
                attempts = list(pool.map(request, range(5)))
            self.assertTrue(all(receipt == attempts[0] for receipt in attempts))
            ref = attempts[0]["id"]
            self.desk = Desk(self.path)
            open_ticket = self.desk.read(self.guest)["view"]["open_consultations"]["coverage"]
            self.assertEqual((open_ticket["id"], open_ticket["status"]), (ref, "received"))
            tickets = self.desk.tickets(self.guest)["tickets"]
            self.assertEqual([(t["id"], t["kind"]) for t in tickets], [(ref, "consultation")])
            summary = tickets[0]["quote"]
            self.assertEqual(summary["home_label"], selected["view"]["home_label"])
            self.assertEqual(summary["requested_offer_label"], selected["view"]["quote"]["offer_label"])
            self.assertEqual(summary["router_label"], selected["view"]["router_label"])
            self.assertEqual(summary["usage_label"], selected["view"]["usage_label"])
            self.assertIsNone(summary["offer_label"])
            self.assertIsNone(summary["upfront_rub"])
            self.assertIn("покрытие", summary["next_step"])
            self.assertIn(ref, self.send("message", text="Можно с оператором?")["messages"][-1]["text"])
            self.assertEqual(self.desk.metrics()["connections"], 0)
            self.assertEqual(self.desk.orders(self.guest)["orders"], [])
            other_guest = self.desk.session_key(None)
            self.assertEqual(self.desk.tickets(other_guest)["tickets"], [])
            self.assertEqual(self.desk.read(other_guest)["view"]["open_consultations"], {})
        self.assertEqual(self.desk.read(self.guest)["view"]["quote"]["upfront_rub"], price)
        self.assertEqual(self.desk.orders(self.guest)["orders"], [])

    def test_an_open_consultation_is_updated_only_on_a_new_deliberate_submission(self):
        self.send("action", changes={"home": "H1", "usage": "downloads", "router": "C54"})
        ref = self.send("handoff", reason="equipment")["handoff"]["id"]
        self.desk.set_status(self.guest, {"id": ref, "status": "working"})
        self.send("action", changes={"router": "C64"})
        self.assertIn("C54", self.desk.tickets(self.guest)["tickets"][0]["quote"]["router_label"])
        resent = self.send("handoff", reason="equipment")["handoff"]
        self.assertEqual((resent["id"], resent["status"]), (ref, "working"))
        tickets = self.desk.tickets(self.guest)["tickets"]
        self.assertEqual(len(tickets), 1)
        self.assertIn("C64", tickets[0]["quote"]["router_label"])
        self.desk.set_status(self.guest, {"id": ref, "status": "closed"})
        self.assertFalse(self.desk.read(self.guest)["view"]["open_consultations"])
        self.assertEqual(self.send("handoff", reason="equipment")["handoff"]["status"], "closed")
        self.assertEqual(len(self.desk.tickets(self.guest)["tickets"]), 1)

    def test_directory_failure_preserves_an_explicit_synthetic_unknown_address(self):
        self.send("action", changes={"home": "UNKNOWN"},
                  address_fixture={"street": "Тестовая", "number": 817, "corpus": 2})
        with patch.dict(os.environ, SKYNET_COVERAGE_STATUS="unavailable"):
            self.send("handoff", reason="coverage")
        summary = self.desk.tickets(self.guest)["tickets"][0]["quote"]
        self.assertEqual(summary["home_label"], "Тестовая, 817, корпус 2")
        self.assertIsNone(summary["upfront_rub"])

    def test_declining_an_operator_sends_no_request_and_offers_no_handoff(self):
        for message in ("У конкурента дешевле, оператор мне не нужен", "Не соединяйте с оператором"):
            with self.subTest(message=message):
                result = self.send("message", text=message)
                self.assertNotIn("handoff_reason", result["messages"][-1])
                self.assertEqual(self.desk.tickets(self.guest)["tickets"], [])
