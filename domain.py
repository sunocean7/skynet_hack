"""Offline, versioned fixtures and pure decisions for the SkyNet training demo."""

import json
from pathlib import Path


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


def _available(home, allow_promos):
    return [key for key in HOMES.get(home, {}).get("offers", [])
            if allow_promos or not OFFERS[key]["promo_days"]]


def _start_price(offer):
    payment = offer["activation_rub"] if offer["promo_days"] else offer["recurring_rub"]
    return payment + offer["connection_rub"]


def _ranked_offers(state, allow_promos=True):
    options = _available(state["home"], allow_promos)
    if len(options) <= 1:
        return options
    by_speed = sorted(options, key=lambda code: OFFERS[code]["speed_mbps"])
    basic = min(by_speed, key=lambda code: _start_price(OFFERS[code]))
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
    old["offer"] = _enum(previous, "offer", _available(old["home"], allow_promos))
    result = initial_state()
    for key, allowed in allowed_facts.items():
        result[key] = _enum(changes, key, allowed) or old[key]

    allowed_offers = _available(result["home"], allow_promos)
    requested = _enum(changes, "offer", allowed_offers)
    result["offer"] = requested or old["offer"]
    # Treat a move to a different home as a fresh quote, even if offers overlap.
    if result["home"] != old["home"]:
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
        return "До 250 Мбит/с для повседневных задач и видеозвонков. Оплата за 30 дней."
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


def _wired_performance(speed, wan):
    if wan is None:
        return None, None
    limit = min(speed, wan)
    # 50 decimal GB = 400,000 megabits. Figures are ideal lower bounds.
    return limit, round(400_000 / limit / 60, 1)


def _plan_comparison(state, offers):
    if len(offers) != 2:
        return None
    router = ROUTERS.get(state["router"], {})
    rows = []
    for plan in sorted(offers, key=lambda o: o["speed_mbps"]):
        limit, minutes = _wired_performance(plan["speed_mbps"], _port_limit(router))
        rows.append({"offer_id": plan["id"], "name": plan["name"], "speed_mbps": plan["speed_mbps"],
                     "limit_mbps": limit, "download_minutes": minutes, "recurring_rub": plan["recurring_rub"],
                     "first_payment_rub": _start_price(plan), "promo_days": plan["promo_days"]})
    slow, fast = rows
    equal = None if slow["limit_mbps"] is None else slow["limit_mbps"] == fast["limit_mbps"]
    if equal is None:
        note = "Назовите модель роутера: предел проводного порта и время загрузки пока неизвестны."
    elif equal:
        note = f"С вашим роутером оба тарифа дают один предел по кабелю — {slow['limit_mbps']} Мбит/с."
    else:
        note = "Время для 50 ГБ указано при полной загрузке канала по кабелю. Фактическая скорость по Wi-Fi может быть ниже."
    return {"router_label": router.get("label"), "rows": rows, "equal_limit": equal, "note": note,
            "price_delta_rub": fast["recurring_rub"] - slow["recurring_rub"],
            "upfront_delta_rub": fast["first_payment_rub"] - slow["first_payment_rub"],
            "minutes_saved": round((400_000 / slow["limit_mbps"] - 400_000 / fast["limit_mbps"]) / 60, 1)
            if slow["limit_mbps"] is not None else None}


def _comparison(state, offer):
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
        limit, minutes = _wired_performance(offer["speed_mbps"], _port_limit(router))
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
        "equipment": None, "equipment_label": None, "equipment_rub": None,
        "upfront_rub": None, "wan_mbps": None, "limit_mbps": None, "terms": None,
    }


def view(state: dict, *, allow_promos=True) -> dict:
    """Compute a customer view and an isolated operator receipt using published facts."""
    state = apply_changes(state, {}, allow_promos=allow_promos)
    home = HOMES.get(state["home"], {})
    router = ROUTERS.get(state["router"], {})
    offers = [
        {"id": code, **OFFERS[code], "reason": _reason(code, state["usage"])}
        for code in _ranked_offers(state, allow_promos)
    ]
    selected = _selected_offer(state, allow_promos)
    offer = next((item for item in offers if item["id"] == selected), None)
    comparison = _comparison(state, offer) if offer else []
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
        if offer["promo_days"]:
            terms = CATALOG["promo_terms"]
        elif offer["id"] in ("T400", "T800"):
            terms = CATALOG["higher_connection_terms"]
        else:
            terms = CATALOG["standard_terms"]
        quote.update({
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
    return {
        **state, "offer": selected, "coverage": coverage, "home_label": home.get("label"),
        "coverage_reason": home.get("reason"), "coverage_note": CATALOG["coverage_note"],
        "router_label": router.get("label"), "router_wan_mbps": router.get("wan_mbps"),
        "usage_label": USAGES.get(state["usage"]), "offers": offers,
        "available_offer_ids": _available(state["home"], allow_promos), "comparison": comparison,
        "comparison_note": CATALOG["estimate_note"], "plan_comparison": _plan_comparison(state, offers),
        "quote": quote, "ready": ready,
        "order_kind": quote["kind"] if quote else None, "evidence": evidence,
    }
