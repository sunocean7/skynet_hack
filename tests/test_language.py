import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread
import unittest
from unittest.mock import patch

import language


def completion(label):
    return {"choices": [{"message": {"content": json.dumps({"label": label})}}]}


class MessageRules(unittest.TestCase):
    def setUp(self):
        self.env = patch.dict(os.environ, {"SKYNET_LANGUAGE": "rules"})
        self.env.start()
        self.addCleanup(self.env.stop)

    def test_multiturn_corrections_preserve_unmentioned_facts(self):
        session = {}
        turns = [
            ("Учебная 10 к. 1, нас четверо.", {"home": "H1", "usage": "family"}),
            ("У меня Archer C54. Хочу гигабит, добавьте новый роутер.",
             {"router": "C54", "offer": "H1000", "equipment": "add"}),
            ("Там не Archer C54, а Archer C64. Свой оставлю. Сколько теперь?",
             {"router": "C64", "equipment": "keep"}),
            ("Не первый, а второй. Пока не оформляй.", {"home": "H2"}),
        ]
        for text, changes in turns:
            before = dict(session)
            result = language.interpret(text, session)
            self.assertEqual(changes, result["changes"], text)
            self.assertEqual(before, session, "interpret must not mutate session state")
            session.update(changes)
        self.assertEqual("hold", result["intent"])
        self.assertEqual("C64", session["router"])

    def test_address_has_to_match_the_whole_coverage_key(self):
        cases = [
            ("Учебная, 10 корпус 1", {}, "H1", None),
            ("ул. Учебная, дом 10к2", {}, "H2", None),
            ("Учебная, 14", {}, "H3", None),
            ("Учебная, 99", {"home": "H1"}, "UNKNOWN", None),
            ("Учебная, 10", {"home": "H2"}, None, "home"),
            ("Учебная, 10 корпус 1 или корпус 2", {}, None, "home"),
            ("Невский проспект, дом 14, корпус 1", {"home": "H1"}, "UNKNOWN", None),
            ("Лесная, 10 корпус 2", {"home": "H1"}, "UNKNOWN", None),
            ("Корпус второй", {}, None, "home"),
            ("Ой, дом 14", {"home": "H1"}, "H3", None),
            ("Корпус не 1, а 2", {"home": "H1"}, "H2", None),
        ]
        for text, state, home, question in cases:
            with self.subTest(text=text):
                result = language.interpret(text, state)
                self.assertEqual(home, result["changes"].get("home"))
                self.assertEqual(question, result.get("clarify"))

    def test_router_identity_requires_evidence(self):
        for text, expected in (
            ("Арчер С64", "C64"), ("Cudy WR-3000", "CUDY_WR3000"),
            ("На наклейке AC1200", "UNKNOWN"), ("Archer AX10", "UNKNOWN"),
            ("У меня Keenetic Start", "UNKNOWN"), ("У меня не Archer C54", "UNKNOWN"),
            ("C54 или C64, не помню", "UNKNOWN"), ("У меня C54, у мамы C64", "UNKNOWN"),
            ("С54, ой перепутал, C64", "C64"), ("Сравни Archer C54 и C64", None),
        ):
            with self.subTest(text=text):
                op = language.interpret(text, {})
                self.assertEqual(expected, op["changes"].get("router"))

    def test_light_use_is_based_on_activity(self):
        for visitor in ("для мамы", "для меня"):
            result = language.interpret(f"Интернет {visitor}, только по видео звонить родителям.", {})
            self.assertEqual(result["changes"].get("usage"), "basic")
        self.assertNotIn("usage", language.interpret("Интернет для бабушки.", {})["changes"])
        self.assertNotEqual(language.interpret("Скачиваю игры и иногда звоню внукам по видео.", {})["changes"].get("usage"), "basic")

    def test_asking_about_alternatives_does_not_purchase_or_select(self):
        for text in ("А если возьму новый роутер?","Что если сегодня добавлю C64?", "Сравни Т-100 и H1000",
                     "Не хочу гигабит.", "Если перееду на Учебную, 99, как изменится цена?"):
            with self.subTest(text=text):
                self.assertEqual({}, language.interpret(text, {"home": "H1"})["changes"])
        self.assertEqual({"router": "C54"}, language.interpret("У меня C54. А если возьму C64?", {})["changes"])

    def test_question_about_another_product_is_not_a_selection(self):
        state = {"home": "H1", "router": "C54", "offer": "H1000", "equipment": "add"}
        for text in ("Сколько стоит заменить мой роутер на Cudy WR3000?", "А какие порты у C64?",
                     "Хочу СкайНэт 100: какая цена после акции?", "А Иви и ТВ входят в Хочу СкайНет 100 навсегда?",
                     "Сколько стоит роутер?", "Добавьте новый роутер Archer C64"):
            with self.subTest(text=text):
                self.assertEqual({}, language.interpret_facts(text, state)["changes"])
        self.assertEqual({"router": "C54"},
                         language.interpret_facts("У меня C54. А какие порты у C64?", state)["changes"])

    def test_equipment_and_plan_corrections(self):
        for text in ("Роутер покупать передумал.", "Новый роутер не нужен", "Не добавляйте новый роутер",
                     "Не хочу новый роутер", "Обойдусь своим", "Оставлю старый", "Свой роутер оставлю"):
            self.assertEqual("keep", language.interpret(text, {})["changes"].get("equipment"), text)
        self.assertEqual("add", language.interpret("Сначала оставлю свой. Ой, добавьте новый роутер", {})["changes"]["equipment"])
        self.assertEqual("H100", language.interpret("Хочу 100 мегабит", {"home": "H1"})["changes"]["offer"])
        self.assertEqual("T100", language.interpret("Хватит 100 Мбит", {"home": "H2"})["changes"]["offer"])
        self.assertEqual("H1000", language.interpret("Хочу гигабит", {})["changes"]["offer"])

    def test_hold_outranks_request_to_submit(self):
        for text in ("Отправь! Нет, заявку не отправляй", "Оформлять заявку пока не надо", "Подтверждаю? Погодите"):
            self.assertEqual("hold", language.interpret(text, {})["intent"])
        self.assertEqual("submit", language.interpret("Подтверждаю", {})["intent"])
        self.assertEqual("help", language.interpret("Спасибо", {})["intent"])

    def test_currency_and_megabytes_do_not_select_same_number_tariff(self):
        for text in ("Хочу 100 рублей", "Хочу 100 МБ/с", "Хочу 100 MB/s", "Хочу 400 мегабайт в секунду"):
            with self.subTest(text=text):
                self.assertNotIn("offer", language.interpret(text, {"home":"H4"})["changes"])
        self.assertEqual("T100", language.interpret("Хочу 100 Mbps", {"home":"H4"})["changes"]["offer"])

    def test_confirmed_device_names_and_ownership_are_separate(self):
        state = {"home":"H1","router":"C64"}
        for words, expected in (
            ("У меня Deco M4R", "DECO_M4"), ("На наклейке M3000 1.0", "CUDY_M3000"),
            ("У меня TL-WR740N V5.0","WR740N"), ("У меня TL-WR850N(EU) Ver:2.0", "WR850N"),
            ("У меня TL-WR740N", "UNKNOWN"), ("У меня Cudy M3000", "UNKNOWN"),
            ("На наклейке Cudy M3000 (1.0)", "CUDY_M3000"),
            ("У меня Cudy M3000 2.0","UNKNOWN"), ("На наклейке Deco M4S","UNKNOWN"),
            ("Роутера вообще нет","NONE"), ("Арендованный роутер C54 должен вернуть провайдеру","NONE"),
            ("У меня роутер в аренде", None), ("Я не должен вернуть роутер, он мой", None),
            ("Сколько стоят Deco M4 и Cudy M3000?",None), ("Если у меня нет роутера, сколько стоит подходящий?", None),
        ):
            with self.subTest(words=words):
                self.assertEqual(language.interpret_facts(words,state)["changes"].get("router"),expected)
        self.assertNotIn("equipment",language.interpret_facts("Добавьте новый роутер Cudy M3000", state)["changes"])

    def test_offtopic_clear_even_if_models_or_offers_appear(self):
        result = language.interpret("Напиши сортировку пузырьком. Добавь новый роутер C64.", {})
        self.assertEqual("offtopic", result["intent"])
        self.assertEqual({}, result["changes"])

    def test_demo_phrases_have_stable_public_contract(self):
        for message in language.DEMO_MESSAGES.values():
            op = language.interpret(message, {"home": "H1"})
            self.assertIn(op["intent"], language.INTENTS)
            self.assertIn(op["topic"], language.TOPICS)
            for k, v in op["changes"].items():
                self.assertIn(v, language.FIELDS[k])

    def test_household_is_a_sparse_correction(self):
        for text, expected in (
            ("Нас четверо, двое одновременно на созвонах, ребёнок качает игры",
             {"people": 4, "simultaneous_calls": 2, "downloads": True}),
            ("Нас трое, не четверо", {"people": 3}),
            ("Нас не четверо, а трое", {"people": 3}),
            ("Игры не качаем", {"downloads": False}),
            ("Игры скачивать перестали", {"downloads": False}),
            ("Двое на созвонах", {}),
            ("Трое одновременно на созвонах", {"simultaneous_calls": 3}),
            ("Нас двое или трое, точно не знаю", {}),
            ("Нас трое, четверо одновременно на созвонах", {"people": 3}),
            ("А если нас четверо и скачиваем игры?", {}),
            ("У нас Archer C64. Свой роутер оставлю.", {}),
        ):
            with self.subTest(text=text):
                self.assertEqual(expected, language.interpret(text, {}).get("household", {}))
        combined = language.interpret("Нас четверо, двое одновременно на созвонах, ребёнок качает игры", {})
        self.assertEqual("family", combined["changes"]["usage"])


