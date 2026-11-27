"""Equipment checks for offers whose published terms explicitly identify PON."""

import re


FIBER = re.compile(r"\b(?:оптик[аеиуой]+|оптоволок\w*|оптич\w*\s+(?:кабел\w*|волокн\w*|терминал\w*|розетк\w*)|[gеe]?pon|ont|onu|гпон)\b", re.I)
TERMINAL = re.compile(r"\b(?:[оo]nt|[оo]nu|терминал\w*)\b", re.I)
QUESTION = re.compile(r"^(?:а\s+)?(?:если|что|как|почему|зачем|нужен\b|нужно\b|можно\b|куда|сколько|подойдет ли|получится ли|подскажите)\b")
UNCERTAIN = re.compile(r"\b(?:если|вдруг|допустим|не знаю|не уверен\w*|не помню|не факт|возможно|кажется|наверное|у сосед\w*|у друга|у родителей|платежн\w*|оплаты)\b")
MISSING = re.compile(r"\b(?:нет|отсутствует|сняли|забрали|сломал\w*|не (?:стоит|работает|установ\w*|постав\w*|наш[её]л|было|будет))\b")
INSTALLED = re.compile(r"\b(?:есть|стоит|работает|заработал|установ(?:лен[аы]?|или)|поставили|вернули|восстанов(?:или|лен)|починили|подключен|наш[её]л|нашла)\b")
MISSING_NOTE = ("Для этого тарифа SkyNet указывает PON. Специалист должен уточнить терминал, условия установки "
                "и окончательную сумму. В предварительном расчёте учтены тариф и выбранный Wi-Fi-роутер.")


def customer_status(text, in_context):
    normalized = text.casefold().replace("ё", "е")
    if not TERMINAL.search(normalized) or (not in_context and not FIBER.search(normalized)):
        return None
    # Evaluate only assertions. A guest can state a fact before asking a separate question.
    for sentence in reversed(re.split(r"(?<=[.!?;])\s+", normalized)):
        if UNCERTAIN.search(sentence) or re.search(r"\bли\b", sentence):
            continue
        clauses = re.split(r",\s*|\s+(?:но|зато|а)\s+|\s+и\s+(?=(?:роутер|маршрутизатор|терминал|ont|onu)\b)", sentence)
        for part in reversed(clauses):
            if not TERMINAL.search(part) or "?" in part or QUESTION.search(part):
                continue
            if MISSING.search(part):
                return "missing"
            if INSTALLED.search(part):
                return "installed"
    return None


def describe(view, home, plan, override):
    if plan.get("access_technology") != "PON" or view["coverage"] != "connected":
        return
    status = override or home.get("demo_ont")
    if status == "missing":
        view["ready"] = False
        note = MISSING_NOTE
        if view.get("monthly_budget_rub") and view.get("quote"):
            quote = view["quote"]
            view["budget_note"] = (f"Ваш предел — {view['monthly_budget_rub']} ₽ за 30 дней. "
                                   f"У тарифа «{quote['offer_label']}» ставка {quote['recurring_rub']} ₽ за 30 дней "
                                   "в пересчёте на время акции. Итоговую стоимость подключения уточнит специалист.")
    elif status == "installed":
        note = "Вы подтвердили, что терминал установлен. Для гигабитного подключения нужен его гигабитный Ethernet-порт."
    elif status == "installed_gigabit":
        note = "По условиям примера в этой учебной квартире уже установлен оптический терминал с гигабитным Ethernet-портом."
    else:
        return
    view["optical_terminal"] = status
    view["optical_note"] = note
    if view.get("quote"):
        view["quote"]["optical_terminal"] = status
