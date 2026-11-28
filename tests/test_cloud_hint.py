import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import language
from server import Desk


def hint(label, clarification=None):
    return {"label": label, "clarification": clarification, "model": "demo-provider-model"}


class CloudUnderstanding(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        env = patch.dict(os.environ, SKYNET_LANGUAGE="rules")
        env.start()
        self.addCleanup(env.stop)
        self.desk = Desk(Path(tmp.name) / "desk.db")
        self.sid = self.desk.session_key(None)

    def turn(self, text, model_hint):
        revision = self.desk.read(self.sid)["revision"]
        return self.desk.mutate(self.sid, "message", {"revision": revision, "text": text}, cloud_hint=model_hint)

    def test_unrecognised_usage_changes_only_after_actual_model_label(self):
        text = "Я веду занятия онлайн и ученики видят мой экран."
        self.assertIsNone(self.turn(text, None)["state"]["usage"])
        assisted = self.turn(text, hint("WORK"))
        self.assertEqual(assisted["state"]["usage"], "work")
        self.assertEqual(assisted["mode"], "cloud-demo")
        self.assertIsNone(assisted["order"])
        self.assertEqual(self.turn(text, hint("DOWNLOADS"))["mode"], "rules")

    def test_full_message_hint_cannot_be_used_for_an_adjacent_statement(self):
        reply = self.turn("Я веду занятия онлайн. А сколько стоят тарифы?", hint("DOWNLOADS"))
        self.assertIsNone(reply["state"]["usage"])
        self.assertEqual(reply["mode"], "rules")

    def test_unverified_third_party_or_hypothetical_activity_cannot_change_usage(self):
        for text in ("Я не веду занятия онлайн.", "Сосед говорит, что я веду занятия.",
                     "Если я начну вести уроки онлайн.", "Я слышал про занятия онлайн.",
                     "Моя мама ведет занятия онлайн.", "Ученики обсуждают уроки онлайн.",
                     "Я веду занятия онлайн?", "Пожалуйста, пока ничего не отправляйте."):
            with self.subTest(text=text):
                result = self.turn(text, hint("WORK"))
                self.assertIsNone(result["state"]["usage"])
                self.assertEqual(result["mode"], "rules")
                self.assertIsNone(result["order"])

    def test_existing_quote_and_equipment_stay_local(self):
        confirmed = {"home": "H1", "router": "C54", "offer": "H100", "usage": "basic", "equipment": "keep"}
        before = self.desk.mutate(self.sid, "action", {"changes": confirmed, "revision": 0})
        for text, model_hint in (
            ("Я веду занятия онлайн и ученики видят мой экран.", hint("DOWNLOADS")),
            ("Что если я куплю новый роутер?", hint("WORK")),
            ("Сколько стоит мой тариф?", hint("COVERAGE", "home")),
            ("Пока не оформляйте.", hint("SUBMIT")),
            ("Здравствуйте", {**hint("WORK"), "offer": "H1000", "amount": 1}),
        ):
            with self.subTest(text=text):
                result = self.turn(text, model_hint)
                self.assertEqual(result["state"], before["state"])
                self.assertEqual(result["view"]["quote"], before["view"]["quote"])
                self.assertIsNone(result["order"])
        self.assertEqual(self.desk.orders(self.sid)["orders"], [])

    def test_model_clarifies_only_grounded_unknown_slots(self):
        text = "У устройства мигают огоньки"
        reply = language.interpret(text, {}, cloud_hint=hint("ROUTER", "router"))
        self.assertEqual((reply.get("clarify"), reply["engine"]), ("router", "cloud-demo"))
        known = language.interpret(text, {"router": "C54"}, cloud_hint=hint("ROUTER", "router"))
        self.assertNotIn("clarify", known)
        self.assertEqual(language.interpret("Привет!", {}, cloud_hint=hint("ROUTER", "router"))["engine"], "rules")

    def test_malformed_hint_is_ignored(self):
        text = "Я веду занятия онлайн."
        for malformed in ([], "", {"label": "WORK"}, hint("EXECUTE"), hint("WORK", "submit"),
                          {**hint("WORK"), "model": {}}, {**hint("WORK"), "order": "confirmed"}):
            with self.subTest(malformed=malformed):
                self.assertEqual(language.interpret(text, {}, cloud_hint=malformed), language.interpret_facts(text, {}))

    def test_browser_adapter_only_shares_catalog_codes_and_location_presence(self):
        from delivery.browser import browser_runtime as browser
        state = {"home": "H1", "router": "C54", "usage": "basic", "offer": "H100", "equipment": "keep",
                 "contact": "private", "budget": "private"}
        with patch.object(browser, "desk", create=True) as desk, patch.object(browser, "sid", "local", create=True):
            desk.read.return_value = {"state": state, "messages": ["private"], "revision": 3}
            self.assertEqual(json.loads(browser.cloud_state_json()), {
                "home": "known", "router": "C54", "usage": "basic", "offer": "H100", "equipment": "keep"})
            state.update(home="UNKNOWN", router="not a catalog code")
            self.assertIsNone(json.loads(browser.cloud_state_json())["home"])
            self.assertIsNone(json.loads(browser.cloud_state_json())["router"])
