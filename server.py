"""Local SkyNet demo. Start with python server.py, then open the printed URL."""

import argparse
import copy
import json
import mimetypes
import os
import re
import secrets
import socket
import sqlite3
import threading
import time
from contextlib import closing
from datetime import datetime, timezone
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, unquote, parse_qs

import domain
import knowledge
import budget
import billing
import installation
import language
import casework
import grounding
import self_check
import optics
import order_edits
from site_routes import snapshot_path


ROOT = Path(__file__).resolve().parent
HELLO = "Здравствуйте! Я Sky. Помогу подобрать интернет, проверить ваш роутер и посчитать первый платёж. Что хотите узнать?"
USAGE_QUESTION = "Для чего нужен интернет — для видеозвонков, фильмов, скачивания больших игр или чего-то ещё?"
USAGE_AND_USERS_QUESTION = USAGE_QUESTION + " Сколько человек обычно пользуются интернетом одновременно? Можно просто выбрать сценарий ниже."
CORPUS_QUESTION = "Уточните корпус дома 10 на Учебной — первый или второй? У них разные условия подключения."
FIELDS = {"home", "router", "usage", "equipment", "offer", "billing_days"}


def cash(value):
    return f"{value:,}".replace(",", " ") + " ₽"


def resolve_stated_context(parsed, statement):
    """Keep the selected home and the operator's fixture address consistent."""
    if not statement or parsed["intent"] == "offtopic":
        return
    choices = casework.stated_addresses(statement)
    if choices is None:
        return
    changes = parsed.setdefault("changes", {})
    if not choices:
        changes.pop("home", None)
        if parsed.get("clarify") == "home":
            parsed.pop("clarify")
        return
    if len(choices) > 1:
        changes.pop("home", None)
        parsed["clarify"] = "home"
        return
    fixture = choices[0]
    if (parsed.get("clarify") == "home"
            and re.search(r"\b(?:или|либо|между)\b", statement, re.I)):
        return
    if fixture["ref"] == "DEMO-010":
        if changes.get("home") in ("H1", "H2"):
            return
        parsed["clarify"] = "home"
        return
    known = next((code for code, house in domain.HOMES.items() if house["label"] == fixture["label"]), None)
    changes["home"] = known or "UNKNOWN"
    if parsed.get("clarify") == "home":
        parsed.pop("clarify")


def update_eligibility(context, state, text):
    if not text or "если" in text or "?" in text:
        return
    current = re.search(r"\b(?:я (?:уже (?:ваш |действующий )?|действующий (?:ваш )?|ваш )(?:абонент|клиент)|мы уже (?:ваши |действующие )?(?:абоненты|клиенты))\b", text)
    uses_service = re.search(r"(?<!не )\b(?:пользуюсь|пользуемся)\s+(?:уже\s+)?(?:вашим(?:и)?|вашей)\s+"
                             r"(?:домашним\s+)?(?:интернет\w*|сетью|услуг\w*|связью)\b", text)
    pays_for_service = any(
        re.search(r"\b(?:я|мы)\s+(?:уже\s+|сейчас\s+|каждый месяц\s+)?(?:оплачиваю|оплачиваем|плачу|платим)\b", clause)
        and re.search(r"\b(?:skynet|скай\s?н[еэ]т|ваш\w*)\b", clause)
        and re.search(r"\b(?:интернет\w*|тариф\w*|услуг\w*|связь)\b", clause)
        and not re.search(r"\b(?:за (?:маму|папу|бабушку|родителей|друга)|у родителей|в гостях)\b", clause)
        for clause in language.usage_statements(text)
    )
    connected = any(
        re.search(r"\b(?:я|мы)\s+(?:уже\s+|давно\s+|сейчас\s+)?подключен(?:а|ы)?\s+к\s+", clause)
        and re.search(r"\b(?:skynet|скай\s?н[еэ]т|ваш\w*)\b", clause)
        and re.search(r"\b(?:интернет\w*|сет\w*|услуг\w*)\b", clause)
        for clause in language.usage_statements(text)
    )
    if current or uses_service or pays_for_service or connected:
        context["existing_customer"] = True
    elif re.search(r"\b(?:я новый (?:абонент|клиент)|мы новые (?:абоненты|клиенты))\b", text):
        context.pop("existing_customer", None)
    home = state.get("home") or "unspecified"
    used = set(context.get("previously_connected", []))
    if home != "unspecified" and "unspecified" in used:
        used.remove("unspecified")
        used.add(home)
    if re.search(r"\bквартир\w* (?:раньше |уже )?(?:была |был )?подключена\b", text):
        used.add(home)
    elif re.search(r"\bквартир\w* (?:раньше |еще )?не (?:была подключена|подключал\w*)\b", text):
        used.discard(home)
    if used:
        context["previously_connected"] = sorted(used)
    else:
        context.pop("previously_connected", None)


def promotion_policy(state, context):
    if context.get("existing_customer") or state.get("home") in context.get("previously_connected", []):
        return False
    day = context.get("installation_window")
    if day and day != installation.UNCONFIRMED:
        return frozenset(key for key, plan in domain.OFFERS.items() if plan["promo_days"] and installation.eligible(day, plan))
    return True


