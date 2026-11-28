"""Demo application form and follow-up tickets. The CRM receives only structured facts."""

from datetime import datetime, timezone
import json
import re
import secrets


REASONS = {
    "tariff": "Проверка условий тарифа",
    "equipment": "Помощь с оборудованием",
    "coverage": "Уточнение адреса",
    "account": "Индивидуальные условия абонента",
}
STATUSES = {"received": "Принято", "working": "В работе", "closed": "Завершено"}
OUTCOMES = {"clean": "Условия приняты без уточнений", "clarification": "Понадобилось уточнение", "declined": "Клиент отказался"}
GUEST = {"customer_name": "Демо-гость", "contact_ref": "DEMO-CONTACT-01", "phone": "+7 (000) 000-00-01"}


def synthetic_address(street, number, corpus=None):
    if street not in ("Учебная", "Тестовая") or type(number) is not int or not 1 <= number <= 999:
        return None
    if corpus is not None and (type(corpus) is not int or not 1 <= corpus <= 20):
        return None
    label = f"{street}, {number}" + (f", корпус {corpus}" if corpus else "")
    prefix = "DEMO" if street == "Учебная" else "TEST"
    ref = f"{prefix}-{number:03d}" + (f"-K{corpus}" if corpus else "")
    return {"label": label, "ref": ref}


def address_in_message(text):
    match = re.search(r"\b(учебн(?:ая|ой|ую)|тестов(?:ая|ой|ую))\s*[,.:—-]?\s*(?:д(?:ом)?\.?\s*)?([1-9]\d{0,2})\b"
                      r"(?:\s*[, ]\s*(?:корпус|корп\.?|к\.)\s*([1-9]\d?)\b)?", text, re.I)
    if not match:
        return None
    return synthetic_address("Учебная" if match[1].casefold().startswith("учеб") else "Тестовая",
                             int(match[2]), int(match[3]) if match[3] else None)


def install(db):
    db.executescript("""
        CREATE TABLE IF NOT EXISTS consultations (
            id TEXT PRIMARY KEY, sid TEXT NOT NULL, rev INTEGER NOT NULL,
            reason TEXT NOT NULL, summary TEXT NOT NULL, created_at TEXT NOT NULL,
            UNIQUE(sid,rev,reason));
        CREATE TABLE IF NOT EXISTS ticket_status (
            sid TEXT NOT NULL, ref TEXT NOT NULL, status TEXT NOT NULL,
            updated_at TEXT NOT NULL, PRIMARY KEY(sid,ref));
        CREATE TABLE IF NOT EXISTS consultation_results (
            sid TEXT NOT NULL, ref TEXT NOT NULL, outcome TEXT NOT NULL,
            PRIMARY KEY(sid,ref));
    """)


def form_packet(session):
    view = session["view"]
    quote = view.get("quote") or {}
    form = {**GUEST, "address": view.get("home_label"), "tariff": quote.get("offer_label"),
            "equipment": quote.get("equipment_label"), "first_payment_rub": quote.get("upfront_rub"),
            "router": view.get("router_label"), "speed_mbps": quote.get("limit_mbps"),
            "payment_days":quote.get("payment_days"), "prepayment_rub":quote.get("prepayment_rub")}
    if view.get("optical_note"):
        form["optical_note"] = view["optical_note"]
    if view.get("optical_terminal") == "missing":
        form["first_payment_rub"] = None
    return {"revision": session["revision"], "kind": view.get("order_kind"),
            "ready": view["ready"], "form": form, "order": session["order"]}


def requested_operator(text):
    """Offer handoff only for a request. Mentioning a human in a question is insufficient."""
    words = " ".join(text.casefold().replace("ё", "е").split())
    person = r"(?:оператор|специалист|сотрудник|человек)\w*"
    if re.search(rf"\b(?:без\s+(?:живого\s+)?{person}|не\s+(?:соединя\w*|передава\w*|зови\w*|хочу|надо|нужен).{{0,26}}{person}|{person}.{{0,14}}\bне (?:нуж\w*|надо|хочу))", words):
        return False
    direct = re.fullmatch(rf"(?:жив\w+\s+)?{person}(?:[,\s]+пожалуйста)?[.!?]*", words)
    request = re.search(rf"\b(?:позови(?:те)?|соедини(?:те)?|свяжи(?:те)?|переключи(?:те)?|переведи(?:те)?|передай(?:те)?|передать|"
                        rf"хочу (?:поговорить|связаться)|можно(?: поговорить)?|нужен)\s+"
                        rf"(?:(?:меня|вопрос|на|с|к|жив\w+|пожалуйста)\s+){{0,4}}{person}\b", words)
    return True if direct or request else None


