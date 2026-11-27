"""Published regular tariff passes and charges for a new connection."""

import re


# The paired options share the advertised pass price. Their connection fees differ.
PASS_PRICES = {
    code: dict(zip((90, 180, 365), prices))
    for codes, prices in (
        (("T100", "T250"), (2400, 4500, 8400)),
        (("T400", "T500"), (2850, 5400, 10200)),
        (("T800", "T1000"), (3300, 6300, 12000)),
    ) for code in codes
}
ADVERTISED_MONTHS = {90: 3, 180: 6, 365: 12}
TERMS = (30, *ADVERTISED_MONTHS)


class SelectionError(ValueError):
    """The guest requested a term without an eligible, unambiguous regular plan."""


def pass_cost(code, days, regular_fee):
    payment = PASS_PRICES.get(code, {}).get(days)
    if payment is None:
        return None
    connection = regular_fee if days == 90 and code in ("T400", "T800") else 0
    return {"payment_days": days, "prepayment_rub": payment, "connection_rub": connection,
            "recurring_rub": payment // ADVERTISED_MONTHS[days]}


def requested_term(statement):
    """Require an affirmative payment choice. Price questions only show an estimate."""
    if not statement:
        return None
    text = statement.casefold().replace("ё", "е")
    if not re.search(r"\?|\b(?:если|не отмен|не убир)", text) and re.search(
            r"\b(?:отмени(?:те)?|отменяю|убери(?:те)?|сними(?:те)?)\s+(?:длинный\s+|годовой\s+)?абонемент\w*|"
            r"\b(?:верни(?:те)?|возвращаюсь|переходим|перехожу)\s+(?:на |к )?(?:помесячн\w*|ежемесячн\w*)", text):
        return 30
    if re.search(r"\b(?:если|можно ли|сколько|предположим|допустим|не хочу|не буду|не готов\w*|не беру)\b|\?", text):
        return None
    request = re.search(r"\b(?:выбираю|выберите|возьму|беру|оформим|оформите|хочу|готов[аы]?|буд[уе]м?|давайте)\s+(?:[\w-]+\s+){0,4}?(?:абонемент\w*|(?:за)?платить|(?:за)?плачу|оплат\w*|плат\w*|тариф\w*)", text)
    if not request:
        return None
    return mentioned_term(text)


def mentioned_term(text):
    terms = set()
    for days, words in ((30, r"30\s*(?:дн|сут)|помесячно|ежемесячно|(?:на|за) месяц\b"),
                        (90, r"90\s*(?:дн|сут)|квартал|(?:три|3) месяц"),
                        (180, r"180\s*(?:дн|сут)|полгода|(?:шесть|6) месяц"),
                        (365, r"365\s*(?:дн|сут)|(?:на|за) год\b|годов\w*|(?:двенадцать|12) месяц")):
        if re.search(words, text):
            terms.add(days)
    return terms.pop() if len(terms) == 1 else None
