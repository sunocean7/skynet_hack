"""Product invariants: the same answers must give the same priced, attributable receipt."""

import unittest

import domain


def dialog(**facts):
    return domain.apply_changes(domain.initial_state(), facts)


class ConsultantTests(unittest.TestCase):
    def test_six_official_cards_cover_nine_distinct_plans_and_demo_homes(self):
        card_ids = [code for card in domain.CATALOG["catalog_cards"] for code in card["offers"]]
        self.assertEqual(len(domain.CATALOG["catalog_cards"]), 6)
        self.assertEqual(len(card_ids), len(set(card_ids)))
        self.assertEqual(len(card_ids), 9)
        self.assertEqual(set(card_ids), set(domain.OFFERS))
        self.assertEqual(set(card_ids), {code for home in domain.HOMES.values() for code in home["offers"]})
        self.assertTrue(all(code in domain.CATALOG["sources"] for code in card_ids))

    def test_verified_first_payment_for_each_address_variant(self):
        expected = {"H100": (325, 1300), "H400": (575, 2300), "H1000": (540, 1800),
                    "T100": (850, 1100), "T250": (850, 1100), "T400": (1700, 3200),
                    "T500": (1700, 1950), "T800": (2000, 3500), "T1000": (2000, 2250)}
        for home_id, home in domain.HOMES.items():
            for code in home["offers"]:
                with self.subTest(home=home_id, offer=code):
                    view = domain.view(dialog(home=home_id, usage="family", router="C64", offer=code))
                    self.assertEqual(view["quote"]["offer_id"], code)
                    self.assertEqual((view["quote"]["recurring_rub"], view["quote"]["upfront_rub"]), expected[code])
                    self.assertLessEqual(len(view["offers"]), 2)
                    self.assertIn(code, [offer["id"] for offer in view["offers"]])
                    self.assertTrue(view["ready"])

    def test_explicit_catalog_choice_can_be_outside_two_suggested_plans(self):
        state = dialog(home="H5", usage="family", router="C64")
        view = domain.view(state)
        self.assertNotIn("T1000", [item["id"] for item in view["offers"]])
        self.assertIn("T1000", view["available_offer_ids"])
        chosen = domain.view(domain.apply_changes(state, {"offer":"T1000"}))
        self.assertEqual(chosen["offer"], "T1000")
        self.assertEqual(chosen["quote"]["upfront_rub"], 2250)
        self.assertNotIn("H400", domain.view(state, allow_promos=False)["available_offer_ids"])

    def test_two_plans_on_the_same_router_price_and_download_time(self):
        sample = dialog(home="H1", usage="downloads", router="C54")
        result = domain.view(sample)["plan_comparison"]
        self.assertEqual([item["limit_mbps"] for item in result["rows"]], [100, 100])
        self.assertEqual(result["price_delta_rub"], 215)
        self.assertEqual(result["upfront_delta_rub"], 500)
        self.assertEqual(result["minutes_saved"], 0)
        self.assertTrue(result["equal_limit"])
        self.assertEqual(result["lower_start_offer"], "H100")
        self.assertEqual([row["payment_days"] for row in result["rows"]], [120, 100])
        self.assertEqual([row["external_ip_listed"] for row in result["rows"]], [False, True])
        fast_router = domain.view(domain.apply_changes(sample, {"router": "C64"}))["plan_comparison"]
        self.assertFalse(fast_router["equal_limit"])
        self.assertIsNone(fast_router["lower_start_offer"])
        self.assertEqual(fast_router["minutes_saved"], 60)
        self.assertEqual([x["download_minutes"] for x in fast_router["rows"]], [66.7, 6.7])
        missing = domain.view(domain.apply_changes(sample, {"router": "UNKNOWN"}))["plan_comparison"]
        self.assertIsNone(missing["equal_limit"])
        self.assertIsNone(missing["lower_start_offer"])
        self.assertIsNone(missing["minutes_saved"])
        self.assertIsNone(domain.view(dialog(home="H2", router="C64"))["plan_comparison"])

    def test_wired_saving_respects_payment_and_equipment_choice(self):
        state = dialog(home="H5", usage="downloads", router="C54", offer="T1000", billing_days=365)
        plans = domain.view(state)["plan_comparison"]
        self.assertEqual(plans["lower_start_offer"], "T250")
        switched = domain.apply_changes(state, {"offer":plans["lower_start_offer"], "billing_days":365})
        quote = domain.view(switched)["quote"]
        self.assertEqual((quote["payment_days"], quote["upfront_rub"]), (365, 8400))
        bought = domain.apply_changes(state, {"equipment":"add"})
        self.assertIsNone(domain.view(bought)["plan_comparison"]["lower_start_offer"])
        # H400's 30-day promotional rate is lower than T250's despite its larger first payment.
        mixed = domain.view(dialog(home="H5", usage="family", router="C54", offer="H400"))["plan_comparison"]
        self.assertIsNone(mixed["lower_start_offer"])

    def test_more_than_two_options_are_ranked_without_hiding_explicit_choice(self):
        for profile, expected in (("basic", "T100"), ("work", "T400"), ("family", "T400"), ("downloads", "T800")):
            with self.subTest(profile=profile):
                view = domain.view(dialog(home="H4", usage=profile, router="C64"))
                self.assertEqual(view["offer"], expected)
                self.assertEqual(len(view["offers"]), 2)
        stand = dialog(home="H5", usage="family", router="C64", offer="H400")
        standard = domain.view(stand, allow_promos=False)
        self.assertEqual(standard["quote"]["offer_id"], "T500")
        self.assertTrue(standard["ready"])
        self.assertTrue(all(not opt["promo_days"] for opt in standard["offers"]))
        self.assertEqual(domain.view(stand)["quote"]["offer_id"], "H400")
        self.assertFalse(domain.view(dialog(home="H1", router="C64", usage="downloads"), allow_promos=False)["ready"])
        mid = domain.view(stand)["plan_comparison"]
        self.assertEqual(mid["price_delta_rub"], -275)
        self.assertEqual(mid["upfront_delta_rub"], 1200)

    def test_correction_recalculates_even_after_explicit_purchase(self):
        start = dialog(home="H1", router="C54", usage="downloads")
        preview = domain.view(start)
        self.assertEqual([o["id"] for o in preview["offers"]], ["H1000", "H100"])
        self.assertEqual([v["limit_mbps"] for v in preview["comparison"]], [100, 1000])
        self.assertEqual([v["download_minutes"] for v in preview["comparison"]], [66.7, 6.7])
        self.assertEqual(preview["quote"]["equipment_rub"], 0)
        paid = domain.apply_changes(start, {"equipment": "add"})
        before = domain.view(paid)["quote"]
        self.assertEqual((before["upfront_rub"], before["router_id"], before["agreed_router_id"]),
                         (5300, "C54", "CUDY_WR3000"))
        after = domain.view(domain.apply_changes(paid, {"router": "C64"}))
        self.assertEqual(after["quote"]["limit_mbps"], 1000)
        self.assertEqual(after["quote"]["upfront_rub"], 1800)
        self.assertEqual(after["quote"]["equipment"], "keep")
        self.assertFalse(after["comparison"][1]["selectable"])
        self.assertEqual(domain.view(paid)["quote"]["equipment"], "add")

    def test_building_change_replaces_ineligible_offer(self):
        old = dialog(home="H1", router="C54", usage="downloads", offer="H1000", equipment="add")
        second = domain.view(domain.apply_changes(old, {"home": "H2", "offer": "H1000"}))
        self.assertEqual([item["id"] for item in second["offers"]], ["T100"])
        quote = second["quote"]
        self.assertEqual((quote["home_id"], quote["offer_id"], quote["equipment"]), ("H2", "T100", "keep"))
        self.assertEqual((quote["recurring_rub"], quote["connection_rub"], quote["upfront_rub"]), (850, 250, 1100))
        self.assertIsNone(quote["promo_days"])

    def test_unconfirmed_home_has_only_coverage_work_order(self):
        known = dialog(home="H1", router="C54", usage="downloads", equipment="add")
        unknown = domain.view(domain.apply_changes(known, {"home": "UNKNOWN"}))
        self.assertTrue(unknown["ready"])
        self.assertEqual(unknown["order_kind"], "coverage")
        self.assertEqual(unknown["quote"]["home_label"], "Адрес вне учебного справочника")
        self.assertEqual(unknown["offers"], [])
        for key in ("offer_id", "equipment", "equipment_rub", "upfront_rub", "speed_mbps"):
            self.assertIsNone(unknown["quote"][key])
        business = domain.view(domain.apply_changes(known, {"home": "H3"}))
        self.assertEqual((business["coverage"], business["offers"], business["ready"]), ("business", [], False))
        self.assertIsNone(business["quote"])

    def test_unknown_router_preserves_uncertainty(self):
        state = dialog(home="H1", router="UNKNOWN", usage="downloads", equipment="add")
        result = domain.view(state)
        self.assertTrue(result["ready"])
        self.assertIsNone(result["comparison"][0]["download_minutes"])
        self.assertIsNone(result["quote"]["limit_mbps"])
        self.assertEqual(result["quote"]["equipment_rub"], 0)

    def test_introductory_price_and_payment_are_separate(self):
        for profile, price, advance, duration in (("basic", 325, 1300, 120), ("downloads", 540, 1800, 100)):
            q = domain.view(dialog(home="H1", usage=profile, router="C64"))["quote"]
            self.assertEqual((q["recurring_rub"], q["upfront_rub"], q["promo_days"]), (price, advance, duration))
            self.assertEqual((q["period_days"], q["media_days"], q["connection_rub"]), (30, 30, 0))
            self.assertEqual(q["promo_end"], "2026-11-30")
            self.assertIn("оператор", q["after_promo"])
            self.assertTrue(all(e["url"].startswith("https://") for e in q["evidence"]))

    def test_explicit_selection_and_automatic_recommendation(self):
        auto = dialog(home="H1", usage="downloads", router="C64")
        self.assertEqual(domain.view(domain.apply_changes(auto, {"usage": "basic"}))["offer"], "H100")
        explicit = domain.apply_changes(auto, {"offer": "H1000"})
        self.assertEqual(domain.view(domain.apply_changes(explicit, {"usage": "basic"}))["offer"], "H1000")
        paid = dialog(home="H1", router="C54", usage="downloads", equipment="add")
        self.assertEqual(domain.apply_changes(paid, {"equipment": "keep"})["equipment"], "keep")

    def test_free_text_and_unknown_keys_are_discarded(self):
        state = domain.apply_changes({"router": ["C64"], "home": {}, "phone": "demo"}, {"home": "not-an-enum", "offer": {}, "name": "demo", "price": 1})
        self.assertEqual(state, domain.initial_state())
        self.assertIsNone(domain.view(state)["order_kind"])
        self.assertEqual(domain.view(state)["evidence"], [])
        existing = dialog(home="H1", usage="basic", router="C50")
        self.assertEqual(domain.apply_changes(existing, {"usage": False, "offer": ["H1000"], "promo_code": True}), existing)

    def test_order_readiness_and_source_immutability(self):
        waiting = domain.view(dialog(home="H1", usage="family"))
        self.assertFalse(waiting["ready"])
        self.assertTrue(waiting["quote"]["demo"])
        waiting["offers"][0]["name"] = "изменено"
        waiting["evidence"][0]["title"] = "изменено"
        fresh = domain.view(dialog(home="H1", usage="family"))
        self.assertNotEqual(fresh["offers"][0]["name"], "изменено")
        self.assertNotEqual(fresh["evidence"][0]["title"], "изменено")


if __name__ == "__main__":
    unittest.main()
