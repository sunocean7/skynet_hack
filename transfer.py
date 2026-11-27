"""Read-only explanations of data rates and ideal transfer time in decimal units."""

import math
import re
import unicodedata


NUMBER = r"(?<![\d.,-])(\d{1,6}(?:[.,]\d{1,3})?)(?![\d.,])"
BITS = r"(?:мбит\w*|мегабит\w*|mbit\w*|mbps)"
BYTES = r"(?:мб\s*/\s*с|мегабайт\w*|mb/s)"
GIGABYTES = r"(?:гб|гигабайт\w*|gb)\b"
GIBIBYTES = r"(?:гиб|гибибайт\w*|gib)\b"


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
    if file and re.search(r"скача\w*|загру\w*|кача\w*|установ\w*|переда\w*|времен\w*|минут\w*", t):
        sources = ["units"]
        mbps = _number(bit) if bit else None
        if mbps is None or re.search(r"\b(?:с моим|с этим роутером|через мой|на моем|у меня)\b", t):
            if not quote.get("offer_id"):
                return "Для оценки уточните скорость тарифа в Мбит/с и модель роутера. Можно также указать измеренную скорость загрузки.", sources
            sources.append(quote["offer_id"])
            wan = quote.get("wan_mbps")
            if not wan:
                return "Скорость порта вашего роутера пока неизвестна. Уточните его модель или укажите измеренную скорость в Мбит/с.", sources
            mbps = min(mbps or quote["speed_mbps"], wan)
            sources.append(quote["agreed_router_id"])
        if not mbps:
            return "Для расчёта нужна скорость больше нуля в Мбит/с.", sources
        binary = bool(re.fullmatch(GIBIBYTES, file[2]))
        size = _number(file)
        seconds = size * (2**30 if binary else 10**9) * 8 / (mbps * 10**6)
        unit = "ГиБ" if binary else "ГБ"
        return (f"Для {_format(size)} {unit} при {_format(mbps)} Мбит/с расчётное время — {_duration(seconds)}. "
                "Это оценка при постоянно полной скорости. По Wi-Fi, при загруженном сервере или одновременных скачиваниях потребуется больше времени."), sources
    if not re.search(BITS, t) or not re.search(BYTES, t):
        return None
    if bit and (not byte or bit.start() < byte.start()):
        value = _number(bit)
        return f"{_format(value)} Мбит/с = {_format(value / 8)} МБ/с. Это теоретический предел загрузки до накладных расходов сети.", ["units"]
    if byte:
        value = _number(byte)
        return f"{_format(value)} МБ/с = {_format(value * 8)} Мбит/с. Каждый байт содержит восемь битов.", ["units"]
    return "Мбит/с — мегабиты в секунду, МБ/с — мегабайты в секунду. Один байт содержит восемь битов. Например, 100 Мбит/с соответствуют 12,5 МБ/с.", ["units"]