def suggested_reason(view):
    if view["coverage"] in ("unknown", "unavailable", "no_offers", "business"):
        return "coverage"
    if view.get("optical_terminal") == "missing" or view.get("router") == "UNKNOWN":
        return "equipment"
    return "account" if view.get("eligibility_note") else "tariff"


def next_step(view, reason):
    if reason == "coverage":
        if view["coverage"] == "unavailable":
            return "Проверить покрытие и доступные тарифы по адресу, когда заработает справочник. Сообщить результат гостю."
        if view["coverage"] == "business":
            return "Уточнить условия подключения для бизнеса по этому адресу."
        return "Уточнить дом и корпус, проверить возможность подключения и сообщить доступные условия."
    if reason == "equipment":
        if view.get("optical_terminal") == "missing":
            return "Уточнить стоимость оптического терминала и подключения, затем пересчитать первый платёж."
        return "Уточнить модель роутера гостя и проверить, ограничивает ли она скорость выбранного тарифа."
    if reason == "account":
        return "Проверить персональные условия абонента и согласовать предложение с гостем."
    if view.get("budget_no_match"):
        return "Проверить, есть ли вариант в указанном бюджете, и назвать итоговую сумму."
    quote = view.get("quote") or {}
    if quote.get("promo_days"):
        return "Подтвердить стоимость и тариф после окончания акции."
    return "Уточнить условия тарифа и размер первого платежа по адресу гостя."


def brief(view, reason):
    quote = view.get("quote") or {}
    return {"reason": REASONS[reason], "next_step": next_step(view, reason), "home_label": view.get("home_label"),
            "usage_label": view.get("usage_label"), "household": view.get("household"),
            "router_label": view.get("router_label"), "offer_label": quote.get("offer_label"),
            "requested_offer_label": view.get("requested_offer_label"),
            "equipment_label": quote.get("equipment_label"), "limit_mbps": quote.get("limit_mbps"),
            "upfront_rub": None if view.get("optical_terminal") == "missing" else quote.get("upfront_rub"),
            "optical_terminal": view.get("optical_terminal"), "eligibility": view.get("eligibility_note"),
            "coverage": view.get("coverage"), "contact_ref": GUEST["contact_ref"],
            "monthly_budget_rub": view.get("monthly_budget_rub"), "budget_note": view.get("budget_note"),
            "requested_connection_window":view.get("requested_connection_window"), "payment_days":quote.get("payment_days"),
            "prepayment_rub":quote.get("prepayment_rub"), "connection_rub":quote.get("connection_rub"), "equipment_rub":quote.get("equipment_rub")}


def open_consultations(db, sid):
    rows = db.execute("""SELECT c.id, c.rev, c.reason, coalesce(s.status, 'received') AS status
                         FROM consultations c LEFT JOIN ticket_status s ON s.sid=c.sid AND s.ref=c.id
                         WHERE c.sid=? AND coalesce(s.status, 'received') != 'closed' ORDER BY c.rowid""", (sid,))
    return {r["reason"]: {"id": r["id"], "revision": r["rev"], "reason": r["reason"],
                          "status": r["status"], "status_label": STATUSES[r["status"]]} for r in rows}


def handoff(db, sid, rev, view, reason):
    existing = db.execute("SELECT id FROM consultations WHERE sid=? AND rev=? AND reason=?", (sid, rev, reason)).fetchone()
    if existing:
        return existing["id"], "existing"
    summary = json.dumps(brief(view, reason), ensure_ascii=False)
    active = open_consultations(db, sid).get(reason)
    if active:
        # Only an explicitly resubmitted draft changes the operator's briefing.
        db.execute("UPDATE consultations SET rev=?, summary=? WHERE sid=? AND id=?",
                   (rev, summary, sid, active["id"]))
        return active["id"], "updated"
    ref = "OP-" + secrets.token_hex(4).upper()
    db.execute("INSERT INTO consultations VALUES(?,?,?,?,?,?)",
               (ref, sid, rev, reason, summary, now()))
    return ref, "created"


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def status_query(text):
    text = text.casefold().replace("ё", "е")
    ticket = r"(?:заявк|обращени|заказ)\w*"
    return bool(re.search(
        rf"\b(?:статус|номер)\s+(?:(?:мо\w*|наше\w*|эт\w*)\s+)?{ticket}|"
        rf"\b(?:где|как там|что с|приняли ли|получили ли)\s+(?:(?:мо\w*|наше\w*)\s+)?{ticket}|"
        rf"^\s*мои\s+(?:заявки|обращения)\s*[?!.]*$", text))


