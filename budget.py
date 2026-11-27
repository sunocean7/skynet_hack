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


def parse(text):
    """Return a sparse trusted field. None explicitly clears the existing cap."""
    t = text.casefold().replace("ё", "е")
    if REMOVE.search(t) and not re.search(r"\bне\s+(?:сним|убир|отмен)", t):
        return {"monthly_budget_rub": None}
    if not PERIOD.search(t):
        return {}
    match = CEILING.search(t)
    if not match:
        return {}
    tail = t[match.end():]
    if re.match(r"\s*(?:тыс|миллион|мбит|мегабит|гбит|мб|гб|устройств|звонк|минут|дн)", tail):
        return {}
    if not re.match(r"\s*(?:₽|руб\w*|р\.|в месяц|за месяц|ежемесячно|за 30 дн|/\s*мес)", tail):
        return {}
    return {"monthly_budget_rub": int(re.sub(r"\s", "", match["amount"]))}
