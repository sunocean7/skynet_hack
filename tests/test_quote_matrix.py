"""Reconcile every available demo plan, payment term and router with its checkout."""

from itertools import product
import unittest

import domain


# Rubles due at activation, excluding a replacement router. The three longer
# terms correspond to 90, 180 and 365 days. The regular connection fee is included.
FIRST_PAYMENTS = {
    "H100": (1300,), "H400": (2300,), "H1000": (1800,),
    "T100": (1100, 2400, 4500, 8400), "T250": (1100, 2400, 4500, 8400),
    "T400": (3200, 4350, 5400, 10200), "T500": (1950, 2850, 5400, 10200),
    "T800": (3500, 4800, 6300, 12000), "T1000": (2250, 3300, 6300, 12000),
}


class QuoteMatrix(unittest.TestCase):
    def test_first_payment_and_wired_limit_for_all_available_combinations(self):
        for home, house in domain.HOMES.items():
            for code in house["offers"]:
                plan = domain.OFFERS[code]
                terms = list(zip((None, 90, 180, 365), FIRST_PAYMENTS[code]))
                for ((days, upfront), router, equipment) in product(terms, domain.ROUTERS, ("keep", "add")):
                    with self.subTest(home=home, offer=code, days=days, router=router, equipment=equipment):
                        fields = dict(home=home, usage="basic", router=router, offer=code, equipment=equipment)
                        if days:
                            fields["billing_days"] = days
                        state = domain.apply_changes(domain.initial_state(), fields)
                        result = domain.view(state)
                        quote = result["quote"]
                        own = domain.ROUTERS[router]
                        ports = (own["wan_mbps"], own.get("lan_mbps"))
                        limited = all(ports) and min(ports) < plan["speed_mbps"]
                        buy = equipment == "add" and (router == "NONE" or limited)
                        effective = (1000, 1000) if buy else ports
                        limit = min(plan["speed_mbps"], *effective) if all(effective) else None
                        self.assertEqual(quote["offer_id"], code)
                        self.assertEqual(quote["upfront_rub"], upfront + (3500 if buy else 0))
                        self.assertEqual(quote["payment_days"], days or plan["promo_days"] or 30)
                        self.assertEqual(quote["limit_mbps"], limit)
                        self.assertEqual(result["ready"], router != "NONE" or bool(buy))
