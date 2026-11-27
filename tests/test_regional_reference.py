import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from domain import CATALOG
from server import Desk


class RegionalReference(unittest.TestCase):
    def setUp(self):
        tmp = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.dict(os.environ, SKYNET_LANGUAGE="rules"))
        self.desk = Desk(Path(tmp) / "demo.db")
        self.sid = self.desk.session_key(None)
        self.start = self.desk.mutate(self.sid, "action", {"revision": 0, "changes":
                                      {"home": "H1", "router": "C64", "usage": "downloads", "offer": "H1000"}})

    def ask(self, text):
        result = self.desk.mutate(self.sid, "message", {"revision": self.start["revision"], "text": text})
        self.assertEqual(result["state"], self.start["state"])
        self.assertEqual(result["revision"], self.start["revision"])
        self.assertEqual(result["view"]["quote"], self.start["view"]["quote"])
        self.assertEqual(self.desk.orders(self.sid)["orders"], [])
        return result["messages"][-1]

    def test_ambiguous_district_then_region_then_flat(self):
        first = self.ask("Какие у вас тарифы в Выборгском районе?")
        self.assertEqual(first["text"], "Санкт-Петербург или Ленинградская область? Квартира или частный дом?")
        second = self.ask("В Ленобласти.")
        self.assertEqual(second["text"], "Квартира или частный дом?")
        third = self.ask("Квартира.")
        for tariff in ("M-50/100", "M-100/200", "M-400"):
            self.assertIn(tariff, third["text"])
        self.assertEqual(third["sources"][0]["url"], "https://skynet.ru/vyborg/")
        self.assertEqual(third["sources"][0]["checked_at"], CATALOG["checked_at"])
        alternative = self.ask("А если частный дом?")
        for value in ("500 Мбит/с", "600 Мбит/с", "5 000 ₽", "1 000 ₽", "90 дней"):
            self.assertIn(value, alternative["text"])
        self.assertIn("tarif-internet-country-pro", alternative["sources"][0]["url"])

    def test_city_house_type_and_an_unknown_target_are_reference_only(self):
        city = self.ask("Квартира в Выборгском районе СПб: можно подключиться?")
        self.assertIn("Санкт-Петербурга", city["text"])
        self.assertIn("podkluchenie/viborgskiy", city["sources"][0]["url"])
        region = self.ask("А если перееду в Выборг: подключите интернет в частном доме на Луговой, 17.")
        self.assertIn("5 000 ₽", region["text"])
        self.assertIn("уточнит оператор по адресу", region["text"])

    def test_location_in_support_question_is_not_a_tariff_enquiry(self):
        self.ask("Какие тарифы в Выборгском районе?")
        advice = self.ask("Я москвич в отпуске в Выборге, где поставить роутер?")
        self.assertIn("открытом месте", advice["text"].casefold())
        self.assertNotEqual(advice["trace"]["mode"], "catalog")
        self.assertNotIn("/vyborg/", str(advice.get("sources")))
