import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import casework
from server import Desk, Problem


class ReferencedEquipment(unittest.TestCase):
    def test_address_belongs_to_speaker_or_is_explicitly_chosen(self):
        self.assertEqual(casework.stated_addresses("Тестовая, 23 — адрес моего коллеги."), [])
        self.assertEqual(casework.stated_addresses("Сейчас у родителей квартира на Учебной, 10к2."), [])
        self.assertEqual(casework.stated_addresses("Тестовая, 23 — квартира родителей, подключите туда.")[0]["ref"],
                         "TEST-023")
        self.assertEqual(casework.stated_addresses("Учебная, 10к1 — адрес мамы. Для меня подключите Учебную, 10к2.")[0]["ref"],
                         "DEMO-010-K2")

    def test_reference_does_not_replace_equipment_or_installation_address(self):
        with TemporaryDirectory() as temp, patch.dict(os.environ, SKYNET_LANGUAGE="rules"):
            desk = Desk(Path(temp) / "test.sqlite")
            sid = desk.session_key(None)
            view = desk.read(sid)
            for op, payload, home, router in [
                ("action", {"changes": {"home": "H1", "usage": "work", "router": "C54"}}, "H1", "C54"),
                ("message", {"text": "На коробке из объявления вижу Archer C64. Что значит надпись WAN?"}, "H1", "C54"),
                ("message", {"text": "Коробочка стоит у двери. Куда перенести, чтобы дальше ловило?"}, "H1", "C54"),
                ("message", {"text": "Учебная, 10, корпус 2 — квартира родителей. У меня прежний адрес."}, "H1", "C54"),
                ("message", {"text": "У коллеги дома C64. У меня остаётся тот же."}, "H1", "C54"),
                ("message", {"text": "У коллеги C50, а у меня на самом деле C64."}, "H1", "C64"),
                ("message", {"text": "Мне предлагали бэушный C54, но я его так и не купил."}, "H1", "C64"),
                ("message", {"text": "Мой роутер теперь Archer C54."}, "H1", "C54"),
            ]:
                with self.subTest(payload=payload):
                    view = desk.mutate(sid, op, {"revision": view["revision"], **payload})
                    self.assertEqual((view["view"]["home"], view["view"]["router"]), (home, router))
                    self.assertIsNone(view.get("pending_clarification"))

    def test_comparison_and_guess_require_a_real_selection_before_checkout(self):
        with TemporaryDirectory() as temp, patch.dict(os.environ, SKYNET_LANGUAGE="rules"):
            desk = Desk(Path(temp) / "test.sqlite")
            sid = desk.session_key(None)

            def message(text):
                return desk.mutate(sid, "message", {"revision": desk.read(sid)["revision"], "text": text})

            desk.mutate(sid, "action", {"revision": desk.read(sid)["revision"],
                                        "changes": {"home": "H1", "router": "C54", "usage": "downloads"}})
            preview = message("Сравниваем условия для другой квартиры: Учебная, дом 10, корпус 2. "
                              "Заявку оставьте для текущей квартиры.")
            self.assertEqual(preview["view"]["home"], "H1")
            self.assertEqual(desk.orders(sid)["orders"], [])
            chosen = message("Мы сравнивали квартиры, а теперь подключите интернет на Учебной, 10к2.")
            self.assertEqual(chosen["view"]["home"], "H2")
            uncertain = message("Пока не нашёл наклейку. Может, это и Archer C64, но я не уверен.")
            self.assertEqual(uncertain["pending_clarification"], "router")
            self.assertFalse(uncertain["view"]["ready"])
            self.assertRegex(uncertain["messages"][-1]["text"], "модел|наклейк")
            with self.assertRaises(Problem):
                desk.mutate(sid, "confirm", {"revision": uncertain["revision"]})
            confirmed = message("Сначала казалось, что это C54. Проверил наклейку — у меня Archer C64.")
            self.assertIsNone(confirmed["pending_clarification"])
            self.assertEqual(confirmed["view"]["router"], "C64")
            self.assertTrue(confirmed["view"]["ready"])
            unrelated = message("У меня точно Archer C64, но я не уверен, нужен ли гигабит.")
            self.assertEqual(unrelated["view"]["router"], "C64")
