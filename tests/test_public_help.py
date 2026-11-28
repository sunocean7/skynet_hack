import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from casework import requested_operator, service_outage
from server import Desk


class PublicHelpTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        env = patch.dict(os.environ, SKYNET_LANGUAGE="rules")
        env.start()
        self.addCleanup(env.stop)
        self.desk = Desk(Path(temp.name) / "test.db")
        self.sid = self.desk.session_key(None)

    def ask(self, text, hint):
        body = {"text": text, "revision": self.desk.read(self.sid)["revision"]}
        return self.desk.mutate(self.sid, "message", body, support_hint=hint)["messages"][-1]

    def test_related_reference_has_a_source_and_cannot_change_a_confirmed_choice(self):
        self.desk.mutate(self.sid, "action", {"changes": {"home": "H1", "usage": "work", "router": "C64"}, "revision": 0})
        before = self.desk.read(self.sid)
        msg = self.ask("У мамы коробку давно выбросили. Где ещё найти обозначение устройства?", "model-label")
        self.assertEqual(msg["trace"]["mode"], "related-material")
        self.assertEqual(msg["trace"]["passage_ids"], ["model-label"])
        self.assertIn("tp-link.com", msg["sources"][0]["url"])
        self.assertTrue(msg["text"].startswith("Возможно, вам поможет материал"))
        after = self.desk.read(self.sid)
        self.assertEqual(before["view"]["quote"], after["view"]["quote"])
        self.assertEqual(before["revision"], after["revision"])
        self.assertEqual(self.desk.orders(self.sid)["orders"], [])

    def test_an_arbitrary_identifier_cannot_supply_its_own_text_or_source(self):
        answer = self.ask("Где ещё найти обозначение устройства?", "https://unlisted.invalid/")
        self.assertNotIn("unlisted", str(answer))
        self.assertNotEqual(answer.get("trace", {}).get("mode"), "related-material")

    def test_known_facts_and_operator_requests_have_priority_over_the_classifier(self):
        for text in ("Сколько стоит Т-800 за 30 дней?", "Можно позвать оператора?",
                     "Когда приедет мастер?", "Как поменять пароль Wi-Fi?"):
            with self.subTest(text=text):
                msg = self.ask(text, "gaming-latency")
                self.assertNotEqual(msg.get("trace", {}).get("mode"), "related-material")

    def test_channel_guide_never_implies_measurements_in_the_customers_home(self):
        msg = self.ask("Какой канал прямо сейчас свободен у меня дома?", "wifi-bands")
        self.assertEqual(msg["trace"]["mode"], "related-material")
        self.assertIn("Измерить занятость каналов в вашей квартире я не могу", msg["text"])

    def test_operator_invitation_and_refusal(self):
        self.assertIs(requested_operator("Можно ли позвать оператора?"), True)
        self.assertIs(requested_operator("Не надо звать оператора"), False)
        self.assertIsNone(requested_operator("Что делает оператор?"))

    def test_live_outage_report_needs_a_click_and_creates_one_minimal_ticket(self):
        before = self.desk.mutate(self.sid, "action", {"changes": {"home": "H1", "usage": "work", "router": "C64"}, "revision": 0})
        msg = self.ask("Лампочка горит красным. Это у вас сейчас авария на моей улице?", "wifi-bands")
        self.assertEqual(msg["trace"]["mode"], "connection-support")
        self.assertEqual(msg["handoff_reason"], "service_outage")
        self.assertIn("не могу подтвердить аварию", msg["text"])
        self.assertNotIn("тариф", msg["text"])
        self.assertEqual(self.ask("Да", None)["handoff_reason"], "service_outage")
        self.assertEqual(self.desk.tickets(self.sid)["tickets"], [])
        draft = self.desk.read(self.sid)
        self.assertEqual(draft["state"], before["state"])
        self.assertEqual(draft["revision"], before["revision"])
        self.assertEqual(draft["view"]["quote"], before["view"]["quote"])
        body = {"revision": draft["revision"], "reason": "service_outage"}
        receipt = self.desk.mutate(self.sid, "handoff", body)["handoff"]["id"]
        self.assertEqual(self.desk.mutate(self.sid, "handoff", body)["handoff"]["id"], receipt)
        [ticket] = self.desk.tickets(self.sid)["tickets"]
        self.assertEqual(set(ticket["quote"]), {"home_label", "router_label", "reason", "contact_ref", "next_step"})
        self.assertIn("проверить состояние линии", ticket["quote"]["next_step"].casefold())
        self.assertIn(receipt, self.ask("Сейчас у вас авария?", None)["text"])

    def test_unstable_room_and_hypothetical_outage_stay_in_technical_help(self):
        for text in ("Если пропадёт интернет, что делать?", "Пропал сигнал только в спальне",
                     "У соседа пропал интернет", "Сейчас на дороге авария", "У меня уже заработал интернет"):
            with self.subTest(text=text):
                self.assertFalse(service_outage(text))
        for text in ("У нас пропал интернет", "Интернет перестал работать", "Нет дома интернета", "У провайдера сейчас сбой?"):
            with self.subTest(text=text):
                self.assertTrue(service_outage(text))
