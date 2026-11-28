import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from server import Desk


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
