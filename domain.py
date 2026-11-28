"""Offline, versioned fixtures and pure decisions for the SkyNet training demo."""

import json
from pathlib import Path
import billing


CATALOG = json.loads(Path(__file__).with_name("catalog.json").read_text(encoding="utf-8"))
HOMES = CATALOG["homes"]
OFFERS = CATALOG["offers"]
ROUTERS = CATALOG["routers"]
USAGES = CATALOG["usages"]
REPLACEMENT = CATALOG["replacement"]


def initial_state() -> dict:
    # A null offer is an automatic recommendation. An explicit choice persists.
    return {"home": None, "router": None, "usage": None, "offer": None, "equipment": "keep"}


def _enum(values, key, choices):
    value = values.get(key)
    return value if isinstance(value, str) and value in choices else None


def _terms(code, days):
    plan = OFFERS[code]
    if days != 30:
        return billing.pass_cost(code, days, plan["connection_rub"])
    return {"payment_days":plan["promo_days"] or 30,
            "prepayment_rub":plan["activation_rub"] if plan["promo_days"] else plan["recurring_rub"],
            "recurring_rub":plan["recurring_rub"], "connection_rub":plan["connection_rub"]}


def _available(home, allow_promos, cap=None, days=30):
    return [key for key in HOMES.get(home, {}).get("offers", [])
            if (not OFFERS[key]["promo_days"] or allow_promos is True
                or isinstance(allow_promos, frozenset) and key in allow_promos)
            and (cost := _terms(key, days)) and (cap is None or cost["recurring_rub"] <= cap)]


def _start_price(offer):
    if "prepayment_rub" in offer:
        return offer["prepayment_rub"] + offer["connection_rub"]
    payment = offer["activation_rub"] if offer["promo_days"] else offer["recurring_rub"]
    return payment + offer["connection_rub"]


def _ranked_offers(state, allow_promos=True):
    days = state.get("billing_days", 30)
    options = _available(state["home"], allow_promos, state.get("monthly_budget_rub"), days)
    if len(options) <= 1:
        return options
    by_speed = sorted(options, key=lambda code: OFFERS[code]["speed_mbps"])
    basic = min(by_speed, key=lambda code: _start_price(_terms(code, days)))
    selected = state["offer"]
    if selected not in options:
        if state["usage"] == "downloads":
            selected = by_speed[-1]
        elif state["usage"] in ("work", "family") and len(by_speed) > 2:
            selected = next((code for code in by_speed if OFFERS[code]["speed_mbps"] >= 400), basic)
        else:
            selected = basic
    alternative = basic if selected != basic else next(code for code in by_speed if code != basic)
    return [selected, alternative]


def _selected_offer(state, allow_promos=True):
    options = _ranked_offers(state, allow_promos)
    if state["offer"] in options:
        return state["offer"]
    if options and state["usage"]:
        return options[0]
    return None


def _upgrade_useful(state, offer_id):
    if not offer_id:
        return False
    if state["router"] == "NONE":
        return True
    wan = _port_limit(ROUTERS.get(state["router"], {}))
    return wan is not None and wan < OFFERS[offer_id]["speed_mbps"]


