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
    "service_outage": "Проверка пропавшей связи",
    "duplicate_charge": "Повторное списание за один период",
    "missing_payment": "Оплаченный платёж не зачислен",
}
BILLING_ISSUES = {
    "duplicate_charge": ("Вижу повторное списание.", "Проверить начисления за один период и объяснить абоненту результат."),
    "missing_payment": ("Оплата не появилась на балансе.", "Проверить поступление платежа и объяснить абоненту, когда обновится баланс."),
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


FIXTURE_ADDRESS = re.compile(
    r"\b(учебн(?:ая|ой|ую)|тестов(?:ая|ой|ую))\s*[,.:—-]?\s*(?:д(?:ом)?\.?\s*)?([1-9]\d{0,2})"
    r"(?:\s*,?\s*(?:корпус(?:е)?|корп\.?|к\.?)\s*([1-9]\d?|перв(?:ый|ом)|втор(?:ой|ом)))?\b", re.I)
PAST_ADDRESS = re.compile(r"\b(?:стар(?:ый|ая|ом|ой)|прежн(?:ий|яя|ем|ей)|раньше|прежде|проживал[аи]?|"
                          r"жил[аи]?|жили|съезжа\w*|переехал[аи]?\s+с|переезжа\w*\s+с)\b")
TARGET_ADDRESS = re.compile(r"\b(?:нов(?:ый|ая|ом|ой)|нынешн\w*|текущ\w*|верн(?:ый|ая)|правильн\w*|"
                            r"сейчас|теперь|подключить|подключайте|подключите|переезжа\w*\s+на)\b")
ADDRESS_OWNER = (r"(?:(?:моего|моей|моих|нашего|нашей|наших)\s+)?"
                 r"(?:родителей|мамы|матери|папы|отца|сестры|брата|бабушки|дедушки|"
                 r"друга|подруги|приятеля|коллеги|соседа|соседки|знакомого|знакомой|него|нее|них)")
OTHER_ADDRESS = re.compile(rf"\b(?:у|для|квартира|дом|адрес)\s+{ADDRESS_OWNER}\b")
ADDRESS_BELONGS_TO_OTHER = re.compile(
    rf"^[\s,():—–-]*(?:это\s+)?(?:квартира|адрес|дом|жилье|офис)\s+{ADDRESS_OWNER}\b|"
    rf"^[\s,():—–-]*(?:это\s+)?у\s+{ADDRESS_OWNER}\b")
KEEP_ADDRESS = re.compile(r"\b(?:адрес(?:\s+подключения)?\s+не\s+(?:меняйте|меняем|менялся)|"
                          r"(?:не\s+меняйте|оставьте|оставляем|сохраняем)\s+(?:(?:прежний|выбранный|тот же)\s+)?адрес|"
                          r"(?:оставьте|сохраните|оставляем)\s+(?:заявку\s+)?(?:для|по|на|в)\s+"
                          r"(?:текущ\w*|прежн\w*|выбранн\w*)\s+(?:квартир\w*|адрес\w*|дом\w*)|"
                          r"(?:остается|оставьте|сохраните)\s+(?:тот же|прежний|выбранный)\s+адрес)\b")
COMPARING_ADDRESS = re.compile(r"\b(?:сравнива\w*|посмотр\w*|смотр\w*|проверя\w*|интересу\w*)\b[^.?!;]{0,55}"
                               r"\b(?:друг\w*|втор\w*|запасн\w*|соседн\w*)\s+(?:квартир\w*|дом\w*|адрес\w*)\b")
CORPUS_CORRECTION = re.compile(
    r"\b(?:точнее|поправка|вернее|нужен|правильн\w*|а|теперь)\s*[,.:—-]?\s*"
    r"(?:(?:во?|на)\s+)?(?:корпус(?:е)?\s+([1-9]\d?|перв\w*|втор\w*)|"
    r"(перв\w*|втор\w*|[1-9]\d?)\s+корпус(?:е)?)\b")


def stated_addresses(text):
    """Select the delivery address, keeping historical mentions out of the draft.

    Return None for no fixture, an empty list for a purely contextual address,
    or multiple candidates when the customer still needs to choose.
    """
    text = text.casefold().replace("ё", "е")
    matches = list(FIXTURE_ADDRESS.finditer(text))
    if not matches:
        return None
    candidates, preferred = [], []
    end = 0
    for index, m in enumerate(matches):
        before = re.split(r"[!?;]|\.(?=\s)|,\s*(?:а|но)\s+|\s+зато\s+", text[end:m.start()])[-1]
        end = m.end()
        after = text[end:matches[index+1].start() if index+1 < len(matches) else len(text)]
        tail = re.split(r"[.!?;]|,\s*(?:а|но)\s+", after, maxsplit=1)[0]
        selected = re.search(r"\b(?:подключите|подключайте|оформите)\b", before) or re.search(
            r"\b(?:подключите|подключайте|оформите)\s+(?:именно\s+)?(?:сюда|туда|здесь|там)\b", after)
        # For "переезжаю с ... на ..." the old address is not the destination.
        if (re.search(r"\b(?:не|кроме|вместо)\s*$", before)
                or (OTHER_ADDRESS.search(before) or COMPARING_ADDRESS.search(before) or ADDRESS_BELONGS_TO_OTHER.search(tail)
                    or KEEP_ADDRESS.search(text)) and not selected
                or PAST_ADDRESS.search(before) and not TARGET_ADDRESS.search(before)
                or re.search(r"\b(?:если|допустим|гипотетически)\b", before)):
            continue
        value = m[3]
        correction = CORPUS_CORRECTION.search(after)
        if correction and not re.search(r"\b(?:если|допустим|гипотетически|или|либо)\b", after[:correction.end()]):
            value = correction[1] or correction[2]
        if value and not value.isdecimal():
            value = "1" if value.startswith("перв") else "2"
        corpus = int(value) if value else None
        address = synthetic_address("Учебная" if m[1].startswith("учеб") else "Тестовая", int(m[2]), corpus)
        if address and address not in candidates:
            candidates.append(address)
        if address and TARGET_ADDRESS.search(before) and address not in preferred:
            preferred.append(address)
    if len(candidates) > 1 and re.search(r"\b(?:или|либо|между)\b", text):
        return candidates
    return preferred or candidates


def address_in_message(text):
    candidates = stated_addresses(text)
    return candidates[0] if candidates and len(candidates) == 1 else None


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
            "home": view.get("home"), "address_ref": quote.get("address_ref"),
            "offer": view.get("offer"), "available_offers": view.get("available_offer_ids", []),
            "address_note": view.get("coverage_reason"), "review_question": view.get("review_question"),
            "advice": (view.get("budget_note") if view.get("budget_no_match") else None) or view.get("eligibility_note"),
            "ready": view["ready"], "form": form, "order": session["order"]}


