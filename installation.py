"""Explicit requested connection dates in the dated demo, with month-only requests kept as months."""

from calendar import monthrange
from datetime import date, timedelta
import re


MONTHS = ("январ", "феврал", "март", "апрел", "ма", "июн", "июл", "август", "сентябр", "октябр", "ноябр", "декабр")
MONTH = r"январ[ьяе]|феврал[ьяе]|март[ае]?|апрел[ьяе]|ма[йея]|июн[ьяе]|июл[ьяе]|август[ае]?|сентябр[ьяе]|октябр[ьяе]|ноябр[ьяе]|декабр[ьяе]"
UNCONFIRMED = "unconfirmed"
WINDOW = re.compile(
    rf"\b(?:(?P<day>\d{{1,2}})[./](?P<month>\d{{1,2}})(?:[./](?P<year>20\d{{2}}))?"
    rf"|(?:(?P<named_day>\d{{1,2}})(?:-?(?:го|е|ое))?\s+)?(?P<named_month>{MONTH})(?:\s+(?P<named_year>20\d{{2}}))?"
    r"|(?P<relative>послезавтра|завтра|сегодня)"
    r"|через\s+(?:(?P<count>\d{1,3}|одну|один|две|два|три)\s+)?(?P<unit>недел\w*|день|дня|дней))\b"
)


def _as_iso(match, reference, after):
    if match["relative"]:
        offset = {"сегодня": 0, "завтра": 1, "послезавтра": 2}[match["relative"]]
        return (reference + timedelta(days=offset)).isoformat()
    if match["unit"]:
        words = {"одну": 1, "один": 1, "две": 2, "два": 2, "три": 3}
        count = match["count"] or "1"
        days = int(count) if count.isdigit() else words[count]
        return (reference + timedelta(days=days * (7 if match["unit"].startswith("недел") else 1))).isoformat()
    month = (int(match["month"]) if match["month"] else
             next(i for i, name in enumerate(MONTHS, 1) if match["named_month"].startswith(name)))
    year = int(match["year"] or match["named_year"] or reference.year + int(month < reference.month))
    day = int(match["day"] or match["named_day"] or 0)
    try:
        value = date(year, month, day or 1)
    except ValueError:
        return UNCONFIRMED
    if after:
        value += timedelta(days=1 if day else monthrange(year, month)[1])
    return value.isoformat() if day else value.strftime("%Y-%m")


def requested(text, reference, has_previous=False):
    t = text.casefold().replace("ё", "е")
    # A move, key handover or payment can have its own date. When the
    # connection is explicitly dated, these separate events are not options.
    segments = re.split(r";|(?<=[!?])\s+|(?<=\.)\s+|,\s*(?=(?:а|но)\s+)", t)
    if any(re.search(r"подключ\w*|монтаж\w*", s) and WINDOW.search(s) for s in segments):
        t = "; ".join(s for s in segments if re.search(r"подключ\w*|монтаж\w*", s) or not re.search(
            r"ключи|забирать ключ|забира\w* ключ|передач\w* ключ|получ\w* ключ|переезд|переезжа\w*|оплат\w*", s))
    task = re.search(r"подключ(?:ение|ени[яеи]|иться|ите|ить|аться|аемся|усь|имся)|переезжа\w*|переезд\w*|монтаж\w*", t)
    correction = has_previous and (re.search(r"перенес\w*|исправ\w*|поправк\w*|новая дата|давайте|точнее|"
                                             r"\b(?:мне|нам)\s+(?:подходит|удобн\w*)\b|\b(?:выбираю|запишите|согласен на|согласна на)\b", t)
                                   or WINDOW.fullmatch(t.strip(" .!")))
    if not (task or correction):
        return None
    if re.search(r"\b(?:оплач\w*|спиш\w*|плачу|купил\w*|подключилс[ья])\b", t) and not correction:
        return None
    reference = date.fromisoformat(reference)
    dates = []
    last = 0
    for match in WINDOW.finditer(t):
        prefix = t[last:match.start()]
        last = match.end()
        if re.search(r"\b(?:точнее|перенес\w* на|вместо этого|а лучше)\s*$", prefix):
            dates.clear()
        if not re.search(r"\b(?:не|вместо)\s*(?:на\s+)?$", prefix):
            dates.append(_as_iso(match, reference, bool(re.search(r"\bпосле\s*$", prefix))))
    if not dates:
        return UNCONFIRMED if last else None
    return dates[0] if len(set(dates)) == 1 else UNCONFIRMED


def eligible(window, offer):
    if not offer["promo_days"]:
        return True
    # The three approved November campaign cards share this opening date.
    first, last = "2026-11-01", offer["promo_end"]
    if len(window) == 7:
        return first[:7] <= window <= last[:7]
    return first <= window <= last


def label(window):
    return ".".join(reversed(window.split("-")))
