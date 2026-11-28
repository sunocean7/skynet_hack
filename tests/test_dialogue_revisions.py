import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import casework
import language
from server import Desk


class CustomerRevisions(unittest.TestCase):
    def setUp(self):
        env = patch.dict(os.environ, SKYNET_LANGUAGE="rules")
        env.start()
        self.addCleanup(env.stop)
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.desk = Desk(Path(tmp.name) / "demo.sqlite")
        self.sid = self.desk.session_key(None)

    def act(self, op, **body):
        rev = self.desk.read(self.sid)["revision"]
        return self.desk.mutate(self.sid, op, {"revision": rev, **body})

    def test_new_address_before_old_address_survives_checkout(self):
        self.act("action", changes={"home":"H1","usage":"downloads","router":"C64"})
        self.act("message", text="Новая квартира — Учебная, 10к2. Старый адрес — Учебная, 10к1.")
        self.act("confirm")
        quote = self.desk.orders(self.sid)["orders"][0]["quote"]
        self.assertEqual((quote["home_label"],quote["upfront_rub"]),("Учебная, 10, корпус 2",1100))

    def test_unverified_choice_blocks_checkout_until_one_address_is_selected(self):
        self.act("action", changes={"home":"H1","usage":"work","router":"C64"})
        info = self.act("message", text="Учебная, 20 или Тестовая, 20, корпус 2. Ещё не решили.")
        self.assertEqual(info["pending_clarification"],"home")
        self.assertFalse(info["view"]["ready"])
        self.assertEqual(casework.address_in_message("Новый адрес — Тестовая, 76. Прежний — Учебная, 99.")["ref"],"TEST-076")

    def test_short_correction_applies_to_the_street_already_named(self):
        self.act("action", changes={"home":"H1","usage":"work","router":"C64"})
        info = self.act("message", text="Учебная 10, корпус 1, вернее корпус 2.")
        self.assertEqual(info["view"]["home"],"H2")

    def test_discarded_or_borrowed_equipment_cannot_enter_customer_order(self):
        self.act("action", changes={"home":"H1","usage":"downloads","router":"C54"})
        self.act("message", text="Старый C54 сломался. Теперь пользуемся Archer C64.")
        self.act("message", text="У соседки в квартире Archer C50. У нас всё остаётся как есть.")
        self.act("confirm")
        quote = self.desk.orders(self.sid)["orders"][0]["quote"]
        self.assertEqual((quote["agreed_router_id"],quote["limit_mbps"]),("C64",1000))

    def test_spoken_codes_only_when_spoken_as_model_codes(self):
        self.assertEqual(language.interpret_facts("Арчер си пятьдесят четыре", {})["changes"]["router"],"C54")
        self.assertNotIn("router",language.interpret_facts("Мне шестьдесят четыре года", {})["changes"])
        self.assertEqual(language.interpret_facts("Арчер си пятьдесят семь", {})["changes"]["router"],"UNKNOWN")
        self.assertEqual(language.interpret_facts("С Archer C54 я перешёл на C64.", {})["changes"]["router"],"C64")

    def test_paid_equipment_withdrawal_removes_line_in_receipt(self):
        self.act("action", changes={"home":"H1","usage":"downloads","router":"C54","equipment":"add"})
        result = self.act("message", text="Откажусь от покупки вашего роутера.")
        self.assertEqual(result["view"]["quote"]["equipment_rub"],0)
        self.act("message", text="Ничего не отправляйте. Сколько спишется?")
        self.assertEqual(self.desk.orders(self.sid)["orders"],[])
        self.act("confirm")
        self.assertEqual(self.desk.orders(self.sid)["orders"][0]["quote"]["upfront_rub"],1800)

    def test_customer_status_depends_on_asserted_current_service(self):
        self.act("action", changes={"home":"H1","usage":"downloads","router":"C64"})
        preview = self.act("message",text="Я пока не пользуюсь вашим домашним интернетом.")
        self.assertEqual(preview["view"]["offer"],"H1000")
        result = self.act("message",text="Поправка, мы пользуемся вашим домашним интернетом с весны.")
        self.assertNotEqual(result["view"]["offer"],"H1000")
