import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import domain
import product_facts
from server import Desk


class SharedCatalogue(unittest.TestCase):
    def test_intersection_with_checkout_catalogue(self):
        chunks = json.loads(product_facts.CATALOGUE.read_bytes())["chunks"]
        self.assertEqual(len(chunks), 106)
        primary = next(c["data"] for c in chunks if (c["data"] or {}).get("product_id") == "cudy-wr3000"
                       and "Цена покупки, ₽" in c["data"])
        hardware = domain.ROUTERS["CUDY_WR3000"]
        self.assertEqual(primary["Цена покупки, ₽"], domain.CATALOG["replacement"]["price_rub"])
        self.assertEqual(primary["WAN, Мбит/с"], hardware["wan_mbps"])
        self.assertEqual(primary["Максимум LAN, Мбит/с"], hardware["lan_mbps"])
        self.assertEqual(primary["Wi‑Fi"].split(",")[0].replace("‑", "-"), hardware["wifi"])

    def test_real_chat_quotes_named_source_lines_and_preserves_draft(self):
        with TemporaryDirectory() as temp, patch.dict("os.environ", SKYNET_LANGUAGE="rules"):
            desk = Desk(Path(temp) / "demo.sqlite")
            sid = desk.session_key(None)
            draft = desk.mutate(sid, "action", {"revision": desk.read(sid)["revision"],
                                "changes": {"home": "H1", "router": "C54", "usage": "downloads", "equipment": "add"}})

            def ask(text):
                reply = desk.mutate(sid, "message", {"revision": desk.read(sid)["revision"], "text": text})
                self.assertEqual(reply["state"], draft["state"])
                self.assertEqual(reply["view"]["quote"], draft["view"]["quote"])
                self.assertEqual(desk.orders(sid)["orders"], [])
                return reply["messages"][-1]

            for question, values, lines in [
                ("Какой блок питания у Cudy WR3000 и антенны съёмные?", ("12 В, 1 А", "несъёмные"), [30, 29]),
                ("Можно повесить WR3000 на стену?", ("настенное",), [32]),
                ("Сколько портов у Cudy WR3000 версии 2.0?", ("Один WAN", "три LAN"), [24]),
                ("Есть ли гарантия и рассрочка на Cudy WR3000?", ("уточнит оператор",), [15, 16]),
                ("Какая скидка при покупке Cudy WR3000?", ("Сведений о скидке на устройство",), [9]),
            ]:
                with self.subTest(question=question):
                    message = ask(question)
                    for value in values:
                        self.assertIn(value, message["text"])
                    self.assertEqual([p["line_start"] for p in message["trace"]["positions"]], lines)
                    self.assertTrue(all(p["path"] == "PRODUCT_RAG.md" for p in message["trace"]["positions"]))
                    self.assertTrue(all(s["url"].startswith(("https://www.cudy.com/", "https://skynet.ru/"))
                                        for s in message["sources"]))
            for question in ("Какое питание у Archer C54?", "Какое питание у WR3000 v3?",
                             "Какое питание у WR3000S?", "Какое питание у Cudy M3000?"):
                with self.subTest(question=question):
                    response = ask(question)["text"]
                    self.assertNotIn("12 В", response)
                    self.assertRegex(response, "нет проверенных|другой версии")
            unknown = ask("Какой диаметр штекера питания у Cudy WR3000?")
            self.assertIn("нет подтверждения", unknown["text"])
