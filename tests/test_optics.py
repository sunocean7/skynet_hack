import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import casework
from server import Desk, Problem


class OpticalAccess(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, SKYNET_LANGUAGE="rules"))
        work = self.enterContext(tempfile.TemporaryDirectory())
        self.desk = Desk(Path(work) / "shop.sqlite3")
        self.sid = self.desk.session_key(None)
        self.session = self.desk.read(self.sid)
        self.act(home="H1", offer="H1000", router="C64", usage="downloads")
        self.say("Мой бюджет до 700 рублей в месяц.")

    def mutate(self, operation, **body):
        self.session = self.desk.mutate(self.sid, operation, {"revision": self.session["revision"], **body})
        return self.session["view"]

    def act(self, **changes):
        return self.mutate("action", changes=changes)

    def say(self, text):
        return self.mutate("message", text=text)

    def test_demo_fact_and_reference_questions_leave_offer_and_state_intact(self):
        before = self.session
        self.assertEqual(before["view"]["optical_terminal"], "installed_gigabit")
        self.assertEqual(before["view"]["quote"]["upfront_rub"], 1800)
        for question in ("Можно воткнуть оптику в WR3000?", "Можно воткнуть оптику в WR3000",
                         "Что делать, если у меня нет оптического терминала?"):
            view = self.say(question)
            self.assertEqual(self.session["state"], before["state"])
            self.assertEqual(self.session["revision"], before["revision"])
            self.assertTrue(view["ready"])
            answer = self.session["messages"][-1]
            self.assertIn("WAN", answer["text"])
            self.assertIn("PON", answer["text"])
            self.assertGreaterEqual(len(answer["sources"]), 2)
            if "WR3000" in question:
                self.assertEqual(len(answer["sources"]), 4)
        self.assertEqual(self.desk.orders(self.sid)["orders"], [])

    def test_missing_terminal_blocks_sale_and_carries_the_issue_to_the_operator(self):
        state = self.session["state"]
        view = self.say("У меня нет оптического терминала. Что делать?")
        self.assertEqual(self.session["state"], state)
        self.assertFalse(view["ready"])
        self.assertEqual(view["optical_terminal"], "missing")
        self.assertEqual(view["quote"]["equipment_rub"], 0)
        self.assertIsNone(casework.form_packet(self.session)["form"]["first_payment_rub"])
        self.say("Сколько платить при подключении?")
        self.assertIn("итог пока неизвестен", self.session["messages"][-1]["text"])
        with self.assertRaises(Problem) as blocked:
            self.mutate("confirm")
        self.assertEqual(blocked.exception.status, 422)
        self.mutate("handoff", reason="equipment")
        ticket = self.desk.tickets(self.sid)["tickets"][0]
        self.assertEqual(ticket["kind"], "consultation")
        self.assertEqual(ticket["quote"]["optical_terminal"], "missing")
        self.assertIsNone(ticket["quote"]["upfront_rub"])
        self.assertFalse(self.desk.orders(self.sid)["orders"])
        view = self.say("Уточнил, гигабитный оптический терминал уже установлен.")
        self.assertTrue(view["ready"])
        self.assertEqual(view["quote"]["upfront_rub"], 1800)
        self.assertEqual(self.session["state"]["monthly_budget_rub"], 700)
        self.mutate("confirm")
        self.assertEqual(len(self.desk.orders(self.sid)["orders"]), 1)

    def test_check_is_scoped_to_the_home_and_the_published_pon_offer(self):
        self.say("Оптического терминала у меня нет.")
        view = self.act(offer="H100")
        self.assertTrue(view["ready"])
        self.assertNotIn("optical_terminal", view)
        self.assertFalse(self.act(offer="H1000")["ready"])
        neighboring = self.act(home="H2")
        self.assertTrue(neighboring["budget_no_match"])
        self.assertNotIn("optical_terminal", self.session["view"])
        view = self.act(home="H1", offer="H1000")
        self.assertEqual(view["optical_terminal"], "installed_gigabit")
        self.assertTrue(view["ready"])

    def test_hypothetical_or_other_persons_terminal_does_not_block_a_sale(self):
        for text in ("А если терминала нет?", "У соседа нет оптического терминала.",
                     "Не знаю, есть ли у меня оптический терминал.", "У меня нет терминала оплаты."):
            before = self.session["revision"]
            view = self.say(text)
            self.assertEqual(self.session["revision"], before)
            self.assertTrue(view["ready"])