def requested_operator(text):
    """Offer handoff only for a request. Mentioning a human in a question is insufficient."""
    words = " ".join(text.casefold().replace("ё", "е").split())
    # A parenthetical «пожалуйста» does not split an imperative from its object.
    words = re.sub(r"\s*,?\s*\bпожалуйста\b\s*,?\s*", " ", words).strip()
    person = r"(?:оператор|специалист|сотрудник|человек)\w*"
    if re.search(rf"\b(?:без\s+(?:живого\s+)?{person}|не\s+(?:соедин\w*|перевод\w*|перевед\w*|переключ\w*|передав\w*|передай\w*|зови\w*|звать|хочу|надо|нужен).{{0,26}}{person}|{person}.{{0,14}}\bне (?:нуж\w*|надо|хочу))", words):
        return False
    direct = re.fullmatch(rf"(?:жив\w+\s+)?{person}(?:[,\s]+пожалуйста)?[.!?]*", words)
    request = re.search(rf"\b(?:позови(?:те)?|соедини(?:те)?|свяжи(?:те)?|переключи(?:те)?|переведи(?:те)?|передай(?:те)?|передать|"
                        rf"хочу (?:поговорить|связаться)|можно(?: ли)?(?: (?:поговорить|позвать))?|нужен)\s+"
                        rf"(?:(?:меня|вопрос|на|со?|к|жив\w+)\s+){{0,4}}{person}\b", words)
    return True if direct or request else None


def billing_issue(text):
    """Recognise a reported transaction, including ordinary elliptical Russian complaints."""
    words = " ".join(text.casefold().replace("ё", "е").split())
    if re.search(r"\b(?:если|допустим|гипотетически|например|вдруг|возможно ли|может ли|бывает ли|бывало ли)\b|"
                 r"\b(?:у|для) (?:моего |моей |нашего |другого )?(?:друг[аи]|подруги|соседа|соседки|знаком\w+|родител\w+|мамы|папы|клиента|абонента|провайдера|него|нее|них)\b|"
                 r"\b(?:друг|подруга|сосед|соседка|мама|папа|клиент|абонент|он|она)\s+(?:вчера |уже )?(?:оплатил\w*|пополнил\w*|заплатил\w*)\b", words):
        return None
    twice = r"(?:дважды|два раза|2 раза|повторно|второй раз)"
    debit = r"(?:списал[аи]?|списали?сь|снял[аи]?|снят[аы]?)"
    if re.search(rf"\bне\s+(?:{debit}|{twice}|было (?:двух|повторных) списаний)\b", words):
        return None
    if re.search(r"\bза (?:разные|два разных) (?:месяца?|месяцы|периода?|периоды)\b|"
                 r"\bне (?:оплачивал[аи]?|оплатил[аи]?|заплатил[аи]?|пополнял[аи]?|пополнил[аи]?)\b", words):
        return None
    if re.search(rf"\b(?:{debit}\b.{{0,40}}\b{twice}|{twice}\b.{{0,40}}\b{debit})\b|"
                 r"\b(?:два|2|двойное|повторное) списани[ея]\b.{0,40}\bза (?:один|тот же)\b|"
                 r"\b(?:у меня|вижу|обнаружил[аи]?)\s+(?:два|2|двойное|повторное) списани[ея]\b", words):
        return "duplicate_charge"
    payment = r"\b(?:оплатил[аи]?|заплатил[аи]?|пополнил[аи]?|внес(?:ла)? (?:оплату|деньги)|перевел[аи]? (?:оплату|деньги))\b"
    missing = r"\bне (?:зачисл\w+|приш\w+|поступ\w+|отобраз\w+|отраз\w+|обновил\w+|появил\w+|изменил\w+)\b"
    if re.search(payment, words) and re.search(missing, words) and not re.search(r"\bне " + payment, words):
        return "missing_payment"
    if re.search(r"\b(?:платеж|деньги|оплата)\b.{0,22}" + missing, words) and re.search(r"\b(?:счет|баланс|платеж|оплата)\b", words):
        return "missing_payment"
    return None


