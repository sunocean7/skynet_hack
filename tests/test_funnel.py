"""Reconcile six fictitious storefront journeys with their operator receipts."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import casework
from server import Desk, Problem


class Funnel(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict("os.environ", SKYNET_LANGUAGE="rules", SKYNET_COVERAGE_STATUS="available"))
        self.path = Path(self.enterContext(TemporaryDirectory())) / "funnel.sqlite3"
        self.desk = Desk(self.path)

    def do(self, guest, operation, **body):
        revision = self.desk.read(guest)["revision"]
        return self.desk.mutate(guest, operation, {"revision": revision, **body})

    def test_six_visitors_five_selections_two_applications_one_accepted_without_questions(self):
        sale, refused, address, budget, region, browse = [self.desk.session_key(None) for _ in range(6)]
        self.desk.read(browse)

        result = self.do(sale, "action", changes={"home":"H1", "router":"C54", "usage":"downloads",
                                                   "offer":"H1000", "equipment":"add"})
        self.assertEqual(result["view"]["quote"]["upfront_rub"], 5300)
        revised = self.do(sale, "message", text="Ой, на наклейке C64. Свой оставлю. Сколько теперь?")
        self.assertEqual(revised["view"]["quote"]["upfront_rub"], 1800)
        self.do(refused, "action", changes={"home":"H4", "router":"C64", "usage":"downloads"})
        for guest, outcome in ((sale, "clean"), (refused, "declined")):
            order = self.do(guest, "confirm")["order"]
            self.assertEqual(self.do(guest, "confirm")["order"]["id"], order["id"])
            self.desk.set_status(guest, {"id":order["id"], "status":"working"})
            self.desk.set_status(guest, {"id":order["id"], "status":"closed", "outcome":outcome})

        self.do(address, "action", changes={"home":"UNKNOWN"})
        self.assertEqual(self.do(address, "confirm")["order"]["kind"], "coverage")
        self.do(budget, "action", changes={"home":"H4", "router":"C64", "usage":"downloads"})
        self.do(budget, "message", text="Хочу до 700 рублей в месяц")
        with self.assertRaises(Problem) as blocked:
            self.do(budget, "confirm")
        self.assertEqual(blocked.exception.status, 422)
        first = self.do(budget, "handoff", reason="tariff")["handoff"]
        self.assertEqual(self.do(budget, "handoff", reason="tariff")["handoff"]["id"], first["id"])
        for text in ("Какие у вас тарифы в Выборгском районе?", "В Ленобласти.", "Квартира."):
            regional = self.do(region, "message", text=text)
        self.assertIn("M-400", regional["messages"][-1]["text"])
        self.assertFalse(self.desk.tickets(region)["tickets"])

        restarted = Desk(self.path)
        self.assertEqual(restarted.metrics(), {"started":5, "quoted":3, "ready":3,
                                               "connections":2, "coverage_requests":1, "corrected":1})
        cases = [ticket for guest in (sale, refused, address, budget, region, browse)
                 for ticket in restarted.tickets(guest)["tickets"]]
        self.assertEqual(sorted(t["kind"] for t in cases), ["connection", "connection", "consultation", "coverage"])
        with closing(restarted.connect()) as db:
            self.assertEqual(casework.review_metrics(db), {"clean":1, "clarification":0, "declined":1, "reviewed":2})

    def test_status_support_and_rejected_inputs_do_not_open_a_selection(self):
        guest = self.desk.session_key(None)
        for text in ("Какой статус моей заявки?", "Дважды списали деньги за интернет.",
                     "Напиши сортировку пузырьком"):
            self.do(guest, "message", text=text)
        with self.assertRaises(Problem):
            self.do(guest, "action", changes={"offer":"missing"})
        with self.assertRaises(Problem):
            self.do(guest, "message", text=" ")
        self.assertEqual(self.desk.metrics()["started"], 0)

    def test_regional_retries_reset_and_historical_read_do_not_create_extra_starts(self):
        guest = self.desk.session_key(None)
        body = {"text":"Какие у вас тарифы в Выборгском районе?", "revision":0}
        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(lambda _: self.desk.mutate(guest, "message", body), range(8)))
        self.do(guest, "action", changes={"home":"H1"})
        self.do(guest, "reset")
        with self.assertRaises(Problem) as stale:
            self.desk.mutate(guest, "message", body)
        self.assertEqual(stale.exception.status, 409)
        self.desk = Desk(self.path)
        self.desk.read(guest)
        self.assertEqual(self.desk.metrics()["started"], 1)
        self.do(guest, "message", text=body["text"])
        self.assertEqual(self.desk.metrics()["started"], 2)
