"""Read a visitor's explicit 30-day ruble ceiling, keeping questions reversible."""

import re


PERIOD = re.compile(r"\b(?:в|за|на|кажд\w*)\s+(?:один\s+)?месяц\w*\b|ежемесяч\w*|за\s+30\s+дн|/\s*мес")
AMOUNT = r"(?P<amount>\d{1,3}(?:[ \u202f\u00a0]\d{3})+|\d{1,6})(?![\d.,])"
CEILING = re.compile(r"\b(?:до|не (?:больше|более|дороже|выше)|потолок|максимум|"
                     r"бюджет|лимит|укладываюсь в|уложиться в|готов[аы]? (?:тратить|платить))"
                     r"\s*(?:(?:у меня|в районе|примерно|всего|составляет|это)\s*)?[:=—-]?\s*"+AMOUNT,
                     re.IGNORECASE)
REMOVE = re.compile(r"\b(?:сними(?:те)?|убери(?:те)?|отмени(?:те)?)\s+(?:ограничение\s+(?:по|на)\s+бюджет\w*|"
                    r"(?:мой\s+)?(?:денежный\s+)?лимит|(?:месячный\s+)?бюджет)|"
                    r"\b(?:бюджет|лимит)\s+(?:теперь\s+)?(?:не ограничен|без ограничений)|\bбез ограничения бюджета")

FEE = re.compile(r"\b(?:монтаж\w*|установк\w*|подключени\w*)\b")
FEE_RELEASE = re.compile(r"\b(?:снимаю|снимаем|снимите|отменяю|уберите)\s+(?:свой\s+)?(?:ограничени\w*|лимит|потолок)\b|"
                         r"\bбез (?:ограничения|лимита)\b")
CLAUSES = re.compile(r"[;!?]|\.(?!\d)|,\s*(?=(?:а|но|и|ежемесячно|на тариф|в месяц|за монтаж)\b)|"
                     r"\s+и\s+(?=(?:в месяц|за монтаж|на установку|за подключение)\b)")
HYPOTHESIS = re.compile(r"\b(?:если|гипотетически)\b|(?:^|[.,;!?]\s*|давайте\s+)допустим\b", re.I)


def connection_fee_change(text, quoted_fee=None):
    """A cap on the installation fee is independent of the 30-day tariff and the full first payment."""
    words = text.casefold().replace("ё", "е")
    change = {}
    for clause in CLAUSES.split(words):
        if re.search(r"\b(?:если|гипотетически|можно ли)\b|^\s*(?:ну\s+)?допустим\b", clause):
            continue
        if FEE_RELEASE.search(clause) and (FEE.search(clause) or re.search(r"разов\w*\s+(?:плат[её]ж|плат\w*)", clause)):
            if not re.search(r"\bне\s+(?:сним|отмен|убир)", clause):
                change = {"connection_fee_cap_rub": None}
            continue
        if not FEE.search(clause) or PERIOD.search(clause):
            continue
        ceiling = CEILING.search(clause)
        if ceiling and re.match(r"\s*(?:руб\w*|₽|р\b)", clause[ceiling.end():]):
            change = {"connection_fee_cap_rub": int(re.sub(r"\s", "", ceiling["amount"]))}
        elif type(quoted_fee) is int and not re.search(r"\b(?:не|услови\w*|при условии)\b", clause):
            amounts = [int(re.sub(r"\s", "", m["amount"])) for m in
                       re.finditer(AMOUNT + r"\s*(?:руб\w*|₽|р\b)", clause)]
            agrees = re.search(r"\b(?:соглас\w* (?:оплатить|заплатить)|готов\w* оплатить|принимаю стоимость|"
                               r"(?:цен\w*|стоимость|плату).{0,28}\b(?:принимаю|подтверждаю))\b", clause)
            if agrees and (amounts == [quoted_fee] or not amounts and re.search(r"\b(?:по указанной цене|принимаю стоимость|принимаю\s*$|подтверждаю\s*$)", clause)):
                change = {"connection_fee_cap_rub": None}
    return change


def parse(text):
    """Return a sparse trusted field. None explicitly clears the existing cap."""
    t = text.casefold().replace("ё", "е")
    if REMOVE.search(t) and not re.search(r"\bне\s+(?:сним|убир|отмен)", t):
        return {"monthly_budget_rub": None}
    monthly_clauses = [clause for clause in CLAUSES.split(t) if PERIOD.search(clause)]
    if not monthly_clauses:
        return {}
    # A sentence may state a separate maximum for installation before the monthly price.
    t = next((clause for clause in monthly_clauses if CEILING.search(clause)), "")
    match = CEILING.search(t)
    if not match:
        return {}
    tail = t[match.end():]
    if re.match(r"\s*(?:тыс|миллион|мбит|мегабит|гбит|мб|гб|устройств|звонк|минут|дн)", tail):
        return {}
    if not re.match(r"\s*(?:₽|руб\w*|р\.|в месяц|за месяц|ежемесячно|за 30 дн|/\s*мес)", tail):
        return {}
    return {"monthly_budget_rub": int(re.sub(r"\s", "", match["amount"]))}
