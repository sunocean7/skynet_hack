import json
import os
import unittest
from unittest.mock import patch

from domain import apply_changes, initial_state, view
from grounding import grounded_reply, retrieve
from knowledge import answer_question
from launch import model_list_url
from language import interpret


class LocalReaderTests(unittest.TestCase):
    def setUp(self):
        self.state = apply_changes(initial_state(), {"home":"H1","router":"C54","usage":"downloads"})
        self.view = view(self.state)
        self.local = patch.dict(os.environ, {"SKYNET_LANGUAGE":"local", "SKYNET_LOCAL_MODEL":"station"})
        self.local.start()
        self.addCleanup(self.local.stop)

    def ask(self, query):
        return grounded_reply(query, self.state, self.view, answer_question(query, self.state, self.view))

    def test_actual_retrieval_classifies_synonyms_and_declines_unrelated_questions(self):
        cases = {"Шкаф в коридоре подойдёт?":"wifi-placement",
                 "Какой диапазон работает через стену?":"wifi-bands",
                 "Где искать модель?":"model-label",
                 "Как замерить скорость?":"slow-test",
                 "Почему адаптер ограничивает проводное соединение?":"wired-limit"}
        for query, doc_id in cases.items():
            with self.subTest(query=query):
                self.assertEqual(retrieve(query)[0]["id"], doc_id)
        with patch("grounding.local_completion") as model:
            self.assertIsNone(self.ask("Когда придёт мастер?"))
            self.assertIsNone(self.ask("Исправь адрес и поставь роутер в шкаф"))
            self.assertIsNone(self.ask("Как поменять пароль Wi-Fi в шкафу?"))
            model.assert_not_called()

    def test_model_receives_local_documents_and_its_answer_keeps_the_exact_source(self):
        query = "Можно поставить роутер в шкаф?"
        passage = retrieve(query)[0]
        sentence = passage["sentences"][1]
        with patch("grounding.local_completion", return_value=json.dumps({"answer":[sentence]})) as model:
            response = self.ask(query)
            mode, messages, schema, task, _ = model.call_args.args
        self.assertEqual(mode, "local")
        self.assertIn(query, messages[-1]["content"])
        self.assertIn(sentence, messages[-1]["content"])
        self.assertEqual(response["text"], sentence)
        self.assertEqual(response["trace"], {"mode":"local-rag","passage_ids":[passage["id"]],"model":"station"})
        self.assertEqual(response["sources"][0]["url"],passage["url"])
        self.assertNotIn("Учебная",messages[-1]["content"])

    def test_invalid_model_output_or_timeout_falls_back_to_verified_document(self):
        x = "Как замерить скорость?"
        for reply in (json.dumps({"answer":["Бесплатное подключение в любой квартире"]}),
                      json.dumps({"answer":[]}), "not JSON"):
            with self.subTest(reply=reply), patch("grounding.local_completion", return_value=reply):
                response = self.ask(x)
                self.assertEqual(response["trace"]["mode"],"local-retrieval")
                self.assertNotIn("Бесплатное подключение",response["text"])
        with patch("grounding.local_completion", side_effect=TimeoutError):
            self.assertEqual(self.ask(x)["trace"]["mode"],"local-retrieval")

    def test_tariff_amounts_and_purchased_models_stay_with_the_catalogue(self):
        with patch("grounding.local_completion") as model:
            self.assertEqual("catalog", self.ask("Сколько стоит Т-800 за 30 дней?")["trace"]["mode"])
            compare = self.ask("Какой порт у C64?")
            self.assertIn("1 000 Мбит/с",compare["text"])
            self.assertEqual(self.state["router"],"C54")
            model.assert_not_called()

    def test_disabled_or_old_cloud_setting_never_talks_to_a_model(self):
        for setting in ("cloud", "rules"):
            with patch.dict(os.environ, {"SKYNET_LANGUAGE":setting}), patch("grounding.local_completion") as model:
                self.assertEqual("local-retrieval",self.ask("Куда повесить роутер в спальне?")["trace"]["mode"])
                model.assert_not_called()

    def test_pilot_model_discovery_accepts_only_loopback(self):
        self.assertEqual("http://127.0.0.1:8000/v1/models",model_list_url("http://localhost:8000/v1"))
        with self.assertRaises(ValueError):
            model_list_url("https://example.org/v1")

    def test_new_houses_and_spoken_tariffs(self):
        with patch.dict(os.environ, {"SKYNET_LANGUAGE":"rules"}):
            self.assertEqual("H4",interpret("Учебная, 20",{})["changes"]["home"])
            self.assertEqual("H5",interpret("На Учебной, 22",{})["changes"]["home"])
            for text, home, code in (("Выбираю Т-800","H4","T800"),("Хочу 500 мегабит","H5","T500"),
                                     ("Хочу СкайНэт 400","H5","H400"),("Хочу гигабит","H5","T1000")):
                self.assertEqual(code,interpret(text,{"home":home})["changes"].get("offer"))
            self.assertNotIn("offer",interpret("Сколько стоит Т-500?",{"home":"H5"})["changes"])
