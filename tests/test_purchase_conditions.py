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

    def test_date_for_keys_cannot_overwrite_installation_or_restore_promo(self):
        text = "Запишите для подключения 8 декабря 2026 года; 28-го ноября я лишь забираю ключи."
        self.assertEqual(installation.requested(text, "2026-11-28"), "2026-12-08")
        with patch("language.interpret", return_value={"changes": {}, "intent":"hold", "topic":"general", "engine":"local"}):
            view = self.perform("message", text=text)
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

    def test_hardware_removal_changes_the_actual_payment_in_either_word_order(self):
        for command in ("Из расчёта уберите только покупку оборудования.",
                        "Покупку устройства отменяем. Интернет оставляем.",
                        "Вычеркните новый роутер из заказа, останусь со своим."):
            with self.subTest(command=command):
                self.perform("action", changes={"router":"C54","equipment":"add"})
                self.assertEqual(self.session["view"]["quote"]["equipment_rub"], 3500)
                self.perform("message", text=command)
                self.assertEqual(self.session["view"]["quote"]["equipment_rub"], 0)
        self.perform("confirm")
        self.assertEqual(self.session["order"]["quote"]["upfront_rub"], 1800)

    def test_hardware_price_question_and_order_instructions_can_coexist(self):
        self.perform("message", text="Сколько стоит новый роутер? В заказ ничего добавлять не надо.")
        self.assertEqual(self.session["view"]["quote"]["equipment_rub"], 0)
        answer = self.session["messages"][-1]["text"]
        self.assertIn("3500", "".join(answer.split()))
        self.assertIn("Cudy", answer)

    def test_paying_the_provider_changes_eligibility_only_for_own_service(self):
        for example in ("Я пока не плачу за интернет SkyNet.", "Я плачу за маму, у неё интернет SkyNet."):
            self.assertEqual(self.perform("message", text=example)["offer"], "H1000")
        view = self.perform("message", text="Я оплачиваю домашний интернет SkyNet в этой квартире уже третий год.")
        self.assertNotIn("H1000", view["available_offer_ids"])

    def test_unfinished_edit_survives_generic_confirmation_and_other_field_changes(self):
        view = self.perform("message", text="Поменяйте тариф на другой.")
        self.assertFalse(view["ready"])
        self.assertIn("тариф", view["review_question"])
        self.perform("action", changes={"router":"C54"})
        self.perform("message", text="Да, оформляем.")
        with self.assertRaises(Problem):
            self.perform("confirm")
        self.assertTrue(self.perform("action", changes={"offer":"H100"})["ready"])
        self.perform("confirm")
        self.assertEqual(self.session["order"]["quote"]["offer_id"], "H100")

    def test_stated_date_in_a_mixed_question_and_existing_connection(self):
        view = self.perform("message", text="Мне подходит 04.12.2026, раньше в квартиру не попасть. Можно подключить в этот день?")
        self.assertEqual(view["requested_connection_window"], "2026-12-04")
        self.assertNotIn("H1000", view["available_offer_ids"])
        self.perform("reset")
        self.perform("action", changes=dict(home="H1", router="C64", usage="downloads"))
        view = self.perform("message", text="Я уже подключён к домашнему интернету SkyNet на этом адресе. Если меняю тариф, эта акция мне подойдёт?")
        self.assertNotIn("H1000", view["available_offer_ids"])

    def test_paid_service_condition_cannot_disappear_from_an_internet_order(self):
        self.perform("action", changes={"home":"H4", "offer":"T400"})
        view = self.perform("message", text="Поменяйте тариф на Т-100 и подключите платное ТВ, но только с нужным каналом.")
        self.assertFalse(view["ready"])
        self.assertIn("опция", view["review_question"])
        with self.assertRaises(Problem):
            self.perform("confirm")
        self.assertTrue(self.perform("message", text="Оформляйте без дополнительных услуг.")["ready"])
        self.perform("confirm")
        self.assertEqual(self.session["order"]["quote"]["offer_id"], "T100")