def apply_changes(state: dict, changes: dict, *, allow_promos=True) -> dict:
    """Accept enumerated facts only. Recompute dependent decisions after a correction."""
    previous = state if isinstance(state, dict) else {}
    changes = changes if isinstance(changes, dict) else {}
    allowed_facts = {"home": HOMES, "router": ROUTERS, "usage": USAGES}
    old = {key: _enum(previous, key, allowed) for key, allowed in allowed_facts.items()}
    prior_cap = previous.get("monthly_budget_rub")
    if type(prior_cap) is int and 0 <= prior_cap <= 999999:
        old["monthly_budget_rub"] = prior_cap
    old_days = previous.get("billing_days", 30)
    if type(old_days) is int and old_days in billing.ADVERTISED_MONTHS and previous.get("offer") in billing.PASS_PRICES:
        old["billing_days"] = old_days
    old["offer"] = _enum(previous, "offer", _available(old["home"], allow_promos, old.get("monthly_budget_rub"), old.get("billing_days",30)))
    result = initial_state()
    cap = changes.get("monthly_budget_rub", old.get("monthly_budget_rub"))
    if type(cap) is int and 0 <= cap <= 999999:
        result["monthly_budget_rub"] = cap
    for key, allowed in allowed_facts.items():
        result[key] = _enum(changes, key, allowed) or old[key]

    if "billing_days" in changes and (type(changes["billing_days"]) is not int or changes["billing_days"] not in billing.TERMS):
        raise billing.SelectionError("Выберите 30, 90, 180 или 365 дней.")
    requested_days = changes.get("billing_days")
    same_home = result["home"] == old["home"]
    same_offer = "offer" not in changes or changes["offer"] == old["offer"]
    cap = result.get("monthly_budget_rub")
    active = changes.get("offer")
    if requested_days is not None and not active and same_home:
        active = _selected_offer(old, allow_promos)
    if requested_days == 30 and OFFERS.get(active, {}).get("promo_days"):
        raise billing.SelectionError("У акции фиксированный срок. Для ежемесячной оплаты выберите обычный Т-тариф.")
    if requested_days in billing.ADVERTISED_MONTHS:
        eligible = _available(result["home"], allow_promos, cap, requested_days)
        if not active and len(eligible) == 1:
            active = eligible[0]
        if not active or active not in eligible:
            raise billing.SelectionError("Для такого абонемента выберите обычный Т-тариф по адресу в пределах указанного бюджета. Акционные предложения имеют собственный срок.")
        result["billing_days"] = requested_days
        result["offer"] = active
    elif requested_days is None and same_home and same_offer and "billing_days" in old:
        if old["offer"] in _available(result["home"], allow_promos, cap, old["billing_days"]):
            result["billing_days"] = old["billing_days"]

    allowed_offers = _available(result["home"], allow_promos, cap, result.get("billing_days",30))
    requested = _enum(changes, "offer", allowed_offers)
    result["offer"] = result["offer"] or requested or _enum(old, "offer", allowed_offers)
    # Treat a move to a different home as a fresh quote, even if offers overlap.
    if not same_home and requested_days not in billing.ADVERTISED_MONTHS:
        result["offer"] = requested

    equipment = _enum(changes, "equipment", ("keep", "add"))
    if equipment is None:
        if (result["home"] == old["home"] and result["router"] == old["router"]
                and _selected_offer(result, allow_promos) == _selected_offer(old, allow_promos)):
            equipment = _enum(previous, "equipment", ("keep", "add"))
    if equipment == "add" and _upgrade_useful(result, _selected_offer(result, allow_promos)):
        result["equipment"] = "add"
    return result


def _reason(offer_id, usage):
    offer = OFFERS[offer_id]
    speed = offer["speed_mbps"]
    if speed >= 400:
        return (f"До {speed} Мбит/с для одновременных звонков и больших загрузок. "
                "Проверьте предел порта своего роутера в сравнении.")
    if speed == 250:
        return "До 250 Мбит/с для повседневных задач и видеозвонков."
    if usage == "family":
        return "Доступный по цене вариант. Несколько человек делят 100 Мбит/с, крупные загрузки во время звонка стоит ограничить."
    if usage == "downloads":
        return "Экономный вариант, если подходит более долгая загрузка или у своего роутера порт на 100 Мбит/с."
    return "До 100 Мбит/с для сайтов, видео и звонков. Сумма за первый период указана в расчёте."


def _port_limit(router):
    wan = router.get("wan_mbps")
    if wan is None:
        return None
    return min(wan, router.get("lan_mbps", wan))


def _wired_performance(speed, wan, terminal_cap=None):
    if wan is None:
        return None, None
    limit = min(speed, wan, terminal_cap or speed)
    # 50 decimal GB = 400,000 megabits. Figures are ideal lower bounds.
    return limit, round(400_000 / limit / 60, 1)


def _plan_comparison(state, offers, terminal_cap=None):
    if len(offers) != 2:
        return None
    router = ROUTERS.get(state["router"], {})
    rows = []
    for plan in sorted(offers, key=lambda o: o["speed_mbps"]):
        limit, minutes = _wired_performance(plan["speed_mbps"], _port_limit(router),
                                            terminal_cap if plan.get("access_technology") == "PON" else None)
        rows.append({"offer_id": plan["id"], "name": plan["name"], "speed_mbps": plan["speed_mbps"],
                     "external_ip_listed": plan["id"] in CATALOG["external_ip_listed"],
                     "limit_mbps": limit, "download_minutes": minutes, "recurring_rub": plan["recurring_rub"],
                     "first_payment_rub": _start_price(plan), "payment_days": plan["payment_days"], "promo_days": plan["promo_days"]})
    slow, fast = rows
    equal = None if slow["limit_mbps"] is None else slow["limit_mbps"] == fast["limit_mbps"]
    if equal is None:
        note = "Назовите модель роутера: предел проводного порта и время загрузки пока неизвестны."
    elif equal:
        note = f"С вашим оборудованием оба тарифа дают один предел по кабелю — {slow['limit_mbps']} Мбит/с."
    else:
        note = "Время для 50 ГБ указано при полной загрузке канала по кабелю. Фактическая скорость по Wi-Fi может быть ниже."
    lower_start_offer = None
    if (equal and state["equipment"] == "keep" and slow["speed_mbps"] < fast["speed_mbps"]
            and slow["first_payment_rub"] < fast["first_payment_rub"]
            and slow["recurring_rub"] <= fast["recurring_rub"]):
        lower_start_offer = slow["offer_id"]
    return {"router_label": router.get("label"), "rows": rows, "equal_limit": equal, "note": note,
            "lower_start_offer": lower_start_offer,
            "price_delta_rub": fast["recurring_rub"] - slow["recurring_rub"],
            "upfront_delta_rub": fast["first_payment_rub"] - slow["first_payment_rub"],
            "minutes_saved": round((400_000 / slow["limit_mbps"] - 400_000 / fast["limit_mbps"]) / 60, 1)
            if slow["limit_mbps"] is not None else None}