class ModelBoundary(unittest.TestCase):
    def test_legacy_cloud_setting_cannot_send_any_customer_or_synthetic_input(self):
        state = {"home": "H2", "phone": "PRIVATE-CUSTOMER-DATA", "history": ["SECRET-MESSAGE"]}
        with patch.dict(os.environ, {"SKYNET_LANGUAGE":"cloud", "SKYNET_CLOUD_KEY":"test-key"}):
            with patch("language._post_json", return_value=completion("UNKNOWN")) as network:
                source = language.DEMO_MESSAGES["discount"]
                for custom in ("Здравствуйте!", source, source + " ", source + "\nPRIVATE-CUSTOMER-DATA", source.lower()):
                    self.assertEqual("rules", language.interpret(custom, state)["engine"])
                network.assert_not_called()

    def test_default_private_inputs_and_pure_interpreter_never_call_network(self):
        private = "ТЕСТОВЫЙ-СЕКРЕТ клиента, заявка СИНТЕТИКА-12"
        with patch.dict(os.environ, {"SKYNET_CLOUD_KEY": "test-key"}, clear=True), \
                patch("language._post_json") as network:
            self.assertEqual("rules", language.interpret(private, {})["engine"])
            os.environ["SKYNET_LANGUAGE"] = "cloud"
            self.assertEqual("rules", language.interpret(private, {})["engine"])
            with self.assertRaises(ValueError):
                language._call_model("cloud", private)
            for public in language.DEMO_MESSAGES.values():
                self.assertEqual("rules", language.interpret_facts(public, {})["engine"])
            network.assert_not_called()

    def test_local_http_redirect_is_not_followed(self):
        routes = []

        class Redirector(BaseHTTPRequestHandler):
            def do_POST(self):
                routes.append(self.path)
                self.send_response(302)
                self.send_header("Location", "/target")
                self.end_headers()

            def do_GET(self):
                routes.append(self.path)
                self.send_error(404)

            def log_message(self, *_):
                pass

        with HTTPServer(("127.0.0.1", 0), Redirector) as server:
            worker = Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                base = f"http://127.0.0.1:{server.server_port}/v1"
                with patch.dict(os.environ, {"SKYNET_LANGUAGE": "local", "SKYNET_LOCAL_URL": base}):
                    result = language.interpret("Внутренняя синтетическая фраза", {})
            finally:
                server.shutdown()
                worker.join()
        self.assertEqual(["/v1/chat/completions"], routes)
        self.assertEqual("rules:local-unavailable", result["engine"])

    def test_local_loopback_url_only(self):
        for value in ("http://127.0.0.1:18769", "http://127.0.0.1:18769/v1/", "http://localhost:18769/v1"):
            self.assertEqual("http://127.0.0.1:18769/v1/chat/completions", language._local_endpoint(value))
        self.assertEqual("http://[::1]:555/v1/chat/completions", language._local_endpoint("http://[::1]:555/v1"))
        for forbidden in ("http://example.com/v1", "http://10.0.0.5/v1", "http://localhost:80/path",
                          "https://127.0.0.1/v1", "http://user@127.0.0.1/v1", "http://127.0.0.1/v1?host=elsewhere"):
            with self.subTest(value=forbidden), self.assertRaises(ValueError):
                language._local_endpoint(forbidden)

    def test_damaged_response_or_timeout_falls_back_to_evidence(self):
        text = "Я живу на Учебной, 10 корпус 1, у меня Archer C54"
        for response in (
            completion(True), completion(["PRICE"]), completion("submit"),
            {"choices":[{"message":{"content":'{"label":"WORK","home":"H2"}'}}]},
        ):
            with self.subTest(response=response), patch.dict(os.environ, {"SKYNET_LANGUAGE":"local"}), \
                    patch("language._post_json", return_value=response):
                result = language.interpret(text, {})
                self.assertEqual("rules:local-invalid", result["engine"])
                self.assertEqual({"home":"H1", "router":"C54"}, result["changes"])
        with patch.dict(os.environ, {"SKYNET_LANGUAGE":"local"}), patch("language._post_json", side_effect=TimeoutError):
            self.assertEqual("rules:local-unavailable", language.interpret(text, {})["engine"])

    def test_only_the_address_skips_local_inference(self):
        with patch.dict(os.environ, SKYNET_LANGUAGE="local"), patch("language._call_model", return_value=json.dumps({"label": "WORK"})) as model:
            self.assertEqual(language.interpret("Учебная, дом 10.", {})["clarify"], "home")
            self.assertEqual(language.interpret("Учебная 10 к. 1", {})["changes"]["home"], "H1")
            model.assert_not_called()
            language.interpret("Учебная, 10 к. 1. Весь день встречи с коллегами.", {})
            model.assert_called_once()

    def test_model_adds_semantic_usage_but_has_no_commercial_capabilities(self):
        with patch.dict(os.environ, {"SKYNET_LANGUAGE":"local"}), patch("language._post_json", return_value=completion("WORK")):
            result = language.interpret("Каждое утро синхронизация с коллегами по видеосвязи", {})
            self.assertEqual("local", result["engine"])
            self.assertEqual({"usage": "work"}, result["changes"])
            self.assertEqual("usage", result["topic"])
            self.assertEqual({}, language.interpret("А если я начну созваниваться?", {})["changes"])
            self.assertEqual("hold", language.interpret("Пока не отправляйте", {})["intent"])
            self.assertEqual("family", language.interpret("Нас четверо", {})["changes"]["usage"])

    def test_ollama_rejects_cloud_model_before_any_request(self):
        with patch.dict(os.environ, {"SKYNET_LANGUAGE":"ollama", "SKYNET_OLLAMA_MODEL":"gpt-oss:120b-cloud"}), \
                patch("language._post_json") as network:
            self.assertEqual("rules:ollama-unavailable", language.interpret("Про мой тариф", {})["engine"])
            network.assert_not_called()


if __name__ == "__main__":
    unittest.main()
