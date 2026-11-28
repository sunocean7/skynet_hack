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

    def test_mesh_old_devices_and_prices_refer_to_the_exact_version_and_pack(self):
        for question, expected in (
            ("Какая цена Deco M4?", ("16 000 ₽", "3 модулей")),
            ("Сколько стоит Cudy M3000?", ("4 500 ₽", "один модуль")),
            ("Какие порты у Cudy M3000 1.0?", ("2 500 Мбит/с", "LAN", "1 000 Мбит/с")),
            ("Какие порты у TL-WR740N v5?", ("100 Мбит/с",)),
            ("Можно ли взять роутер в аренду?", ("нужно уточнить",)),
            ("Можно ли подключиться со своим роутером?", ("бесплатно поможет",)),
            ("В чём отличие, что такое mesh?", ("несколько узлов", "кабелем")),
        ):
            with self.subTest(question=question):
                answer = self.ask(question)
                for fragment in expected:
                    self.assertIn(fragment, answer["text"])
        for question in ("Какие порты у Cudy M3000 v9?", "Какие порты у Cudy M3000S?", "Какие порты у Deco E4?"):
            unknown = self.ask(question)
            self.assertEqual(unknown["topic"], "unverified_device")
            self.assertNotIn("C54", unknown["text"])

    def test_speed_units_and_custom_file_time_use_safe_read_only_calculation(self):
        for question, expected in (
            ("100 Мбит/с — сколько мегабайт в секунду?", "12,5 МБ/с"),
            ("12 MB/s — это сколько Mbps?", "96 Мбит/с"),
            ("100 Mbps — сколько MB/s?", "12,5 МБ/с"),
            ("Хочу 100 МБ/с", "800 Мбит/с"),
            ("Сколько времени скачается 20 ГБ на моём тарифе?", "26 мин 40 с"),
            ("За сколько скачаю 1 GiB при 80 Мбит/с?", "1 мин 48 с"),
            ("За сколько скачаю 1 ГБ при 80 Мбит/с?", "1 мин 40 с"),
        ):
            with self.subTest(question=question):
                result = self.ask(question)
                self.assertEqual(result["topic"], "transfer")
                self.assertIn(expected, result["text"])
                self.assertIn("nist.gov", result["sources"][0]["url"])
        capped = self.ask("За сколько скачаю 20 ГБ с моим роутером при 1000 Мбит/с?")
        self.assertIn("100 Мбит/с", capped["text"])
        self.assertTrue(any("archer-c54" in row["url"] for row in capped["sources"]))
        blank = initial_state()
        self.assertIn("уточните", answer_question("Сколько скачается 20 ГБ?", blank, view(blank))["text"])
        self.assertIsNone(self.ask("Скачал игру 25 ГБ"))

    def test_external_address_is_checked_against_the_current_offer_card(self):
        old = dict(self.calculation["quote"])
        result = self.ask("А у Т-500 есть статический IP?")
        self.assertIn("указан внешний IP", result["text"])
        self.assertIn("после переподключения", result["text"])
        self.assertIn("t-400-t-500", result["sources"][0]["url"])
        absent = self.ask("Есть ли внешний IP на тарифе Хочу СкайНэт 100?")
        self.assertIn("не указан", absent["text"])
        self.assertEqual(old, self.calculation["quote"])

    def test_file_deadline_respects_personal_equipment_and_keeps_the_quote(self):
        before = dict(self.calculation["quote"])
        answer = self.ask("Успею скачать 90 ГБ за 20 минут с моим роутером?")
        for fact in ("600 Мбит/с", "100 Мбит/с", "2 ч", "не уложиться"):
            self.assertIn(fact, answer["text"])
        self.assertEqual(self.calculation["quote"], before)
        self.assertIn("нулевой скорости", self.ask("У меня 0 Мбит/с. Сколько будет скачиваться файл 90 ГБ?")["text"])
        blank = initial_state()
        target = answer_question("За 1 час 20 минут успею скачать 90 ГБ?", blank, view(blank))
        self.assertIn("150 Мбит/с", target["text"])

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