def enrich_view(state, context, pending):
    home_id = state.get("home")
    allow_promos = promotion_policy(state, context)
    terminal = context.get("optical_terminal")
    view = domain.view(state, allow_promos=allow_promos, terminal_cap=optics.port_cap(terminal))
    window = context.get("installation_window")
    if window == installation.UNCONFIRMED:
        view["ready"] = False
        view["schedule_note"] = "На какое число планируете подключение? Уточню, будет ли действовать акция, прежде чем оформлять заявку."
    elif window:
        label = installation.label(window)
        view["requested_connection_window"] = window
        view["schedule_note"] = f"Запрошенная дата подключения — {label}." if len(window) == 10 else f"Запрошенный месяц подключения — {label}."
        expired = [k for k in domain.HOMES.get(home_id, {}).get("offers", []) if not installation.eligible(window, domain.OFFERS[k])]
        if expired:
            view["schedule_note"] += " Ноябрьская акция не действует на этот срок. Обычные условия зависят от выбранного дома."
            view["evidence"].append({**domain.CATALOG["sources"][expired[0]], "checked_at":domain.CATALOG["checked_at"]})
        if view.get("quote"):
            view["quote"]["requested_connection_window"] = window
    if home_id and os.environ.get("SKYNET_COVERAGE_STATUS") == "unavailable":
        # A failed directory lookup is never evidence that a home has no coverage.
        if home_id == "UNKNOWN" and context.get("address_label"):
            view["home_label"] = context["address_label"]
        view["requested_offer_label"] = domain.OFFERS.get(state.get("offer"), {}).get("name")
        view.update(coverage="unavailable", coverage_reason="Справочник покрытия временно недоступен. Выбранные условия сохранены. Можно передать их специалисту для проверки адреса.",
                    offers=[], available_offer_ids=[], offer=None, comparison=[], plan_comparison=None, quote=None,
                    ready=False, order_kind=None, evidence=[], budget_no_match=False, budget_note=None, billing_options=[])
    household = context.get("household", {})
    parts = []
    for key, label in [("people", "Человек дома"), ("simultaneous_users", "Одновременно в сети"),
                       ("simultaneous_calls", "Одновременных звонков")]:
        if type(household.get(key)) is int:
            parts.append(f"{label} — {household[key]}")
    if household.get("downloads"):
        parts.append("большие загрузки")
    household_label = " · ".join(parts)
    view["household"] = household_label
    if view.get("quote") and household_label:
        view["quote"]["household"] = household_label
    if view.get("quote"):
        view["quote"]["contact_ref"] = casework.GUEST["contact_ref"]
    if view["coverage"] == "unknown":
        if context.get("address_ref") and (context.get("address_label") or context["address_ref"] == "DEMO-099"):
            view["home_label"] = view["quote"]["home_label"] = context.get("address_label", "Учебная, 99")
            view["quote"]["address_ref"] = context["address_ref"]
        else:
            view["ready"] = False
    if view["coverage"] != "unavailable" and allow_promos is False and any(domain.OFFERS[code]["promo_days"] for code in domain.HOMES.get(home_id, {}).get("offers", [])):
        has_standard = any(not domain.OFFERS[key]["promo_days"] for key in domain.HOMES.get(home_id, {}).get("offers", []))
        view["eligibility_note"] = ("Для указанного случая доступны обычные условия. Адресные акции исключены." if has_standard else
                                    "У акций этого учебного дома есть условие первого подключения. Обычный тариф по этому адресу должен подтвердить оператор.")
    if pending:
        view["ready"] = False
        outstanding = next((key for key in pending if key in order_edits.QUESTIONS), None)
        if outstanding:
            view["review_question"] = order_edits.QUESTIONS[outstanding]
    fee_cap = context.get("connection_fee_cap_rub")
    if type(fee_cap) is int:
        fee = (view.get("quote") or {}).get("connection_rub")
        if type(fee) is not int or fee > fee_cap:
            view["ready"] = False
            if type(fee) is int:
                warning = (f"Разовая плата за подключение — {cash(fee)}. Ваш предел — {cash(fee_cap)}. Можно выбрать другой тариф. "
                           "Если готовы оплатить подключение по указанной цене, напишите об этом.")
            else:
                warning = f"Стоимость монтажа ещё уточняется. Ваш предел — {cash(fee_cap)}. Оператор может проверить разовую оплату."
            view["connection_fee_warning"] = warning
            view.setdefault("review_question", view["connection_fee_warning"])
    optics.describe(view, domain.HOMES.get(home_id, {}), domain.OFFERS.get(view.get("offer"), {}),
                    context.get("optical_terminal"))
    return view


def action_text(changes, view):
    labels = {"home": view.get("home_label"), "router": view.get("router_label"),
              "usage": view.get("usage_label"), "offer": domain.OFFERS.get(changes.get("offer"), {}).get("name"),
              "equipment": {"keep": "Оставить свой роутер", "add": "Купить новый роутер"}.get(changes.get("equipment")),
              "billing_days": f"Оплата за {changes.get('billing_days')} дней"}
    return ". ".join(str(labels[key]) for key in changes if labels.get(key))


def summarize_change(before, after):
    items = []
    for key, label in [("home_label", "Адрес"), ("router_label", "Роутер"), ("usage_label", "Сценарий")]:
        if before.get(key) and before.get(key) != after.get(key):
            items.append(f"{label} · {before[key]} → {after.get(key) or 'уточняется'}")
    old, new = before.get("quote"), after.get("quote")
    if old and new:
        if (old.get("equipment") == "add" and new.get("equipment") == "keep"
                and old.get("router_id") != new.get("router_id") and new.get("limit_mbps")
                and new["limit_mbps"] >= new["speed_mbps"] and before["ready"] and after["ready"]
                and all(old.get(k) == new.get(k) for k in ("home_id", "offer_id", "payment_days"))
                and old["upfront_rub"] - new["upfront_rub"] == old["equipment_rub"] > 0):
            items.insert(0, f"Ваш роутер подходит. Покупка за {cash(old['equipment_rub'])} больше не нужна. "
                         f"Первый платёж: {cash(old['upfront_rub'])} → {cash(new['upfront_rub'])}.")
        if old.get("offer_id") != new.get("offer_id"):
            items.append(f"Тариф · {old.get('offer_label')} → {new.get('offer_label')}")
        if old.get("payment_days") and new.get("payment_days") and old["payment_days"] != new["payment_days"]:
            items.append(f"Срок оплаты · {old['payment_days']} дней → {new['payment_days']} дней")
        for key, label in [("equipment_rub", "Оборудование"), ("activation_rub", "Активация"), ("recurring_rub", "За 30 дней")]:
            a, b = old.get(key), new.get(key)
            if isinstance(a, int) and isinstance(b, int) and a != b:
                items.append(f"{label} · {cash(a)} → {cash(b)}")
    elif old and not new:
        items.append("Предыдущий расчёт снят. Для этого адреса требуется новая проверка.")
    return items


