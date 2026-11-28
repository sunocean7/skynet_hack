import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from server import Desk, Problem


class CheckoutRequests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.desk = Desk(Path(tmp.name) / "checkout.sqlite")
        self.sid = self.desk.session_key(None)
        mode = patch.dict(os.environ, SKYNET_LANGUAGE="rules")
        mode.start()
        self.addCleanup(mode.stop)
        self.send("action", changes={"home":"H1", "offer":"H1000", "router":"C54", "usage":"downloads",
                                     "equipment":"add"})

    def send(self, operation, **values):
        revision = self.desk.read(self.sid)["revision"]
        return self.desk.mutate(self.sid, operation, {"revision":revision, **values})

    def test_withdrawn_device_disappears_from_first_payment_and_receipt(self):
        for command in ("Ваше оборудование мне не пригодится. Удалите его из заявки.",
                        "Передумала насчёт нового роутера. Железо останется моё."):
            with self.subTest(command=command):
                self.send("action", changes={"equipment":"add"})
                reply = self.send("message", text=command)["messages"][-1]["text"]
                self.assertIn("1 800", " ".join(reply.split()))
                order = self.send("confirm")["order"]["quote"]
                self.assertEqual((order["agreed_router_id"], order["upfront_rub"]), ("C54", 1800))

    def test_negated_commands_and_price_previews_preserve_the_purchase(self):
        for text in ("Новый роутер нужен, не надо удалять устройство из заказа.",
                     "Я только узнаю, какой будет платёж, если я откажусь от вашего оборудования?"):
            with self.subTest(text=text):
                state = self.send("message", text=text)
                self.assertEqual(state["view"]["quote"]["upfront_rub"], 5300)
                if "только" in text:
                    answer = " ".join(state["messages"][-1]["text"].split())
                    self.assertIn("1 800", answer)
                    self.assertIn("5 300", answer)

    def test_first_payment_and_handoff_do_not_submit_an_order(self):
        self.send("action", changes={"equipment":"keep"})
        state = self.send("message", text="Хочу знать сумму к оплате в день подключения. Заявку пока не подавайте.")
        self.assertIn("1 800", " ".join(state["messages"][-1]["text"].split()))
        state = self.send("message", text="Соедините меня, пожалуйста, со специалистом. Интересуют персональные условия.")
        msg = state["messages"][-1]
        self.assertEqual(msg.get("handoff_reason"), "account")
        self.assertEqual(self.desk.tickets(self.sid)["tickets"], [])
        state = self.send("handoff", reason=msg["handoff_reason"])
        self.assertEqual(self.desk.tickets(self.sid)["tickets"][0]["id"], state["handoff"]["id"])

    def test_undecided_router_source_needs_a_new_choice(self):
        self.send("action", changes={"equipment":"keep", "router":"C64"})
        preview = self.send("message", text="Только спрашиваю: можно купить у вас роутер или оставить свой?")
        self.assertTrue(preview["view"]["ready"])
        state = self.send("message", text="Мой C64 уберите. На замену или возьмём роутер у знакомого, или купим ваш. Пока выбираем.")
        self.assertEqual(state["pending_clarification"], "router")
        with self.assertRaises(Problem):
            self.send("confirm")
        self.assertFalse(self.desk.orders(self.sid)["orders"])
        self.send("message", text="Разобрались. Свой Archer C54 оставим, покупать не будем.")
        self.assertEqual(self.send("confirm")["order"]["quote"]["agreed_router_id"], "C54")

    def test_installation_limit_is_separate_from_monthly_budget_and_recomputed(self):
        self.send("action", changes={"home":"H4", "offer":"T400", "equipment":"keep"})
        preview = self.send("message", text="Допустим, на монтаж максимум 300 рублей. Это возможно?")
        self.assertTrue(preview["view"]["ready"])
        capped = self.send("message", text="Монтаж для меня допустим только до 300 рублей.")
        self.assertFalse(capped["view"]["ready"])
        st = self.send("message", text="Монтаж для меня допустим только до 300 рублей; в месяц готов платить до 1800 рублей.")
        self.assertEqual(st["view"]["monthly_budget_rub"], 1800)
        self.assertIn("300", st["view"]["review_question"])
        self.assertFalse(st["view"]["ready"])
        with self.assertRaises(Problem):
            self.send("confirm")
        self.send("message", text="Согласен оплатить монтаж за 200 рублей.")
        self.assertFalse(self.desk.read(self.sid)["view"]["ready"])
        self.assertTrue(self.send("action", changes={"offer":"T100"})["view"]["ready"])
        self.assertFalse(self.send("action", changes={"offer":"T400"})["view"]["ready"])
        self.send("message", text="Согласен оплатить монтаж за 1500 рублей.")
        self.assertEqual(self.send("confirm")["order"]["quote"]["connection_rub"], 1500)

    def test_tv_condition_before_a_quote_needs_a_decision(self):
        self.send("reset")
        self.send("message", text="Я согласен только вместе с платным пакетом детских каналов.")
        self.send("action", changes={"home":"H4", "offer":"T100", "router":"C64", "usage":"work"})
        with self.assertRaises(Problem):
            self.send("confirm")
        self.assertFalse(self.desk.orders(self.sid)["orders"])
        self.send("message", text="Телевидение не требуется, беру только интернет.")
        self.assertEqual(self.send("confirm")["order"]["quote"]["offer_id"], "T100")
