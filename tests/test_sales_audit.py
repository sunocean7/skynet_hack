from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from casework import form_packet
from server import Desk, Problem


class SalesAudit(unittest.TestCase):
    def setUp(self):
        env = patch.dict(os.environ, {"SKYNET_LANGUAGE":"rules"})
        env.start()
        self.addCleanup(env.stop)
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "synthetic.sqlite"
        self.desk = Desk(self.path)
        self.sid = self.desk.session_key(None)
        self.current = self.desk.read(self.sid)

    def apply(self, operation, **args):
        self.current = self.desk.mutate(self.sid, operation, {"revision":self.current["revision"], **args})
        return self.current

    def home(self, code):
        self.apply("action", changes={"home":code,"usage":"downloads","router":"C64"})

    def say(self, text):
        return self.apply("message", text=text)

    def test_no_monthly_plan_can_be_lodged_above_the_explicit_cap(self):
        self.home("H4")
        original = self.current["revision"]
        now = self.say("Хочу до 700 рублей в месяц")
        self.assertFalse(now["view"]["ready"])
        self.assertIsNone(now["view"]["quote"])
        self.assertIn("850 ₽",now["messages"][-1]["text"])
        self.assertIn("Т-100",now["messages"][-1]["text"])
        self.assertTrue(now["messages"][-1]["sources"])
        for revision, expected in ((original,409),(now["revision"],422)):
            with self.assertRaises(Problem) as blocked:
                self.desk.mutate(self.sid, "confirm", {"revision":revision})
            self.assertEqual(blocked.exception.status, expected)
        self.assertEqual(self.desk.orders(self.sid)["orders"], [])
        self.apply("handoff", reason="tariff")
        ticket = self.desk.tickets(self.sid)["tickets"][0]
        self.assertEqual(ticket["quote"]["monthly_budget_rub"],700)
        self.assertIn("850 ₽", ticket["quote"]["budget_note"])

    def test_period_and_one_time_charges_are_distinct_and_survive_a_restart(self):
        self.home("H5")
        before = self.current["revision"]
        asked = self.say("А если бюджет до 700 рублей в месяц?")
        self.assertEqual(asked["revision"],before)
        self.assertEqual(asked["view"]["offer"],"T1000")
        self.assertNotIn("monthly_budget_rub",asked["state"])
        actual = self.say("Мой бюджет 700 ₽ за 30 дней")
        quote = actual["view"]["quote"]
        self.assertEqual((quote["offer_id"],quote["recurring_rub"],quote["upfront_rub"]), ("H400",575,2300))
        self.assertIn("Дальнейшую цену",actual["messages"][-1]["text"])
        self.desk = Desk(self.path)
        self.assertEqual(self.desk.read(self.sid)["view"]["quote"],quote)
        self.say("Я уже действующий абонент")
        self.assertFalse(self.current["view"]["ready"])
        self.assertNotIn("H400", self.current["view"]["available_offer_ids"])
        self.assertIn("850 ₽", self.current["messages"][-1]["text"])
        self.say("Снимите лимит")
        self.assertEqual(self.current["view"]["offer"],"T1000")

    def test_date_what_if_and_actual_connection_deadline(self):
        self.home("H5")
        self.apply("action",changes={"offer":"H400"})
        before = self.current["revision"]
        self.say("Если подключение будет в декабре, действует акция?")
        self.assertEqual(self.current["revision"],before)
        self.assertIn("не действует", self.current["messages"][-1]["text"])
        self.say("Подключение нужно 5 декабря 2026 года")
        self.assertNotIn("H400",self.current["view"]["available_offer_ids"])
        self.assertEqual(self.current["view"]["quote"]["requested_connection_window"],"2026-12-05")
        self.say("Перенесём на 29 ноября 2026")
        self.assertIn("H400",self.current["view"]["available_offer_ids"])

    def test_no_router_requires_equipment_choice_and_then_only_one_receipt(self):
        self.home("H1")
        self.say("У меня нет роутера")
        self.assertFalse(form_packet(self.current)["ready"])
        with self.assertRaises(Problem) as pending:
            self.apply("confirm")
        self.assertEqual(pending.exception.status,422)
        self.apply("action",changes={"equipment":"add"})
        quote = self.current["view"]["quote"]
        v = self.current["revision"]
        with ThreadPoolExecutor(max_workers=6) as pool:
            replies = list(pool.map(lambda _: self.desk.mutate(self.sid,"confirm",{"revision":v}), range(6)))
        ids = {r["order"]["id"] for r in replies}
        self.assertEqual(len(ids),1)
        tickets = self.desk.tickets(self.sid)["tickets"]
        self.assertEqual(len(tickets),1)
        self.assertEqual(tickets[0]["quote"],quote)
        stranger = self.desk.session_key(None)
        self.assertEqual(self.desk.tickets(stranger)["tickets"],[])

    def test_forgotten_phone_and_typed_contact_never_enter_operator_snapshot(self):
        self.home("H4")
        synthetic = "+7 (000) 111-22-33"
        self.say("Я забыл номер телефона. Мне смогут перезвонить?")
        self.assertIn("Реального обратного звонка не будет",self.current["messages"][-1]["text"])
        self.say(f"Демо-номер для проверки {synthetic}")
        self.apply("confirm")
        self.apply("handoff", reason="tariff")
        tickets = self.desk.tickets(self.sid)["tickets"]
        self.assertNotIn(synthetic, json.dumps(tickets,ensure_ascii=False))
        self.assertTrue(all(t["quote"]["contact_ref"] == "DEMO-CONTACT-01" for t in tickets))
        with closing(self.desk.connect()) as db:
            self.assertNotIn(synthetic, "\n".join(db.iterdump()))
        restarted = Desk(self.path).read(self.sid)
        self.assertNotIn(synthetic,json.dumps(restarted,ensure_ascii=False))

    def test_yearly_pass_solves_monthly_budget_only_after_explicit_consent(self):
        self.home("H4")
        self.say("Хочу до 700 рублей в месяц")
        original = self.current["revision"]
        annual = [entry for entry in self.current["view"]["billing_options"] if entry["within_budget"]]
        self.assertEqual([(p["offer_id"],p["payment_days"],p["prepayment_rub"]) for p in annual], [("T100",365,8400)])
        self.say("А если на год?")
        self.assertEqual(self.current["revision"],original)
        self.assertIn("Т-100",self.current["messages"][-1]["text"])
        self.assertFalse(self.current["view"]["ready"])
        self.say("Беру абонемент на год")
        q = self.current["view"]["quote"]
        self.assertEqual((q["offer_id"],q["recurring_rub"],q["prepayment_rub"],q["upfront_rub"]),("T100",700,8400,8400))
        self.assertEqual(form_packet(self.current)["form"]["payment_days"],365)
        selected = self.current["revision"]
        with self.assertRaises(Problem) as stale:
            self.desk.mutate(self.sid,"confirm",{"revision":original})
        self.assertEqual(stale.exception.status,409)
        same = self.apply("confirm")["order"]
        self.assertEqual(same["revision"],selected)
        self.assertEqual(self.desk.tickets(self.sid)["tickets"][0]["quote"],q)
        self.say("Отмените абонемент")
        self.assertFalse(self.current["view"]["ready"])
        with self.assertRaises(Problem) as incompatible:
            self.apply("action",changes={"offer":"T400","billing_days":365})
        self.assertEqual(incompatible.exception.status,422)
        self.assertEqual(self.desk.orders(self.sid)["orders"][0]["quote"]["payment_days"],365)

    def test_new_installation_fees_and_equipment_enter_the_90_day_receipt_once(self):
        self.home("H4")
        self.apply("action",changes={"offer":"T800","billing_days":90,"router":"C54","equipment":"add"})
        q = self.current["view"]["quote"]
        self.assertEqual((q["prepayment_rub"],q["connection_rub"],q["equipment_rub"],q["upfront_rub"]), (3300,1500,3500,8300))
        self.assertEqual(q["recurring_rub"],1100)
        self.apply("action",changes={"billing_days":180})
        q = self.current["view"]["quote"]
        self.assertEqual((q["prepayment_rub"],q["connection_rub"],q["equipment_rub"],q["upfront_rub"]), (6300,0,3500,9800))
        self.apply("action",changes={"home":"H5","offer":"T1000","billing_days":90,"equipment":"add"})
        q = self.current["view"]["quote"]
        self.assertEqual((q["prepayment_rub"],q["connection_rub"],q["equipment_rub"],q["upfront_rub"]), (3300,0,3500,6800))
        self.apply("action",changes={"offer":"T500"})
        self.assertEqual(self.current["view"]["quote"]["payment_days"],30)
        self.apply("action",changes={"offer":"T500","billing_days":365})
        self.apply("action",changes={"home":"H2"})
        self.assertEqual(self.current["view"]["quote"]["payment_days"],30)
        self.assertNotIn("billing_days",self.current["state"])
        self.assertIn("365 дней → 30 дней", " ".join(self.current["change_summary"]))
        self.assertIn("Прежний абонемент на 365 дней снят",self.current["messages"][-1]["text"])

    def test_promotional_period_cannot_be_silently_replaced_with_a_pass(self):
        self.home("H5")
        self.apply("action",changes={"offer":"H400"})
        before = self.current["revision"]
        self.say("Беру абонемент на год")
        self.assertEqual(self.current["revision"], before)
        self.assertIn("обычный Т-тариф",self.current["messages"][-1]["text"])
        self.assertEqual((self.current["view"]["quote"]["payment_days"],self.current["view"]["quote"]["prepayment_rub"]), (120,2300))
        with self.assertRaises(Problem) as typed:
            self.apply("action",changes={"billing_days":True})
        self.assertEqual(typed.exception.status,400)
        with self.assertRaises(Problem) as promotional:
            self.apply("action",changes={"billing_days":30})
        self.assertEqual(promotional.exception.status,422)