def reply(parsed, view, *, ask_user_count=False, question=""):
    intent, topic, clarify = (parsed.get(key) for key in ("intent", "topic", "clarify"))
    quote = view.get("quote") or {}
    if intent == "hold":
        if (topic == "price" or knowledge.asks_first_payment(question)) and isinstance(quote.get("upfront_rub"), int):
            if view.get("optical_terminal") == "missing":
                return f"По выбранному комплекту — {cash(quote['upfront_rub'])}. Стоимость оптического терминала ещё не известна, поэтому точный первый платёж уточнит специалист. Заявку не отправляю."
            return f"Первый платёж за выбранные условия — {cash(quote['upfront_rub'])}. Заявку не отправляю."
        if topic == "browsing":
            return "Конечно. Посмотрите в своём темпе. Если понадобится объяснить цену или проверить роутер, я здесь."
        if quote and parsed.get("changes"):
            return f"В подборе «{quote['offer_label']}», первый платёж — {cash(quote['upfront_rub'])}. Заявку не отправляю."
        return "Хорошо, приостановил оформление. Ваши уточнения остались в расчёте. Чтобы передать его оператору, потребуется ваше подтверждение."
    if view.get("optical_terminal") == "missing" and intent == "submit":
        return optics.MISSING_NOTE
    if intent == "offtopic":
        return "Я помогаю с домашним интернетом SkyNet. Могу проверить учебный адрес, сравнить тарифы или прочитать модель роутера."
    if clarify == "home":
        return CORPUS_QUESTION if parsed.get("house_ten") else "Напишите учебную улицу, номер дома и корпус. Тогда я проверю именно ваш вариант."
    if clarify == "router" or (topic == "router" and view.get("router") in (None, "UNKNOWN")):
        return "Нужна строка Model («Модель»), например Archer C54. Серийный номер и пароль Wi-Fi не нужны. Можно ввести модель вручную или выбрать фото в разделе «Прочитать наклейку»."
    if view.get("budget_note") and (view.get("budget_no_match") or parsed.get("budget_requested")):
        return view["budget_note"]
    if view.get("eligibility_note") and not view.get("offers"):
        return view["eligibility_note"]
    if intent == "submit":
        if view.get("ready"):
            return "Проверьте итог на карточке и нажмите кнопку подтверждения. Тогда оператор получит одну демо-заявку с указанными условиями."
        return "Для оформления нужно уточнить данные в карточке. Начнём с учебного адреса, затем проверим тариф и оборудование."
    if topic == "discount":
        return "Доступность скидки зависит от условий конкретной акции. Для спорного сочетания скидок предложу проверку у оператора. Подтверждённые условия тарифа указаны в источниках на карточке."
    coverage = view.get("coverage")
    if coverage in ("unavailable", "no_offers"):
        return view["coverage_reason"]
    if coverage == "unknown":
        if not view.get("ready"):
            return "Этого адреса нет в учебной базе. Для демонстрации передачи адреса выберите «Учебная, 99» в списке. Оператор получит этот учебный адрес и идентификатор проверки."
        return "Для этого дома в учебном справочнике нет подтверждения. Могу передать оператору запрос на проверку покрытия. Посмотрите карточку и подтвердите отправку, если это подходит."
    if coverage == "business":
        return "В справочнике этот адрес относится к деловому объекту. Домашние тарифы здесь недоступны для расчёта. Посмотрите предложенный следующий шаг в карточке."
    if coverage == "pending":
        return "Для проверки нужен учебный адрес. Выберите Учебную, дом 10, корпус 1 или 2. Доступность определяет конкретный дом."
    if (intent == "update" and topic in ("general", "router") and parsed.get("changes", {}).get("equipment") == "keep"
            and quote.get("equipment_rub") == 0 and isinstance(quote.get("upfront_rub"), int)
            and view.get("optical_terminal") != "missing"):
        text = f"В расчёте «{quote['offer_label']}» со своим роутером. Оборудование — 0 ₽, при подключении — {cash(quote['upfront_rub'])}."
        if quote.get("limit_mbps"):
            text += f" С этим роутером по кабелю — до {quote['limit_mbps']} Мбит/с."
        return text
    if topic in ("comparison", "router"):
        choices = [c for c in view.get("comparison", []) if c.get("limit_mbps")]
        if choices:
            variants = " · ".join(f"{c['label']}: до {c['limit_mbps']} Мбит/с" for c in choices)
            return f"{variants}. Это верхняя граница по тарифу и портам. На скорость по Wi-Fi влияют также расстояние до роутера и устройство."
    if topic in ("budget", "price") and quote:
        return (f"{quote.get('offer_label')}: {cash(quote['recurring_rub'])} за {quote.get('period_days', 30)} дней в пересчёте. "
                f"Сумму для активации и разовые расходы показываю отдельно в карточке.")
    if not view.get("usage"):
        if ask_user_count:
            return USAGE_AND_USERS_QUESTION
        users = (parsed.get("household") or {}).get("simultaneous_users")
        if users:
            return f"Понял, одновременно в сети — {users}. " + USAGE_QUESTION
        return USAGE_QUESTION
    if view.get("router") == "UNKNOWN":
        return ("По возрасту и мигающим лампочкам определить скорость нельзя. "
                "Если коробка сохранилась, на ней тоже бывает название модели. "
                "Можно оставить свой роутер: в заявке отмечу, что специалисту нужно проверить оборудование. "
                "Покупать замену сейчас необязательно.")
    if not view.get("router"):
        return "Учёл ваш сценарий. Как называется домашний роутер? Модель обычно написана на наклейке снизу. Можно прислать её в поле для локального распознавания."
    if quote:
        return f"Пересчитал условия. В карточке сейчас «{quote['offer_label']}», {quote.get('equipment_label') or 'выбранное оборудование'}. Можно изменить любой выбор и сравнить результат."
    return "Выберите подходящий вариант в расчёте. Если измените адрес или роутер, я проверю условия снова."


class Problem(Exception):
    def __init__(self, status, message):
        self.status, self.message = status, message
        super().__init__(message)


