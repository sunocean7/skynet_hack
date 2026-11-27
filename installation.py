"""Explicit requested connection dates in the dated demo, with month-only requests kept as months."""

from calendar import monthrange
from datetime import date, timedelta
import re


MONTHS = ("январ", "феврал", "март", "апрел", "ма", "июн", "июл", "август", "сентябр", "октябр", "ноябр", "декабр")
MONTH = r"январ[ьяе]|феврал[ьяе]|март[ае]?|апрел[ьяе]|ма[йея]|июн[ьяе]|июл[ьяе]|август[ае]?|сентябр[ьяе]|октябр[ьяе]|ноябр[ьяе]|декабр[ьяе]"


def requested(text, reference, has_previous=False):
    t = text.casefold().replace("ё", "е")
    task = re.search(r"подключ(?:ение|ени[яеи]|иться|ите|ить|аться|аемся|усь|имся)|переезжа\w*|переезд\w*|монтаж\w*", t)
    correction = has_previous and re.search(r"перенес\w*|исправ\w*|поправк\w*|новая дата|давайте|точнее", t)
    if not (task or correction):
        return None
    if re.search(r"\b(?:оплач\w*|спиш\w*|плачу|купил\w*|подключилс[ья])\b", t) and not correction:
        return None
    reference = date.fromisoformat(reference)
    match = re.search(r"\b(\d{1,2})[./](\d{1,2})[./](20\d{2})\b", t)
    if match:
        d, m, y = map(int, match.groups())
    else:
        match = re.search(r"\b(?:(\d{1,2})\s+)?(" + MONTH + r")(?:\s+(20\d{2}))?\b", t)
        if not match:
            return None
        m = next(i for i, name in enumerate(MONTHS, 1) if match[2].startswith(name))
        y = int(match[3]) if match[3] else reference.year + int(m < reference.month)
        d = int(match[1]) if match[1] else 0
    try:
        value = date(y, m, d or 1)
    except ValueError:
        return None
    if re.search(r"\bпосле\s*$", t[:match.start()]):
        value += timedelta(days=1 if d else monthrange(y,m)[1])
    return value.isoformat() if d else value.strftime("%Y-%m")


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
