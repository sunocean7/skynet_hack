import unittest

from domain import apply_changes, initial_state, view
from knowledge import answer_question


class KnowledgeTests(unittest.TestCase):
    def setUp(self):
        self.state = apply_changes(initial_state(), {"home": "H1", "router": "C54", "usage": "downloads"})
        self.calculation = view(self.state)

    def ask(self, text):
        return answer_question(text, self.state, self.calculation)

    def test_after_promo_for_current_or_explicit_plan(self):
        for query in ("Когда акция закончится, сколько буду платить?", "Цена после промо", "На какой тариф переведут потом?"):
            answer = self.ask(query)
            self.assertEqual(answer["topic"], "after_promo")
            self.assertIn("1 800 ₽", answer["text"])
            self.assertIn("100 дней", answer["text"])
            self.assertIn("не указаны", answer["text"])
            self.assertIn("hochu-skynet-1000/", answer["sources"][0]["url"])
        answer = self.ask("Хочу СкайНэт 100: сколько после окончания акции?")
        self.assertIn("1 300 ₽", answer["text"])
        self.assertIn("120 дней", answer["text"])
        self.assertEqual(len(answer["sources"]), 1)

    def test_media_terms_and_base_plan_do_not_mix(self):
        ans = self.ask("Иви и ТВ включены навсегда?")
        self.assertIn("30 дней", ans["text"])
        self.assertIn("100 дней", ans["text"])
        self.assertIn("личном кабинете", ans["text"])
        base = self.ask("А что с ТВ на Т‑100?")
        self.assertIn("22 федеральных", base["text"])
        self.assertNotIn("на 30 дней", base["text"])

    def test_activation_uses_consented_equipment(self):
        paid = apply_changes(self.state, {"equipment": "add"})
        num = answer_question("Почему 540 в месяц, а 1800 сразу?", paid, view(paid))
        for piece in ("5 300 ₽", "3 500 ₽", "540 ₽", "1 800 ₽"):
            self.assertIn(piece, num["text"])
        self.assertTrue(any("/oborudovanie/" in x["url"] for x in num["sources"]))
        base = self.ask("Какой первый платёж у Т-100?")
        self.assertIn("850 ₽", base["text"])
        self.assertIn("250 ₽", base["text"])
        self.assertNotIn("5 300", base["text"])

    def test_eligibility_without_guarantee_and_scoped_to_corpus(self):
        s = apply_changes(self.state, {"home": "H2"})
        response = answer_question("Я уже клиент, мне доступна акция?", s, view(s))
        self.assertEqual(response["topic"], "eligibility")
        self.assertIn("втором учебном корпусе", response["text"])
        self.assertIn("850 ₽", response["text"])
        self.assertEqual(len(response["sources"]), 4)
        empty = initial_state()
        self.assertIn("проверить", answer_question("В любом доме дают этот тариф по акции?", empty, view(empty))["text"])

    def test_compare_unavailable_promo_to_separate_regular_plan(self):
        s = apply_changes(self.state, {"home": "H2"})
        ans = answer_question("У Хочу СкайНэт 100 после четырех месяцев сколько платить?", s, view(s))
        self.assertIn("1 300 ₽", ans["text"])
        self.assertIn("850 ₽", ans["text"])
        self.assertIn("отдельный обычный Т-100", ans["text"])
        self.assertEqual(len(ans["sources"]), 2)

    def test_discount_has_source_and_does_not_apply_money(self):
        ans = self.ask("Можно ли совместить акцию и бонус за переход?")
        self.assertIn("500 бонусных", ans["text"])
        self.assertIn("неакционном", ans["text"])
        self.assertIn("1 000 ₽", ans["text"])
        self.assertIn("30 дней", ans["text"])
        self.assertIn("bonus-za-perehod", ans["sources"][0]["url"])
        self.assertIn("нет персональной", self.ask("Дадите скидку, если я уйду?")["text"])
        self.assertEqual(view(self.state), self.calculation)

    def test_wifi_rate_not_a_model_and_ports_use_vendor_evidence(self):
        ans = self.ask("AC1200 — это модель? У меня будет гигабит по Wi‑Fi?")
        self.assertIn("100 Мбит/с", ans["text"])
        self.assertIn("1 000 Мбит/с", ans["text"])
        urls = [s["url"] for s in ans["sources"]]
        self.assertTrue(any("archer-c54" in link for link in urls))
        self.assertTrue(any("archer-c64" in link for link in urls))
        self.assertIn("1 000 Мбит/с", self.ask("А какие порты у C64?")["text"])
        self.assertEqual(self.ask("Чем отличаются C54 и C64?")["topic"], "router_limits")

    def test_passthrough_for_actions_mixed_edits_and_unknown(self):
        samples = ("Ой, ошибся: C64, почему гигабит?", "Добавьте роутер и посчитайте первый платёж",
                   "Смотрим ТВ вдвоём", "Пока не оформляйте", "Скиньте пароль от Wi-Fi",
                   "Какая скорость у Xiaomi AX3000?", "Кто может встретить мастера?", "Какой сегодня день?",
                   "Сколько после акции по «Хочу SkyNet 600»?", "Иви на Т-900 в комплекте?")
        for query in samples:
            with self.subTest(query=query):
                self.assertIsNone(self.ask(query))

    def test_added_tariffs_use_their_own_document_and_payment(self):
        for code, speed in (("T250",250),("T400",400),("T500",500),("T800",800),("T1000",1000)):
            data = self.ask(f"Сколько стоит Т-{speed} за 30 дней?")
            self.assertEqual(data["topic"], "payment")
            self.assertIn(f"Т-{speed}", data["text"])
            self.assertIn("90 дней", data["text"])
            if code in ("T400", "T800"):
                self.assertIn("180", data["text"])
                self.assertIn("1 500 ₽", data["text"])
        d = self.ask("Сколько при активации «Хочу СкайНэт 400»?")
        self.assertIn("2 300 ₽",d["text"])
        self.assertIn("120 дней",d["text"])
        self.assertIn("575 ₽",d["text"])
        self.assertIn("hochu-skynet-400",d["sources"][0]["url"])

    def test_comparing_longer_service_uses_actual_pass_and_setup_cost(self):
        a = self.ask("Сколько стоит Т-800 за 90 дней?")
        for value in ("3 300 ₽", "1 500 ₽", "4 800 ₽"): self.assertIn(value, a["text"])
        b = self.ask("Сколько стоит Т-1000 за три месяца?")
        self.assertIn("3 300 ₽", b["text"])
        self.assertIn("сбор — 0 ₽", b["text"])
        c = self.ask("Сколько стоит Т-400 на полгода?")
        self.assertIn("5 400 ₽", c["text"])
        self.assertIn("сбор — 0 ₽", c["text"])