def _comparison(state, offer, terminal_cap=None):
    own = ROUTERS.get(state["router"], {})
    replacement_id = REPLACEMENT["router"]
    replacement = ROUTERS[replacement_id]
    scenarios = (
        ("keep", "Пока без оборудования" if state["router"] == "NONE" else "Оставить свой", state["router"], own, 0),
        ("add", "Купить " + replacement["label"], replacement_id, replacement, REPLACEMENT["price_rub"]),
    )
    rows = []
    for equipment, label, router_id, router, price in scenarios:
        wan = router.get("wan_mbps")
        limit, minutes = _wired_performance(offer["speed_mbps"], _port_limit(router),
                                            terminal_cap if offer.get("access_technology") == "PON" else None)
        rows.append({
            "equipment": equipment, "label": label, "router_id": router_id,
            "router_label": router.get("label"), "wan_mbps": wan, "lan_mbps": router.get("lan_mbps"), "wifi": router.get("wifi"), "limit_mbps": limit,
            "plan_mbps": offer["speed_mbps"], "download_minutes": minutes, "equipment_rub": price,
            "selectable": equipment == "keep" or _upgrade_useful(state, offer["id"]),
        })
    return rows


def _base_quote(state, home, offer):
    financial = ("speed_mbps", "recurring_rub", "period_days", "activation_rub",
                 "connection_rub", "promo_days", "media_days", "promo_end", "after_promo")
    return {
        "kind": "connection" if offer else "coverage",
        "home_id": state["home"], "home_label": home["label"], "coverage": home["coverage"],
        "coverage_note": home["reason"], "demo": True, "source_date": CATALOG["checked_at"],
        "offer_id": offer["id"] if offer else None, "offer_label": offer["name"] if offer else None,
        "usage": state["usage"], "usage_label": USAGES.get(state["usage"]),
        "router_id": state["router"], "router_label": ROUTERS.get(state["router"], {}).get("label"),
        **{key: offer[key] if offer else None for key in financial},
        "equipment": None, "equipment_label": None, "equipment_rub": None, "payment_days":None, "prepayment_rub":None,
        "upfront_rub": None, "wan_mbps": None, "limit_mbps": None, "terms": None,
    }