def status_answer(db, sid, text):
    tickets = list_tickets(db, sid)
    requested = re.search(r"\b(?:SK|OP)-[A-F0-9]{8}\b", text, re.I)
    if requested:
        tickets = [item for item in tickets if item["id"] == requested.group().upper()]
    if not tickets:
        return ("В этом браузере нет обращения с таким номером." if requested else
                "В этом браузере пока нет отправленных обращений. Расчёт можно посмотреть во вкладке «Мой подбор».")
    latest = tickets[0]
    kind = {"connection":"подключение", "coverage":"проверка покрытия", "consultation":"консультация"}[latest["kind"]]
    return f"Обращение {latest['id']} · {kind}. Сейчас статус «{latest['status_label']}»."


def list_tickets(db, sid):
    statuses = {r["ref"]: r["status"] for r in db.execute("SELECT ref,status FROM ticket_status WHERE sid=?", (sid,))}
    outcomes = {r["ref"]: r["outcome"] for r in db.execute("SELECT ref,outcome FROM consultation_results WHERE sid=?", (sid,))}
    tickets = []
    for r in db.execute("SELECT id,rev,kind,snapshot,created_at FROM orders WHERE sid=?", (sid,)):
        tickets.append({"id": r["id"], "created_at": r["created_at"], "kind": r["kind"],
                        "revision": r["rev"], "quote": json.loads(r["snapshot"])})
    for r in db.execute("SELECT id,rev,summary,created_at FROM consultations WHERE sid=?", (sid,)):
        tickets.append({"id": r["id"], "created_at": r["created_at"], "kind": "consultation",
                        "revision": r["rev"], "quote": json.loads(r["summary"])})
    for ticket in tickets:
        ticket["status"] = statuses.get(ticket["id"], "received")
        ticket["status_label"] = STATUSES[ticket["status"]]
        ticket["outcome"] = outcomes.get(ticket["id"])
    return sorted(tickets, key=lambda item: (item["created_at"], item["id"]), reverse=True)


def change_status(db, sid, ref, wanted, outcome=None):
    """Allow the demo operator to advance an existing case one stage, including retries."""
    exists = db.execute("""SELECT id FROM orders WHERE sid=? AND id=? UNION ALL
                           SELECT id FROM consultations WHERE sid=? AND id=? LIMIT 1""",
                        (sid, ref, sid, ref)).fetchone()
    if not exists:
        return 404
    row = db.execute("SELECT status FROM ticket_status WHERE sid=? AND ref=?", (sid, ref)).fetchone()
    current = row["status"] if row else "received"
    if outcome is not None and (wanted != "closed" or outcome not in OUTCOMES):
        return 400
    if wanted == current:
        if outcome:
            saved = db.execute("SELECT outcome FROM consultation_results WHERE sid=? AND ref=?", (sid, ref)).fetchone()
            if not saved or saved["outcome"] != outcome:
                return 409
        return 200
    if (current, wanted) not in (("received", "working"), ("working", "closed")):
        return 409
    db.execute("""INSERT INTO ticket_status VALUES(?,?,?,?) ON CONFLICT(sid,ref)
                  DO UPDATE SET status=excluded.status,updated_at=excluded.updated_at""", (sid, ref, wanted, now()))
    if outcome:
        db.execute("INSERT INTO consultation_results VALUES(?,?,?)", (sid, ref, outcome))
    return 200


def review_metrics(db):
    counts = dict.fromkeys(OUTCOMES, 0)
    for row in db.execute("""SELECT outcome, count(*) AS n FROM consultation_results r
                             JOIN orders o ON o.id=r.ref AND o.sid=r.sid
                             WHERE o.kind='connection' GROUP BY outcome"""):
        counts[row["outcome"]] = row["n"]
    return {**counts, "reviewed":sum(counts.values())}
