"""Read-only explanations of data rates and ideal transfer time in decimal units."""

import math
import re
import unicodedata


NUMBER = r"(?<![\d.,-])(\d{1,6}(?:[.,]\d{1,3})?)(?![\d.,])"
BITS = r"(?:мбит\w*|мегабит\w*|mbit\w*|mbps)"
BYTES = r"(?:мб\s*/\s*с|мегабайт\w*|mb/s)"
GIGABYTES = r"(?:гб|гигабайт\w*|gb)\b"
GIBIBYTES = r"(?:гиб|гибибайт\w*|gib)\b"
TIME_BUDGET = re.compile(r"\b(?:за|улож\w*\s+в)\s+(\d{1,3}(?:[.,]\d+)?)\s*"
                         r"(мин(?:ут\w*)?|ч(?:ас\w*)?)\b(?:\s+(\d{1,2})\s*мин(?:ут\w*)?\b)?")


def _number(match):
    return float(match[1].replace(",", "."))


def _format(value):
    return f"{value:,.3f}".rstrip("0").rstrip(".").replace(",", " ").replace(".", ",")


def _duration(seconds):
    seconds = math.ceil(seconds)
    h, rest = divmod(seconds, 3600)
    m, s = divmod(rest, 60)
    pieces = []
    if h:
        pieces.append(f"{h} ч")
    if m:
        pieces.append(f"{m} мин")
    if s or not pieces:
        pieces.append(f"{s} с")
    return " ".join(pieces)


def answer(text, quote):
    raw = unicodedata.normalize("NFKC", text)
    # Retain the Byte/bit distinction before normalising the original message.
    raw = re.sub(r"(?<![a-zA-Z])MB(?:/s|ps)\b", "МБ/с", raw)
    raw = re.sub(r"(?<![a-zA-Z])Mb(?:/s|ps)\b", "Мбит/с", raw)
    t = raw.casefold().replace("ё", "е")
    bit = re.search(NUMBER + r"\s*" + BITS, t)
    byte = re.search(NUMBER + r"\s*" + BYTES, t)
    wants_bytes = bool(byte and re.search(r"\b(?:хочу|нужн\w*|надо)\b", t)
                       and re.search(r"мб\s*/\s*с|мегабайт\w*\s+в секунду", t))
    if wants_bytes and not bit:
        value = _number(byte)
        return (f"Для загрузки {_format(value)} МБ/с нужна скорость не меньше {_format(value * 8)} Мбит/с "
                "даже в идеальных условиях. Подтвердите, вы имели в виду мегабайты в секунду?"), ["units"]
    if not re.search(r"[?]|\b(?:сколько|какая|переведи\w*|посчита\w*|чем отлич\w*|объясни\w*|почему)\b", t):
        return None
    file = re.search(NUMBER + r"\s*(" + GIGABYTES + "|" + GIBIBYTES + ")", t)
    if file and re.search(r"скач\w*|загру\w*|кача\w*|установ\w*|переда\w*|времен\w*|минут\w*", t):
        sources = ["units"]
        binary = bool(re.fullmatch(GIBIBYTES, file[2]))
        size = _number(file)
        megabits = size * (2**30 if binary else 10**9) * 8 / 10**6
        unit = "ГиБ" if binary else "ГБ"
        budget = TIME_BUDGET.search(t)
        deadline = None
        target = ""
        if budget:
            deadline = _number(budget) * (3600 if budget[2].startswith("ч") else 60) + 60 * int(budget[3] or 0)
            if deadline > 0:
                target = f"Чтобы скачать {_format(size)} {unit} за {_duration(deadline)}, нужна средняя скорость не ниже {_format(megabits / deadline)} Мбит/с. "
        mbps = _number(bit) if bit else None
        if mbps == 0:
            return target + "При нулевой скорости загрузка не идёт.", sources
        if mbps is None or re.search(r"\b(?:с моим|с этим роутером|через мой|на моем|у меня)\b", t):
            if not quote.get("offer_id"):
                return target + "Для оценки уточните скорость тарифа в Мбит/с и модель роутера. Можно также указать измеренную скорость загрузки.", sources
            sources.append(quote["offer_id"])
            wan = quote.get("wan_mbps")
            if not wan:
                return target + "Скорость порта вашего роутера пока неизвестна. Уточните его модель или укажите измеренную скорость в Мбит/с.", sources
            mbps = min(quote["speed_mbps"], wan, quote.get("lan_mbps") or wan, mbps or quote["speed_mbps"])
            sources.append(quote["agreed_router_id"])
        if not mbps:
            return "Для расчёта нужна скорость больше нуля в Мбит/с.", sources
        seconds = megabits / mbps
        timing = (f"Для {_format(size)} {unit} при {_format(mbps)} Мбит/с расчётное время — {_duration(seconds)}. ")
        if deadline and seconds > deadline:
            timing += "В указанный срок при такой скорости не уложиться. "
        return target + timing + "Это оценка при постоянно полной скорости. По Wi-Fi, при загруженном сервере или одновременных скачиваниях потребуется больше времени.", sources
    if not re.search(BITS, t) or not re.search(BYTES, t):
        return None
    if bit and (not byte or bit.start() < byte.start()):
        value = _number(bit)
        return f"{_format(value)} Мбит/с = {_format(value / 8)} МБ/с. Это теоретический предел загрузки до накладных расходов сети.", ["units"]
    if byte:
        value = _number(byte)
        return f"{_format(value)} МБ/с = {_format(value * 8)} Мбит/с. Каждый байт содержит восемь битов.", ["units"]
    return "Мбит/с — мегабиты в секунду, МБ/с — мегабайты в секунду. Один байт содержит восемь битов. Например, 100 Мбит/с соответствуют 12,5 МБ/с.", ["units"]