def view(state: dict, *, allow_promos=True, terminal_cap=None) -> dict:
    """Compute a customer view and an isolated operator receipt using published facts."""
    state = apply_changes(state, {}, allow_promos=allow_promos)
    home = HOMES.get(state["home"], {})
    router = ROUTERS.get(state["router"], {})
    days = state.get("billing_days", 30)
    cap = state.get("monthly_budget_rub")
    offers = [
        {"id": code, **OFFERS[code], **_terms(code,days), "reason": _reason(code, state["usage"])}
        for code in _ranked_offers(state, allow_promos)
    ]
    selected = _selected_offer(state, allow_promos)
    offer = next((item for item in offers if item["id"] == selected), None)
    comparison = _comparison(state, offer, terminal_cap) if offer else []
    coverage = home.get("coverage", "pending")
    quote = None
    ready = False
    if coverage in ("unknown", "no_offers"):
        quote = _base_quote(state, home, None)
        quote["coverage_check_reason"] = "address_missing" if coverage == "unknown" else "no_active_offers"
        if coverage == "no_offers":
            quote["address_ref"] = state["home"]
        ready = True
    elif offer:
        quote = _base_quote(state, home, offer)
        selected_gear = next(item for item in comparison if item["equipment"] == state["equipment"])
        if days > 30:
            terms = (f"Абонемент на {days} дней оплачивается целиком при подключении. "
                     "Указанная месячная ставка — эквивалент этого платежа.")
        elif offer["promo_days"]:
            terms = CATALOG["promo_terms"]
        elif offer["id"] in ("T400", "T800"):
            terms = CATALOG["higher_connection_terms"]
        else:
            terms = CATALOG["standard_terms"]
        quote.update({
            "payment_days":offer["payment_days"], "prepayment_rub":offer["prepayment_rub"],
            "equipment": selected_gear["equipment"], "equipment_label": selected_gear["label"],
            "equipment_rub": selected_gear["equipment_rub"], "agreed_router_id": selected_gear["router_id"],
            "agreed_router_label": selected_gear["router_label"], "wan_mbps": selected_gear["wan_mbps"],
            "limit_mbps": selected_gear["limit_mbps"], "download_minutes": selected_gear["download_minutes"],
            "lan_mbps": selected_gear["lan_mbps"], "wifi": selected_gear["wifi"], "speed_test_mbps": None,
            "equipment_requires_review": state["router"] == "UNKNOWN",
            "upfront_rub": _start_price(offer) + selected_gear["equipment_rub"], "terms": terms,
        })
        ready = (state["usage"] is not None and state["router"] is not None
                 and (state["router"] != "NONE" or state["equipment"] == "add"))

    source_ids = [item["id"] for item in offers]
    if state["router"] in CATALOG["sources"]:
        source_ids.append(state["router"])
    if comparison:
        source_ids.extend([REPLACEMENT["router"], "equipment_price"])
    evidence = [
        {**CATALOG["sources"][key], "checked_at": CATALOG["checked_at"]}
        for key in dict.fromkeys(source_ids)
    ]
    if quote:
        quote["evidence"] = [dict(item) for item in evidence]
    budget_note = None
    available = _available(state["home"], allow_promos, cap, days)
    unrestricted = _available(state["home"], allow_promos)
    payment_options = []
    for code in unrestricted:
        if code not in billing.PASS_PRICES:
            continue
        for term in billing.TERMS:
            cost = _terms(code, term)
            payment_options.append({"offer_id":code, "offer_label":OFFERS[code]["name"], **cost,
                                    "upfront_without_equipment_rub":cost["prepayment_rub"] + cost["connection_rub"],
                                    "within_budget":cap is None or cost["recurring_rub"] <= cap,
                                    "selected":code == selected and term == days})
    budget_no_match = cap is not None and bool(unrestricted) and not available
    if cap is not None:
        budget_note = f"Ваш предел — {cap:,} ₽ за 30 дней.".replace(",", " ")
        if budget_no_match:
            low_code = min(unrestricted, key=lambda key: OFFERS[key]["recurring_rub"])
            cheapest = OFFERS[low_code]
            evidence.append({**CATALOG["sources"][low_code], "checked_at":CATALOG["checked_at"]})
            low = f"{cheapest['recurring_rub']:,}".replace(",", " ")
            budget_note += f" При оплате за 30 дней подходящих вариантов по этому адресу нет. Самый доступный — «{cheapest['name']}» за {low} ₽. Можно отдельно сравнить абонементы с предоплатой или изменить предел."
        elif quote and quote.get("kind") == "connection":
            quote["monthly_budget_rub"] = cap
            period = f"{quote['recurring_rub']:,}".replace(",", " ")
            first = f"{quote['upfront_rub']:,}".replace(",", " ")
            budget_note += f" «{quote['offer_label']}» — {period} ₽ в месяц в пересчёте. Платёж при подключении с выбранным оборудованием — {first} ₽."
            if days > 30:
                budget_note += f" В эту сумму входит абонемент на {days} дней."
            if quote["promo_days"]:
                budget_note += f" Эта ставка действует во время акции, {quote['promo_days']} дней. Дальнейшую цену нужно уточнить."
    return {
        **state, "offer": selected, "coverage": coverage, "home_label": home.get("label"),
        "coverage_reason": home.get("reason"), "coverage_note": CATALOG["coverage_note"],
        "router_label": router.get("label"), "router_wan_mbps": router.get("wan_mbps"),
        "usage_label": USAGES.get(state["usage"]), "offers": offers,
        "available_offer_ids": available, "comparison": comparison, "budget_note": budget_note, "budget_no_match": budget_no_match,
        "billing_options":payment_options,
        "comparison_note": CATALOG["estimate_note"], "plan_comparison": _plan_comparison(state, offers, terminal_cap),
        "quote": quote, "ready": ready,
        "order_kind": quote["kind"] if quote else None, "evidence": evidence,
    }