class Desk:
    def __init__(self, path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.chats = {}
        with closing(self.connect()) as db:
            db.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS sessions (
                    sid TEXT PRIMARY KEY, rev INTEGER NOT NULL, state TEXT NOT NULL,
                    pending TEXT NOT NULL DEFAULT '[]', journey INTEGER NOT NULL DEFAULT 0, context TEXT NOT NULL DEFAULT '{}');
                CREATE TABLE IF NOT EXISTS orders (
                    id TEXT PRIMARY KEY, sid TEXT NOT NULL, rev INTEGER NOT NULL,
                    kind TEXT NOT NULL, snapshot TEXT NOT NULL, created_at TEXT NOT NULL,
                    UNIQUE(sid, rev));
                CREATE TABLE IF NOT EXISTS journeys (
                    sid TEXT NOT NULL, journey INTEGER NOT NULL, quoted INTEGER NOT NULL DEFAULT 0,
                    ready INTEGER NOT NULL DEFAULT 0, connections INTEGER NOT NULL DEFAULT 0,
                    coverage_requests INTEGER NOT NULL DEFAULT 0, corrected INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY(sid,journey));
            """)
            cols = {row["name"] for row in db.execute("PRAGMA table_info(sessions)")}
            if "pending" not in cols:
                db.execute("ALTER TABLE sessions ADD COLUMN pending TEXT NOT NULL DEFAULT '[]'")
            if "journey" not in cols:
                db.execute("ALTER TABLE sessions ADD COLUMN journey INTEGER NOT NULL DEFAULT 0")
            if "context" not in cols:
                db.execute("ALTER TABLE sessions ADD COLUMN context TEXT NOT NULL DEFAULT '{}'")
            casework.install(db)
            db.commit()

    def connect(self):
        db = sqlite3.connect(self.path, timeout=8)
        db.row_factory = sqlite3.Row
        return db

    def session_key(self, existing):
        with self.lock, closing(self.connect()) as db:
            if existing and len(existing) == 43 and db.execute("SELECT 1 FROM sessions WHERE sid=?", (existing,)).fetchone():
                return existing
            sid = secrets.token_urlsafe(32)
            db.execute("INSERT INTO sessions(sid,rev,state) VALUES(?,?,?)", (sid, 0, json.dumps(domain.initial_state())))
            db.commit()
            return sid

    def chat(self, sid):
        now = time.monotonic()
        if len(self.chats) > 250:
            for stale in sorted(self.chats, key=lambda k: self.chats[k]["seen"])[:50]:
                self.chats.pop(stale, None)
        chat = self.chats.setdefault(sid, {"messages": [{"role": "assistant", "text": HELLO}],
                                           "mode": "rules", "changes": [], "seen": now})
        chat["seen"] = now
        return chat

    @staticmethod
    def append(chat, role, text, sources=None, trace=None, handoff_reason=None):
        message = {"role": role, "text": text}
        if sources:
            message["sources"] = sources
        if trace:
            message["trace"] = trace
        if handoff_reason:
            message["handoff_reason"] = handoff_reason
        chat["messages"].append(message)
        del chat["messages"][:-32]

    @staticmethod
    def order(row):
        return {"id": row["id"], "revision": row["rev"], "kind": row["kind"],
                "status": row["status"], "status_label": casework.STATUSES[row["status"]],
                "outcome": row["outcome"], "outcome_label": casework.OUTCOMES.get(row["outcome"]),
                "quote": json.loads(row["snapshot"]), "created_at": row["created_at"]} if row else None

    ORDER_ROWS = """SELECT o.*, coalesce(s.status, 'received') AS status, r.outcome
                    FROM orders AS o LEFT JOIN ticket_status AS s ON s.sid=o.sid AND s.ref=o.id
                    LEFT JOIN consultation_results AS r ON r.sid=o.sid AND r.ref=o.id
                    WHERE o.sid=?"""

    def read(self, sid):
        with self.lock, closing(self.connect()) as db:
            row = db.execute("SELECT * FROM sessions WHERE sid=?", (sid,)).fetchone()
            state = json.loads(row["state"])
            order = self.order(db.execute(self.ORDER_ROWS + " AND o.rev=?", (sid, row["rev"])).fetchone())
            chat = self.chat(sid)
            pending = json.loads(row["pending"])
            view = enrich_view(state, json.loads(row["context"]), pending)
            view["open_consultations"] = casework.open_consultations(db, sid)
            return {"revision": row["rev"], "state": state, "view": view, "pending_clarification": next(iter(pending), None),
                    "messages": copy.deepcopy(chat["messages"]), "order": order,
                    "mode": chat["mode"], "change_summary": list(chat["changes"])}

    def orders(self, sid):
        with closing(self.connect()) as db:
            rows = db.execute(self.ORDER_ROWS + " ORDER BY o.rowid DESC", (sid,))
            return {"orders": [self.order(row) for row in rows]}

    def compare_home(self, sid, alternative):
        if alternative not in domain.HOMES:
            raise Problem(400, "Выберите учебный дом.")
        with self.lock, closing(self.connect()) as db:
            row = db.execute("SELECT * FROM sessions WHERE sid=?", (sid,)).fetchone()
            state, context = json.loads(row["state"]), json.loads(row["context"])
            if not state.get("home"):
                raise Problem(422, "Сначала выберите исходный адрес.")
            def summary(view):
                quote = view.get("quote") or {}
                return {"id":view["home"], "address":view["home_label"], "coverage":view["coverage"],
                        "offers":[item["name"] for item in view["offers"]], "selected":quote.get("offer_label"),
                        "first":None if view.get("optical_terminal") == "missing" else quote.get("upfront_rub"),
                        "per_30_days":quote.get("recurring_rub"),
                        "promo_days":quote.get("promo_days"), "limit":quote.get("limit_mbps")}
            current = summary(enrich_view(state, context, json.loads(row["pending"])))
            next_context = dict(context)
            if state.get("home") != alternative:
                next_context.pop("address_label", None)
                next_context.pop("address_ref", None)
                next_context.pop("optical_terminal", None)
            if alternative == "UNKNOWN":
                next_context.update(address_ref="DEMO-099", address_label="Учебная, 99")
            preview = summary(enrich_view(domain.apply_changes(state, {"home":alternative}), next_context, []))
            return {"revision":row["rev"], "current":current, "alternative":preview}

    def tickets(self, sid):
        with closing(self.connect()) as db:
            return {"tickets": casework.list_tickets(db, sid)}

    def set_status(self, sid, data):
        ref, status = data.get("id"), data.get("status")
        outcome = data.get("outcome")
        if outcome is not None and (not isinstance(outcome, str) or outcome not in casework.OUTCOMES):
            raise Problem(400, "Выберите результат разбора заявки.")
        if not isinstance(ref, str) or not isinstance(status, str) or status not in casework.STATUSES:
            raise Problem(400, "Проверьте номер и статус обращения.")
        with self.lock, closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            code = casework.change_status(db, sid, ref, status, outcome)
            if code != 200:
                raise Problem(code, "Обновите очередь и проверьте текущий статус.")
        return self.tickets(sid)

    def metrics(self):
        with closing(self.connect()) as db:
            row = db.execute("""SELECT count(*) AS started, sum(quoted) AS quoted, sum(ready) AS ready,
                                sum(connections) AS connections, sum(coverage_requests) AS coverage_requests,
                                sum(corrected) AS corrected FROM journeys""").fetchone()
            return {key: value or 0 for key, value in dict(row).items()}

    @staticmethod
    def record_journey(db, sid, journey, *, quoted=False, ready=False, corrected=False):
        db.execute("""INSERT INTO journeys(sid,journey,quoted,ready,corrected) VALUES(?,?,?,?,?)
            ON CONFLICT(sid,journey) DO UPDATE SET quoted=max(quoted,excluded.quoted),
                ready=max(ready,excluded.ready), corrected=max(corrected,excluded.corrected)
            WHERE excluded.quoted>quoted OR excluded.ready>ready OR excluded.corrected>corrected""",
            (sid, journey, int(quoted), int(ready), int(corrected)))

    @staticmethod
    def check_revision(rev, current):
        if type(rev) is not int or rev < 0:
            raise Problem(400, "Передайте номер версии расчёта.")
        if rev != current:
            raise Problem(409, "Расчёт изменился. Проверьте свежую версию.")

    def mutate(self, sid, operation, body, *, support_hint=None, cloud_hint=None):
        current = self.read(sid)
        rev = current["revision"]
        if operation != "reset" or "revision" in body:
            self.check_revision(body.get("revision"), rev)
        text, parsed, cited, asserted, address_fixture = "", {}, None, None, None
        terminal_report = handoff_receipt = None
        requested_edits, retained_fields = set(), set()
        if operation == "message":
            text = body.get("text")
            if not isinstance(text, str) or not 0 < len(text.strip()) <= 1200:
                raise Problem(400, "Введите от 1 до 1200 символов.")
            text = text.strip()
            asserted = language.assertion_part(text)
            requested_edits, retained_fields = order_edits.instructions(text if asserted is None else asserted)
            if not current["view"].get("quote"):
                # An add-on can be a prerequisite from the visitor's very first message.
                requested_edits.intersection_update(("extras", "tv"))
            with self.lock:
                chat = self.chat(sid)
                support = casework.support_reply(text, chat["messages"][-1], current["view"]["open_consultations"])
                if support and not requested_edits:
                    message, answer, offer, mode = support
                    chat.pop("regional_reference", None)
                    chat["mode"] = "rules"
                    self.append(chat, "user", message)
                    self.append(chat, "assistant", answer, trace={"mode": mode}, handoff_reason=offer)
                    return self.read(sid)
                regional = knowledge.regional_reference(text, chat.get("regional_reference"))
                if regional and not requested_edits:
                    with closing(self.connect()) as db, db:
                        db.execute("BEGIN IMMEDIATE")
                        row = db.execute("SELECT rev,journey FROM sessions WHERE sid=?", (sid,)).fetchone()
                        self.check_revision(rev, row["rev"])
                        self.record_journey(db, sid, row["journey"])
                    reference, chat["regional_reference"] = regional
                    chat["mode"] = "catalog"
                    self.append(chat, "user", text)
                    self.append(chat, "assistant", reference["text"], reference["sources"],
                                {"mode": "catalog", "source_date": domain.CATALOG["checked_at"]})
                    return self.read(sid)
                chat.pop("regional_reference", None)
            if casework.status_query(text) and not requested_edits:
                with self.lock, closing(self.connect()) as db:
                    chat = self.chat(sid)
                    self.append(chat, "user", text)
                    self.append(chat, "assistant", casework.status_answer(db, sid, text), trace={"mode":"ticket-status"})
                return self.read(sid)
            cited = knowledge.answer_question(text, current["state"], current["view"])
            if cited is None and "?" in text:
                # A trailing instruction about the order should not swallow
                # the separate product question earlier in the same turn.
                for question in re.findall(r"[^.?!;]+\?", text):
                    cited = knowledge.answer_question(question.strip(), current["state"], current["view"])
                    if cited:
                        break
            terminal_report = optics.customer_status(text, bool(current["view"].get("optical_terminal")))
            if cited and cited["topic"] == "optical_link" and asserted is None and not terminal_report:
                asserted = ""
            # Verified catalogue questions change no fields. A model round trip
            # cannot improve the price or port value and delays the answer.
            asked_count = current["messages"][-1]["text"] == USAGE_AND_USERS_QUESTION
            short_count = language.concurrent_users_answer(text) if asked_count else None
            asked_corpus = current["pending_clarification"] == "home" and current["messages"][-1]["text"] == CORPUS_QUESTION
            chosen_home = language.corpus_answer(text) if asked_corpus else None
            if chosen_home:
                parsed = {"changes": {"home": chosen_home}, "intent": "update", "topic": "coverage", "engine": "rules"}
            elif short_count is not None:
                parsed = {"changes": {}, "intent": "update", "topic": "usage", "engine": "rules",
                          "household": {"simultaneous_users": short_count}}
            else:
                catalog_lookup = cited and (asserted == "" or cited["topic"] == "lowest_payment")
                if asserted or catalog_lookup:
                    parsed = language.interpret_facts(text, current["state"])
                elif cloud_hint is not None:
                    parsed = language.interpret(text, current["state"], cloud_hint=cloud_hint)
                else:
                    parsed = language.interpret(text, current["state"])
            operator_request = casework.requested_operator(text)
            if operator_request is False:
                parsed.pop("handoff", None)
            elif re.search(r"(?<!не )\b(?:хочу уйти|хочу отключиться|хочу расторгнуть|перехожу к другому провайдеру)\b", text, re.I):
                parsed["handoff"] = "account"
            elif operator_request:
                parsed["handoff"] = casework.suggested_reason(current["view"], text)
            if parsed["intent"] not in ("submit", "hold") and (cited or grounding.question_only(text)):
                cited = grounding.grounded_reply(text, current["state"], current["view"], cited)
            if asserted is not None and parsed["intent"] != "offtopic":
                # Classify only what the visitor actually asserted. A label from
                # the adjacent question cannot add a different household need.
                facts = language.interpret(asserted, current["state"]) if asserted else {}
                if facts:
                    parsed["engine"] = facts["engine"]
                changes = dict(facts.get("changes") or {})
                if (not current["state"].get("home") and parsed.get("changes", {}).get("home") and
                        re.search(r"подключ|покрыти|адрес", text, re.I) and "если" not in text.casefold()):
                    changes["home"] = parsed["changes"]["home"]
                parsed["changes"] = changes
                parsed["household"] = facts.get("household", {})
                parsed["clarify"] = facts.get("clarify") or (parsed.get("clarify") if not cited else None)
                if not changes and parsed.get("intent") == "update":
                    parsed["intent"] = "ask"
            if asked_count and parsed.get("changes", {}).get("usage") and parsed["intent"] == "update":
                # A guest can answer both parts together: «Двое, смотрим фильмы».
                statement = text if asserted is None else asserted
                counts = {n for part in re.split(r"[,;.!]", statement)
                          if (n := language.concurrent_users_answer(part)) is not None}
                if len(counts) == 1:
                    parsed.setdefault("household", {}).setdefault("simultaneous_users", counts.pop())
            resolve_stated_context(parsed, asserted if asserted is not None else text)
            if parsed.get("clarify") == "home":
                address = casework.address_in_message(text)
                parsed["house_ten"] = (address.get("ref", "").split("-K")[0] == "DEMO-010" if address
                                       else current["state"].get("home") in ("H1", "H2"))
            statement = text if asserted is None else asserted
            scheduling_context = bool(current["view"].get("schedule_note"))
            date_request = installation.requested(text, domain.CATALOG["checked_at"], scheduling_context)
            if date_request and not re.search(language.OFF_TOPIC, text, re.I):
                date_assertion = installation.requested(statement, domain.CATALOG["checked_at"], True)
                if date_assertion and not re.search(r"\b(?:если|допустим|гипотетически)\b", statement, re.I):
                    parsed["installation_window"] = date_assertion
                else:
                    parsed["schedule_preview"] = date_request
            if parsed["intent"] not in ("offtopic", "hold"):
                term = billing.requested_term(statement)
                if term:
                    parsed.setdefault("changes", {})["billing_days"] = term
                    parsed["intent"] = "update"
                elif asserted is not None and not cited and billing.mentioned_term(text.casefold()) and re.search(r"\bесли\b|абонемент", text, re.I):
                    parsed["term_preview"] = billing.mentioned_term(text.casefold())
                limit = budget.parse(text)
                if limit:
                    if budget.parse(statement) and not budget.HYPOTHESIS.search(statement):
                        parsed.setdefault("changes", {}).update(limit)
                        parsed["budget_requested"] = True
                        parsed["intent"] = "update"
                    else:
                        parsed["budget_preview"] = limit
            if (support_hint and not cited and parsed["intent"] in ("ask", "help", "update")
                    and parsed.get("changes") in ({}, {"router": "UNKNOWN"})
                    and not parsed.get("handoff") and not parsed.get("household") and grounding.question_only(text)):
                cited = grounding.related_material(support_hint)
        elif operation == "action":
            changes = body.get("changes")
            if "address_fixture" in body:
                data = body["address_fixture"]
                if (not isinstance(data, dict) or set(data) - {"street","number","corpus"} or
                        not isinstance(changes, dict) or changes.get("home") != "UNKNOWN"):
                    raise Problem(400, "Нужен адрес учебного справочника.")
                address_fixture = casework.synthetic_address(data.get("street"), data.get("number"), data.get("corpus"))
                if not address_fixture:
                    raise Problem(400, "Проверьте учебную улицу, номер дома и корпус.")
                known = next((key for key, meta in domain.HOMES.items() if meta["label"] == address_fixture["label"]), None)
                if known:
                    changes = {**changes, "home": known}
                if data.get("street") == "Учебная" and data.get("number") == 10 and data.get("corpus") is None:
                    raise Problem(422, "У дома 10 несколько корпусов. Укажите корпус.")
            choices = {**language.FIELDS, "home": domain.HOMES, "offer": domain.OFFERS}
            if (not isinstance(changes, dict) or not changes or not set(changes) <= FIELDS
                    or any(not isinstance(value, str) or value not in choices[key] for key, value in changes.items() if key != "billing_days")
                    or ("billing_days" in changes and (type(changes["billing_days"]) is not int or changes["billing_days"] not in billing.TERMS))):
                raise Problem(400, "Эта комбинация полей и значений недоступна.")
            parsed = {"changes": changes, "intent": "update", "topic": "general"}
        with self.lock, closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT * FROM sessions WHERE sid=?", (sid,)).fetchone()
            self.check_revision(rev, row["rev"])
            state = json.loads(row["state"])
            pending = json.loads(row["pending"])
            context = json.loads(row["context"])
            journey = row["journey"]
            chat = self.chat(sid)
            if operation != "message":
                chat.pop("regional_reference", None)
            if operation == "reset":
                db.execute("UPDATE sessions SET state=?,rev=rev+1,journey=journey+1,pending='[]',context='{}' WHERE sid=?",
                           (json.dumps(domain.initial_state()), sid))
                self.chats.pop(sid, None)
            elif operation == "confirm":
                existing = db.execute("SELECT id FROM orders WHERE sid=? AND rev=?", (sid, rev)).fetchone()
                if not existing:
                    view = enrich_view(state, context, pending)
                    if view["coverage"] == "unavailable":
                        raise Problem(503, view["coverage_reason"])
                    if view.get("optical_terminal") == "missing":
                        raise Problem(422, optics.MISSING_NOTE)
                    if pending or not view.get("ready") or view.get("order_kind") not in ("connection", "coverage"):
                        raise Problem(422, "Расчёт ещё не готов к отправке.")
                    quote = view.get("quote")
                    if not quote:
                        raise Problem(422, "Нет подтверждённого расчёта.")
                    receipt = "SK-" + secrets.token_hex(4).upper()
                    if view["order_kind"] == "coverage":
                        quote = {**quote, "next_step": casework.next_step(view, "coverage")}
                    stamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
                    db.execute("INSERT INTO orders VALUES(?,?,?,?,?,?)",
                               (receipt, sid, rev, view["order_kind"], json.dumps(quote, ensure_ascii=False), stamp))
                    db.execute("""UPDATE journeys SET connections=max(connections,?),
                                  coverage_requests=max(coverage_requests,?) WHERE sid=? AND journey=?""",
                               (int(view["order_kind"] == "connection"), int(view["order_kind"] == "coverage"), sid, journey))
                    self.append(chat, "assistant", f"Демо-заявка {receipt} принята. Эту версию можно открыть в локальной очереди оператора.")
            elif operation == "handoff":
                reason = body.get("reason")
                if not isinstance(reason, str) or reason not in casework.REASONS:
                    raise Problem(400, "Выберите тему обращения.")
                view = enrich_view(state, context, pending)
                ref, change = casework.handoff(db, sid, rev, view, reason)
                status_row = db.execute("SELECT status FROM ticket_status WHERE sid=? AND ref=?", (sid, ref)).fetchone()
                status = status_row["status"] if status_row else "received"
                handoff_receipt = {"id": ref, "reason": reason, "status": status, "status_label": casework.STATUSES[status]}
                if change == "created":
                    if reason in casework.BILLING_ISSUES or reason == "service_outage":
                        mode = "ticket-status" if reason == "service_outage" else "billing-support"
                        self.append(chat, "assistant", f"Обращение {ref} принято. Оператору передана тема «{casework.REASONS[reason]}». Статус доступен в разделе «Мои обращения».", trace={"mode": mode})
                    else:
                        self.append(chat, "assistant", f"Обращение {ref} принято. Специалист увидит выбранные условия и тему «{casework.REASONS[reason]}». Статус доступен в разделе «Мои обращения».")
                elif change == "updated":
                    self.append(chat, "assistant", f"Обновил сведения в обращении {ref}. Номер сохранился.")
            elif operation in ("message", "action"):
                changes = parsed.get("changes") or {}
                if requested_edits and order_edits.explicitly_different(text):
                    # Quoting the old value is not a replacement when the
                    # visitor explicitly requested a different selection.
                    changes = {k:v for k,v in changes.items() if not (k in requested_edits and state.get(k) == v)}
                satisfied = set(changes) | {field for field in retained_fields if field in ("extras", "tv") or state.get(field) is not None}
                if operation == "message" and len(pending) == 1 and not requested_edits and re.fullmatch(
                        r"(?:нет[, ]+)?(?:оставьте|оставляем|верните) (?:как (?:было|есть)|прежний вариант)[. !]*", text, re.I):
                    satisfied.add(pending[0])
                if parsed.get("installation_window") and parsed["installation_window"] != installation.UNCONFIRMED:
                    satisfied.add("date")
                updated_pending = [field for field in pending if field not in satisfied]
                unresolved = parsed.get("clarify")
                if unresolved in ("home", "router") and unresolved not in updated_pending:
                    updated_pending.append(unresolved)
                for field in sorted(requested_edits - satisfied):
                    if field not in updated_pending:
                        updated_pending.append(field)
                next_context = copy.deepcopy(context)
                if operation == "message" and parsed.get("intent") != "offtopic":
                    fee_change = budget.connection_fee_change(text if asserted is None else asserted,
                                                             (current["view"].get("quote") or {}).get("connection_rub"))
                    if fee_change:
                        cap = fee_change["connection_fee_cap_rub"]
                        if cap is None:
                            next_context.pop("connection_fee_cap_rub", None)
                        else:
                            next_context["connection_fee_cap_rub"] = cap
                if state.get("home") and "home" in changes and changes["home"] != state["home"]:
                    next_context.pop("optical_terminal", None)
                if terminal_report and not (terminal_report == "installed" and optics.port_cap(next_context.get("optical_terminal"))):
                    next_context["optical_terminal"] = terminal_report
                if parsed.get("installation_window"):
                    next_context["installation_window"] = parsed["installation_window"]
                factual = (text if asserted is None else asserted).casefold().replace("ё", "е")
                prospective = {**state, **changes}
                update_eligibility(next_context, prospective, factual or ("выбор дома" if "home" in changes else ""))
                promo_policy = promotion_policy(prospective, next_context)
                try:
                    next_state = domain.apply_changes(state, changes, allow_promos=promo_policy)
                except billing.SelectionError as exc:
                    if operation == "action":
                        raise Problem(422, str(exc))
                    parsed["billing_error"] = str(exc)
                    changes = {k:v for k,v in changes.items() if k not in ("offer","billing_days")}
                    next_state = domain.apply_changes(state, changes, allow_promos=promo_policy)
                except (TypeError, ValueError, KeyError):
                    raise Problem(400, "Проверьте выбранные условия.")
                if "home" in changes:
                    next_context.pop("address_ref", None)
                    next_context.pop("address_label", None)
                    if changes["home"] == "UNKNOWN":
                        fixture = (address_fixture or casework.synthetic_address("Учебная", 99)) if operation == "action" else casework.address_in_message(text)
                        if fixture:
                            next_context.update(address_ref=fixture["ref"], address_label=fixture["label"])
                detail = parsed.get("household") or {}
                for k, v in detail.items():
                    if ((k in ("people", "simultaneous_calls", "simultaneous_users") and type(v) is int and 0 <= v <= 30)
                            or (k == "downloads" and type(v) is bool)):
                        next_context.setdefault("household", {})[k] = v
                facts = next_context.get("household", {})
                if facts.get("simultaneous_calls", 0) > facts.get("people", 100):
                    facts.pop("simultaneous_calls", None)
                before = enrich_view(state, context, pending)
                after = enrich_view(next_state, next_context, updated_pending)
                if state != next_state or pending != updated_pending or context != next_context:
                    db.execute("UPDATE sessions SET state=?,pending=?,context=?,rev=rev+1 WHERE sid=?",
                               (json.dumps(next_state, ensure_ascii=False), json.dumps(updated_pending), json.dumps(next_context), sid))
                chat["changes"] = summarize_change(before, after)
                connection = after.get("order_kind") == "connection"
                corrected = any(state.get(field) and state.get(field) != next_state.get(field) for field in changes)
                if parsed.get("intent") != "offtopic":
                    self.record_journey(db, sid, journey, quoted=connection,
                                        ready=connection and after["ready"] and not updated_pending, corrected=corrected)
                if text:
                    self.append(chat, "user", text)
                    chat["mode"] = str(parsed.get("engine") or "rules")
                else:
                    chosen = action_text(changes, after)
                    if chosen:
                        self.append(chat, "user", chosen)
                if updated_pending and (requested_edits or any(k not in ("home", "router") for k in updated_pending)) and not parsed.get("handoff"):
                    self.append(chat, "assistant", order_edits.QUESTIONS[updated_pending[0]],
                                handoff_reason="account" if updated_pending[0] in ("extras", "tv") else None)
                elif after.get("connection_fee_warning") and not parsed.get("handoff"):
                    self.append(chat, "assistant", after["connection_fee_warning"])
                elif parsed.get("handoff") and parsed.get("intent") != "hold":
                    reason = parsed["handoff"]
                    active = casework.open_consultations(db, sid).get(reason)
                    if active:
                        self.append(chat, "assistant", f"Ваше обращение {active['id']} уже у специалиста. Статус «{active['status_label']}».", trace={"mode": "ticket-status"})
                    else:
                        answer = ("Индивидуальные условия уточнит специалист. " if reason == "account" else "")
                        self.append(chat, "assistant", answer + "Могу передать вопрос оператору вместе с вашим подбором.",
                                    handoff_reason=reason)
                elif terminal_report and after.get("optical_terminal"):
                    self.append(chat, "assistant", after["optical_note"], handoff_reason="equipment" if terminal_report == "missing" else None)
                elif parsed.get("billing_error"):
                    self.append(chat, "assistant", parsed["billing_error"])
                elif "billing_days" in changes:
                    quote = after.get("quote") or {}
                    if quote.get("offer_id"):
                        self.append(chat, "assistant", f"Для «{quote['offer_label']}» выбрана оплата за {quote['payment_days']} дней. "
                                    f"Предоплата — {cash(quote['prepayment_rub'])}, подключение — {cash(quote['connection_rub'])}, "
                                    f"оборудование — {cash(quote['equipment_rub'])}. Всего при подключении — {cash(quote['upfront_rub'])}.",
                                    quote["evidence"])
                    else:
                        self.append(chat, "assistant", after.get("budget_note") or "Длинный абонемент снят. Выберите подходящий тариф.")
                elif parsed.get("term_preview"):
                    period = parsed["term_preview"]
                    options = [opt for opt in after["billing_options"] if opt["payment_days"] == period and opt["within_budget"]]
                    if any(opt["offer_id"] == after["offer"] for opt in options):
                        options = [opt for opt in options if opt["offer_id"] == after["offer"]]
                    rows = [f"«{opt['offer_label']}» — {cash(opt['prepayment_rub'])} за {period} дней, подключение {cash(opt['connection_rub'])}" for opt in options]
                    answer = ". ".join(rows) if rows else "Для этого дома и бюджета подходящего варианта на такой срок нет."
                    self.append(chat, "assistant", answer + " Текущий выбор сохранён.", after.get("evidence"))
                elif parsed.get("schedule_preview") or parsed.get("installation_window"):
                    preview = (enrich_view(next_state, {**next_context, "installation_window":parsed["schedule_preview"]}, updated_pending)
                               if parsed.get("schedule_preview") else after)
                    note = preview.get("schedule_note") or ""
                    if preview.get("budget_note"):
                        note += " " + preview["budget_note"]
                    if parsed.get("schedule_preview"):
                        note += " Текущий выбор сохранён."
                    self.append(chat, "assistant", note, preview.get("evidence"))
                elif "budget_preview" in parsed:
                    preview = enrich_view(domain.apply_changes(next_state, parsed["budget_preview"]), next_context, updated_pending)
                    answer = preview["budget_note"] or "Без лимита покажу доступные по адресу тарифы."
                    self.append(chat, "assistant", answer + " Текущий выбор сохранён.", preview.get("evidence"))
                elif parsed.get("budget_requested") and after.get("monthly_budget_rub") is None:
                    self.append(chat, "assistant", "Снял ограничение по ежемесячной оплате. Доступные варианты пересчитаны по вашему адресу.")
                elif parsed.get("budget_requested") and after.get("budget_note"):
                    self.append(chat, "assistant", after["budget_note"], after.get("evidence"))
                elif (cited and cited["topic"] == "equipment_price" and parsed.get("intent") == "hold"):
                    self.append(chat, "assistant", cited["text"] + " Заявку не отправляю.", cited["sources"], cited.get("trace"))
                elif (cited and parsed.get("intent") not in ("hold", "submit", "offtopic")
                      and (not parsed.get("clarify") or cited.get("trace", {}).get("mode") == "related-material")):
                    if cited["topic"] == "lowest_payment":
                        # The same message can establish a home or change eligibility.
                        cited.update(knowledge.lowest_starting_payment(after))
                    explanation = cited["text"]
                    if after.get("budget_no_match") and not before.get("budget_no_match"):
                        explanation += " " + after["budget_note"]
                    self.append(chat, "assistant", explanation, cited["sources"], cited.get("trace"))
                else:
                    ask_count = (len(after.get("offers", [])) > 1 and not chat.get("asked_user_count")
                                 and not {"people", "simultaneous_users", "simultaneous_calls"}.intersection(facts))
                    answer = reply(parsed, after, ask_user_count=ask_count, question=text)
                    self.append(chat, "assistant", answer)
                    if answer == USAGE_AND_USERS_QUESTION:
                        chat["asked_user_count"] = True
                old_term = state.get("billing_days")
                if old_term in billing.ADVERTISED_MONTHS and not next_state.get("billing_days") and "billing_days" not in changes:
                    new_term = (after.get("quote") or {}).get("payment_days")
                    notice = f"Прежний абонемент на {old_term} дней снят."
                    if new_term:
                        notice += f" Срок оплаты в новом расчёте — {new_term} дней."
                    self.append(chat, "assistant", notice)
            else:
                raise Problem(404, "Маршрут не найден.")
        result = self.read(sid)
        if handoff_receipt:
            result["handoff"] = handoff_receipt
        return result


class Handler(BaseHTTPRequestHandler):
    server_version = "SkyDesk/1"
    protocol_version = "HTTP/1.1"
    timeout = 20

    def log_message(self, *_):
        pass

    def send_bytes(self, status, data, mime, etag=None):
        self.send_response(status)
        if status >= 400 and self.command == "POST":
            self.close_connection = True
            self.send_header("Connection", "close")
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store" if mime.startswith("application/json") else "no-cache")
        if etag:
            self.send_header("ETag", etag)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; "
                         "style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self' blob:; "
                         "worker-src 'self' blob:; font-src 'self'; object-src 'none'; frame-ancestors 'self'; base-uri 'none'")
        if getattr(self, "new_cookie", None):
            self.send_header("Set-Cookie", f"sky_session={self.new_cookie}; Path=/; HttpOnly; SameSite=Strict")
        self.end_headers()
        self.wfile.write(data)

    def send_json(self, status, result):
        self.send_bytes(status, json.dumps(result, ensure_ascii=False).encode(), "application/json; charset=utf-8")

    def sid(self):
        cookie = SimpleCookie()
        try:
            cookie.load(self.headers.get("Cookie", ""))
        except ValueError:
            pass
        existing = cookie["sky_session"].value if "sky_session" in cookie else None
        sid = self.server.desk.session_key(existing)
        if sid != existing:
            self.new_cookie = sid
        return sid

    def do_GET(self):
        path = unquote(urlsplit(self.path).path)
        if path == "/api/compare-home":
            home = parse_qs(urlsplit(self.path).query).get("home", [""])[0]
            try:
                return self.send_json(200, self.server.desk.compare_home(self.sid(), home))
            except Problem as err:
                return self.send_json(err.status, {"error":err.message})
        if path in ("/api/session", "/api/orders", "/api/tickets", "/api/application"):
            sid = self.sid()
            desk = self.server.desk
            if path == "/api/tickets":
                return self.send_json(200, desk.tickets(sid))
            if path == "/api/application":
                return self.send_json(200, casework.form_packet(desk.read(sid)))
            return self.send_json(200, desk.read(sid) if path.endswith("session") else desk.orders(sid))
        if path == "/api/health":
            return self.send_json(200, {"service": "skynet-mascot", "status": "ok", "launch_id": getattr(self.server, "launch_id", None), "ocr_ready": (ROOT / ".runtime/ocr/eng.traineddata.gz").is_file()})
        if path == "/api/metrics":
            return self.send_json(200, self.server.desk.metrics())
        if path == "/api/review-metrics":
            with closing(self.server.desk.connect()) as db:
                return self.send_json(200, casework.review_metrics(db))
        if path == "/favicon.ico":
            return self.send_bytes(200, (ROOT / "static/brandsite/skai.webp").read_bytes(), "image/webp")
        if path == "/site" or path.startswith("/site/"):
            folder, rel = ROOT / "static", snapshot_path(path)
            if not rel:
                return self.send_json(404, {"error": "Эта страница отсутствует в локальной копии."})
        elif path in ("/quality", "/quality/"):
            folder, rel = ROOT / "static", "quality.html"
        elif path in ("/", "/operator", "/operator/", "/status", "/status/"):
            folder, rel = ROOT / "static", "index.html"
        elif path.startswith("/static/"):
            folder, rel = ROOT / "static", path[len("/static/"):]
        elif path.startswith("/ocr-assets/"):
            folder, rel = ROOT / ".runtime/ocr", path[len("/ocr-assets/"):]
        else:
            return self.send_json(404, {"error": "Страница не найдена."})
        file = (folder / rel).resolve()
        if not file.is_relative_to(folder.resolve()) or not file.is_file():
            return self.send_json(404, {"error": "Файл не найден."})
        mime = {".js": "text/javascript", ".wasm": "application/wasm", ".gz": "application/gzip"}.get(file.suffix) or mimetypes.guess_type(file.name)[0] or "application/octet-stream"
        stamp = file.stat()
        etag = f'W/"{stamp.st_mtime_ns:x}-{stamp.st_size:x}"'
        validators = {item.strip() for item in self.headers.get("If-None-Match", "").split(",")}
        if etag in validators or "*" in validators:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            return
        self.send_bytes(200, file.read_bytes(), mime, etag=etag)

    def do_POST(self):
        try:
            path = urlsplit(self.path).path
            if path not in ("/api/message", "/api/action", "/api/confirm", "/api/reset", "/api/handoff", "/api/status", "/api/self-check"):
                raise Problem(404, "Маршрут не найден.")
            length = int(self.headers.get("Content-Length", "-1"))
            if length < 0 or length > 12000:
                raise Problem(413, "Запрос слишком большой.")
            # Drain the bounded body before replying. Windows can otherwise reset the
            # connection on close before a client receives an ordinary validation error.
            payload = self.rfile.read(length)
            origin = self.headers.get("Origin")
            host = self.headers.get("Host", "")
            if (origin is not None or path == "/api/self-check") and origin != "http://" + host:
                raise Problem(403, "Запрос с другого сайта.")
            if self.headers.get_content_type() != "application/json":
                raise Problem(415, "Нужен формат JSON.")
            body = json.loads(payload)
            if not isinstance(body, dict):
                raise ValueError()
            if path == "/api/self-check":
                if body:
                    raise Problem(400, "Проверка использует встроенный сценарий без параметров.")
                if not self.server.self_check_lock.acquire(blocking=False):
                    raise Problem(409, "На этом сервере уже идёт проверка. Попробуйте ещё раз после её завершения.")
                try:
                    result = self_check.run(Desk)
                finally:
                    self.server.self_check_lock.release()
                return self.send_json(200, result)
            result = (self.server.desk.set_status(self.sid(), body) if path == "/api/status" else
                      self.server.desk.mutate(self.sid(), path.split("/")[-1], body))
            self.send_json(200, result)
        except Problem as err:
            self.send_json(err.status, {"error": err.message})
        except (ValueError, UnicodeError):
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Проверьте формат запроса."})


class LocalHTTPServer(ThreadingHTTPServer):
    # The mirrored site loads many short-lived assets when a visitor refreshes a page.
    request_queue_size = 128

    if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
        allow_reuse_address = False

        def server_bind(self):
            # Windows SO_REUSEADDR lets two distinct demos accept the same port.
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            super().server_bind()


def make_server(port, database):
    httpd = LocalHTTPServer(("127.0.0.1", port), Handler)
    httpd.desk = Desk(database)
    httpd.self_check_lock = threading.Lock()
    return httpd


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8796)
    parser.add_argument("--db", type=Path, default=ROOT / ".runtime/signal-demo.sqlite3")
    args = parser.parse_args()
    with make_server(args.port, args.db) as server:
        print(f"SkyNet demo: http://127.0.0.1:{server.server_port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
