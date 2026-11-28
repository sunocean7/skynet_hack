"""A customer talks to the real local HTTP service and checks the operator's receipt."""

import http.cookiejar
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import HTTPCookieProcessor, ProxyHandler, Request, build_opener

from server import make_server


class CustomerJourneys(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        mode = patch.dict(os.environ, SKYNET_LANGUAGE="rules")
        mode.start()
        cls.addClassCleanup(mode.stop)
        tmp = TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        server = make_server(0, Path(tmp.name) / "journeys.sqlite3")
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()
        cls.addClassCleanup(server.server_close)
        cls.addClassCleanup(worker.join)
        cls.addClassCleanup(server.shutdown)
        cls.base_url = f"http://127.0.0.1:{server.server_port}/api/"

    def setUp(self):
        self.client = build_opener(ProxyHandler({}), HTTPCookieProcessor(http.cookiejar.CookieJar()))
        self.current = self.get("session")
        # A real selected offer with a voluntary upgrade; silent changes have visible consequences.
        self.update("action", changes={"home": "H1", "usage": "downloads", "router": "C54",
                                       "offer": "H1000", "equipment": "add"})

    def get(self, path):
        with self.client.open(self.base_url + path, timeout=4) as response:
            return json.load(response)

    def update(self, path, expected=200, **fields):
        data = json.dumps({"revision": self.current["revision"], **fields}).encode()
        request = Request(self.base_url + path, data=data, headers={"Content-Type": "application/json"})
        try:
            response = self.client.open(request, timeout=4)
        except HTTPError as error:
            response = error
        with response:
            body = json.load(response)
            self.assertEqual(response.status, expected, body.get("error"))
            if expected == 200:
                self.current = body
        return body

    def say(self, words):
        return self.update("message", text=words)

    def assert_read_only_answer(self, question, expected_text, link_part):
        original = self.current["view"]["quote"]
        result = self.say(question)
        answer = result["messages"][-1]
        self.assertIn(expected_text, answer["text"])
        self.assertTrue(any(link_part in s["url"] for s in answer.get("sources", [])))
        self.assertEqual(result["view"]["quote"], original)

    def test_tv_for_another_offer_does_not_move_current_order(self):
        self.assert_read_only_answer("А Иви и ТВ входят в Хочу СкайНет 100 навсегда?", "30 дней", "hochu-skynet-100/")

    def test_browsing_and_cheaper_competitor_do_not_submit_or_switch_the_order(self):
        previous = self.current["view"]["quote"]
        answer = self.say("Я пока просто смотрю.")["messages"][-1]
        self.assertIn("в своём темпе", answer["text"])
        self.assertNotIn("оператор", answer["text"].lower())
        self.assertEqual(self.current["view"]["quote"], previous)
        self.assert_read_only_answer("У конкурента дешевле, оператор мне не нужен.", "1 300 ₽", "hochu-skynet-100/")
        self.assertNotIn("handoff_reason", self.current["messages"][-1])
        self.assertEqual(self.get("tickets")["tickets"], [])

    def test_cheapest_answer_uses_the_home_supplied_in_this_message(self):
        result = self.say("Учебная 10 корпус 2. Хочется вариант подешевле.")
        self.assertEqual(result["view"]["home"], "H2")
        text = result["messages"][-1]["text"]
        self.assertIn("Т-100", text)
        self.assertIn("1 100 ₽", text)
        self.assertIn("250 ₽", text)

    def test_promo_question_gives_only_an_eligible_regular_alternative(self):
        self.update("action", changes={"home":"H5","offer":"H400"})
        self.assert_read_only_answer("Какая цена после акции?", "Т-250", "hochu-skynet-400/")
        self.assertIn("850 ₽", self.current["messages"][-1]["text"])

    def test_gaming_question_does_not_sell_speed_as_a_ping_guarantee(self):
        self.assert_read_only_answer("А у меня в игре не будет лагать?", "пинг", "wired-vs-wifi")

    def test_future_price_for_named_offer_does_not_select_it(self):
        self.assert_read_only_answer("Хочу СкайНэт 100: какая цена после акции?", "120 дней", "hochu-skynet-100/")

    def test_another_routers_spec_is_not_a_correction(self):
        self.assert_read_only_answer("А какие порты у C64?", "1 000 Мбит/с", "archer-c64")

    def test_replacement_price_is_not_a_new_owned_router(self):
        self.assert_read_only_answer("Сколько стоит заменить мой роутер на Cudy WR3000?",
                                     "3 500", "oborudovanie/Cudy-WR3000/")

    def test_other_router_price_is_not_a_purchase_or_a_cudy_quote(self):
        self.assert_read_only_answer("Сколько стоит роутер Archer C64?", "уточнить", "oborudovanie/Cudy-WR3000/")

    def test_buying_a_router_elsewhere_returns_specs_without_changing_the_order(self):
        for question in ("Какие минимальные характеристики роутера нужны для тарифа 800 Мбит/с?",
                         "А если я хочу купить роутер сам, на что смотреть?"):
            with self.subTest(question=question):
                self.assert_read_only_answer(question, "гигабитные порты", "support/faq/2435")
                answer = self.current["messages"][-1]["text"]
                for fact in ("WAN", "LAN", "до 100 Мбит/с", "Wi-Fi"):
                    self.assertIn(fact, answer)
                self.assertNotIn("₽", answer)

    def test_asking_to_buy_a_different_model_does_not_order_cudy(self):
        self.update("action", changes={"equipment": "keep"})
        result = self.say("Добавьте роутер Archer C64")
        quote = result["view"]["quote"]
        self.assertEqual((quote["router_id"], quote["equipment"], quote["equipment_rub"]),
                         ("C54", "keep", 0))
        self.assertEqual(self.get("orders")["orders"], [])

    def test_hypothetical_router_and_comparison_preserve_real_equipment(self):
        self.assert_read_only_answer("Если у меня C64, какой будет потолок по кабелю?", "1 000 Мбит/с", "archer-c64")
        self.assert_read_only_answer("Чем отличаются C54 и C64?", "100 Мбит/с", "archer-c54")

    def test_correction_removes_unneeded_purchase_then_single_order(self):
        corrected = self.say("Ой, на наклейке C64. Свой оставлю. Сколько теперь?")
        self.assertEqual(corrected["view"]["quote"]["upfront_rub"], 1800)
        self.assertEqual(corrected["view"]["quote"]["equipment_rub"], 0)
        reason = " ".join(corrected["change_summary"][0].split())
        self.assertIn("Покупка за 3 500 ₽ больше не нужна", reason)
        self.assertIn("5 300 ₽ → 1 800 ₽", reason)
        self.assertEqual(self.get("orders")["orders"], [])
        self.say("Да, подтверждаю.")
        self.assertEqual(self.get("orders")["orders"], [])
        first = self.update("confirm")["order"]
        repeated = self.update("confirm")["order"]
        self.assertEqual(first["id"], repeated["id"])
        self.assertEqual(first["quote"]["agreed_router_id"], "C64")
        self.assertEqual(self.get("orders")["orders"], [first])

    def test_address_correction_retains_household_and_pause(self):
        self.say("Нас четверо. Одновременно два видеозвонка, по ночам скачиваем игры.")
        moved = self.say("Корпус не первый, а второй. Роутер свой оставлю. Пока не оформляйте.")
        quote = moved["view"]["quote"]
        self.assertEqual((quote["home_id"], quote["offer_id"], quote["router_id"]), ("H2", "T100", "C54"))
        self.assertEqual(quote["upfront_rub"], 1100)
        self.assertIn("4", quote["household"])
        self.assertIn("2", quote["household"])
        self.assertIn("загруз", quote["household"])
        self.assertEqual(self.get("orders")["orders"], [])
        sent = self.update("confirm")
        self.assertEqual(sent["order"]["quote"], quote)

    def test_unknown_demo_house_reaches_technical_queue_only(self):
        maybe = self.say("Новый адрес — Учебная, 99.")
        self.assertEqual(maybe["view"]["offers"], [])
        q = self.update("confirm")["order"]
        self.assertEqual((q["kind"], q["quote"]["home_label"]), ("coverage", "Учебная, 99"))
        self.assertEqual(q["quote"]["address_ref"], "DEMO-099")
        self.assertIsNone(q["quote"]["offer_id"])
        self.assertIsNone(q["quote"]["equipment_rub"])

    def test_unlisted_address_is_not_replaced_with_demo_address(self):
        result = self.say("Адрес поменялся: улица Вымышленная, 987.")
        self.assertFalse(result["view"]["ready"])
        self.assertNotIn("99", result["view"]["home_label"])
        self.update("confirm", expected=422)
        self.assertEqual(self.get("orders")["orders"], [])

    def test_commercial_building_cannot_submit_home_offer(self):
        result = self.say("Новый адрес — Учебная, 14.")
        self.assertEqual(result["view"]["coverage"], "business")
        self.assertFalse(result["view"]["ready"])
        self.update("confirm", expected=422)

    def test_existing_customer_ineligible_even_when_called_client(self):
        result = self.say("Я уже клиент SkyNet. Могу взять акцию?")
        self.assertFalse(result["view"]["ready"])
        self.update("confirm", expected=422)

    def test_new_customer_does_not_reset_previously_connected_apartment(self):
        self.say("Квартира уже была подключена.")
        result = self.say("Я новый абонент. Хочу акцию.")
        self.assertFalse(result["view"]["ready"])
        self.update("confirm", expected=422)

    def test_no_bonus_is_stacked_at_confirm(self):
        self.assert_read_only_answer("Если получу бонус за переход, сколько скидка?", "500 бонусных", "bonus-za-perehod")
        q = self.update("confirm")["order"]["quote"]
        self.assertEqual((q["upfront_rub"], q["promo_days"], q["promo_end"]), (5300, 100, "2026-11-30"))

    def test_refusal_does_not_send_anything(self):
        self.say("Нет, не отправляйте заявку.")
        self.assertEqual(self.get("orders")["orders"], [])
        self.assertIsNone(self.get("session")["order"])

    def test_activity_statement_including_embedded_clause_updates_usage(self):
        examples = [
            ("После занятий мы одновременно включаем фильм, радио и мультики на разных экранах.", "FAMILY", "family"),
            ("Теперь я открываю почту и читаю, как поменялось расписание автобусов.", "BASIC", "basic"),
        ]
        with patch.dict(os.environ, SKYNET_LANGUAGE="local"):
            for text, label, expected in examples:
                with self.subTest(text=text), patch("language._call_model", return_value=json.dumps({"label": label})):
                    self.assertEqual(self.say(text)["state"]["usage"], expected)

    def test_combined_activity_and_question_classifies_only_the_stated_need(self):
        statement = "По вечерам я просматриваю письма."
        with patch.dict(os.environ, SKYNET_LANGUAGE="local"), \
                patch("language._call_model", return_value='{"label":"BASIC"}') as classify:
            result = self.say(statement + " А если купить другой роутер, какой будет платёж?")
        classify.assert_called_once_with("local", statement)
        self.assertEqual(result["state"]["usage"], "basic")
        self.assertEqual(result["state"]["equipment"], "add")
        self.assertEqual(result["state"]["router"], "C54")
        self.assertEqual(self.get("orders")["orders"], [])

    def test_model_sees_positive_personal_need_after_an_unrelated_activity(self):
        statements = (
            ("Я больше не смотрю фильмы.", "Мне как раз нужен канал для прямых эфиров с группой."),
            ("Коллега играет по сети,", "я пользуюсь связью для дистанционных консультаций."),
        )
        with patch.dict(os.environ, SKYNET_LANGUAGE="local"):
            for background, own_need in statements:
                self.update("action", changes={"usage": "basic"})
                with self.subTest(text=background), patch("language._call_model", return_value='{"label":"WORK"}') as classify:
                    self.assertEqual(self.say(background + " " + own_need)["state"]["usage"], "work")
                    classify.assert_called_once_with("local", own_need)

    def test_question_report_and_negation_do_not_apply_a_guessed_activity(self):
        messages = (
            "Подскажите, хватит ли скорости для работы из дома",
            "Объясните, какой интернет понадобится для видеозвонков",
            "Потянет ли интернет видеозвонки",
            "Гипотетически я работаю из дома",
            "У соседа ежедневные созвоны по работе",
            "Брат сказал, что каждый вечер работает дома",
            "«Я смотрю кино. Я постоянно на созвонах».",
            "Я не могу сказать, что не провожу созвоны",
        )
        before = self.current["state"]
        with patch.dict(os.environ, SKYNET_LANGUAGE="local"), \
                patch("language.local_completion", return_value='{"label":"WORK"}'):
            for text in messages:
                with self.subTest(text=text):
                    self.assertEqual(self.say(text)["state"], before)
            self.assertEqual(self.get("orders")["orders"], [])