def service_outage(text):
    words = " ".join(text.casefold().replace("ё", "е").split())
    subject = r"(?:домашний )?(?:интернет|связь|сигнал)"
    failure = r"(?:пропал[аи]?|исчез(?:ла)?|отключил(?:ся|ась)|перестал[аи]? работать|не работает)"
    # Earlier conditions can coexist with a new incident or a later recovery.
    for clause in reversed(re.split(r"[.!?;]+|,?\s+(?:но|а теперь|а сейчас)\s+", words)):
        if re.search(r"\b(?:аварии нет|(?:уже|снова|теперь|сейчас) (?:все |интернет |связь )?(?:работает|вернул\w*|восстанов\w*|заработ\w*))\b", clause):
            return False
        if re.search(r"\b(?:если|гипотетически|раньше|в случае|у сосед\w*|у друга|хочу подключ\w*|"
                     r"на дороге|дтп|водопровод\w*|газопровод\w*|в спальне|в ванной|на кухне|за стеной|в дальней комнате|на одном устройстве)\b", clause):
            continue
        if re.search(r"\b(?:авари[яию]|сбо[йи]|неполадк[аи]|работы на сети)\b", clause):
            if re.search(r"\b(?:сейчас|сегодня|у вас|у провайдера|на (?:моей|нашей) улице|в (?:моем|нашем) доме)\b", clause):
                return True
        if re.search(rf"\b(?:{failure} {subject}|{subject} {failure}|нет (?:дома )?интернета)\b", clause):
            return True
    return False


def support_reply(text, previous, open_tickets):
    # Keep raw receipts and free-form incident reports out of history and the operator's queue.
    issue = billing_issue(text)
    if issue:
        mode = "billing-support"
        message = BILLING_ISSUES[issue][0]
        answer = "Понимаю. Я не вижу операции по вашему личному счёту. Оставьте реквизиты карты, номер договора и чек при себе."
        invitation = "Если хотите, передам оператору только тему проверки."
    elif service_outage(text):
        issue, mode = "service_outage", "connection-support"
        message = "Проверить, есть ли неполадка с домашним интернетом."
        answer = "Я не вижу состояние линии и не могу подтвердить аварию. Специалист сможет проверить, что произошло."
        invitation = "Могу передать ему тему и уже известные сведения о доме и роутере."
    else:
        mode = previous.get("trace", {}).get("mode")
    if issue:
        offer = None
        if active := open_tickets.get(issue):
            answer += f" Вопрос уже передан оператору. Обращение {active['id']} · {active['status_label']}."
        elif requested_operator(text) is not False:
            answer += " " + invitation
            offer = issue
        return message, answer, offer, mode

    offered = previous.get("handoff_reason")
    if offered in BILLING_ISSUES or offered == "service_outage":
        requested = requested_operator(text)
        short = text.casefold().strip(" .!?")
        if requested is True or short in ("да", "давайте", "передайте", "передай", "хорошо", "да, передайте"):
            return "Хочу передать вопрос оператору.", "Нажмите кнопку ниже, чтобы передать оператору тему проверки.", offered, mode
        if requested is False or short in ("нет", "не надо", "не нужно", "нет, спасибо"):
            return "Не передавайте вопрос.", "Хорошо, вопрос остался в чате. Обращение оператору не отправлено.", None, mode
    return None


def suggested_reason(view, text=""):
    if re.search(r"\b(?:индивидуальн\w*|персональн\w*)\s+(?:услови\w*|предложени\w*|скидк\w*|тариф\w*)", text, re.I):
        return "account"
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
    if reason == "service_outage":
        return {"reason": REASONS[reason], "next_step": "Проверить состояние линии и наличие работ у провайдера. Сообщить абоненту результат.",
                "home_label": view.get("home_label"), "router_label": view.get("router_label"), "contact_ref": GUEST["contact_ref"]}
    if reason in BILLING_ISSUES:
        return {"reason": REASONS[reason], "next_step": BILLING_ISSUES[reason][1], "contact_ref": GUEST["contact_ref"]}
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
        ticket["outcome_label"] = OUTCOMES.get(ticket["outcome"])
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
