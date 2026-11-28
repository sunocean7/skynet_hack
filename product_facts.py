"""Retrieve versioned equipment facts from the team's offline catalogue snapshot."""
import json
from pathlib import Path
import re

from device_text import DEVICE_PATTERN, unmatched_device


CATALOGUE = Path(__file__).with_name("rag-data") / "catalog.json"
PRODUCT_ROWS = [chunk for chunk in json.loads(CATALOGUE.read_text(encoding="utf-8"))["chunks"]
                if chunk["source"]["path"] == "PRODUCT_RAG.md" and chunk["source"]["line_start"] <= 37]
ROWS = {chunk["data"]["Параметр"]: chunk for chunk in PRODUCT_ROWS if "Параметр" in (chunk["data"] or {})}
PRICE_ROW = next(chunk for chunk in PRODUCT_ROWS if (chunk["data"] or {}).get("product_id") == "cudy-wr3000")
FIELDS = (
    ("Питание", r"\b(?:питани\w*|напряжени\w*|вольт\w*|ампер\w*|ток)\b"),
    ("Антенны", r"\bантенн\w*\b"),
    ("Размещение", r"\bнастенн\w*|\b(?:закреп\w*|креп\w*|повес\w*|веша\w*|монтир\w*|установ\w*)\b.{0,24}\bстен\w*"),
    ("Ethernet-порты RJ‑45", r"\b(?:порт\w*|разъем\w*|wan|lan|rj-?45)\b"),
    ("Остатки, срок гарантии и доставка", r"\b(?:наличи\w*|остатк\w*|склад\w*|достав\w*|гаранти\w*)\b"),
    ("Аренда и рассрочка WR3000", r"\b(?:аренд\w*|рассрочк\w*|напрокат)\b"),
    ("Комплектация поставки SkyNet", r"\b(?:комплектаци\w*|в комплекте|в коробке|в поставке)\b"),
)
ACCESSORY_DETAIL = re.compile(r"\b(?:poe|usb|полярност\w*|диаметр\w*|штекер\w*|шаг креп\w*|"
                              r"между отверстиями|dbi|дби|коэффициент усиления|размер разъема)\b")
SOURCES = {
    "1": ("Cudy · WR3000 1.0", "https://www.cudy.com/products/wr3000-1-0"),
    "2": ("Cudy · WR3000 2.0", "https://www.cudy.com/products/wr3000-2-0"),
    "shop": ("SkyNet · предложение Cudy WR3000", "https://skynet.ru/internet/oborudovanie/Cudy-WR3000/"),
}
VERSION = re.compile(r"^\s*[,(/-]?\s*(?:(?:v(?:er(?:sion)?)?|ревизи[яи]|верси[яи])\.?\s*[:№]?\s*)?"
                     r"(\d+(?:[.,]\d+)?)\b")
OTHER_MAKE = re.compile(r"\b(?:archer|арчер|deco|деко|asus|keenetic|кинетик|xiaomi|сяоми|tenda|mikrotik)\b")


def answer(q, state):
    fields = [name for name, pattern in FIELDS if re.search(pattern, q)]
    discount = re.search(r"\bскидк\w*\b", q) and re.search(r"\b(?:покупк\w*|роутер\w*|wr\s*-?\s*3000)\b", q)
    if not fields and not discount:
        return None
    if "?" not in q and not re.search(r"\b(?:како\w*|кака\w*|каки\w*|сколько|подскаж\w*|можно ли)\b", q):
        return None
    models = list(DEVICE_PATTERN.finditer(q))
    if OTHER_MAKE.search(q) or unmatched_device(q, models) or any(m.lastgroup != "CUDY_WR3000" for m in models):
        if any(field in ("Питание", "Антенны", "Размещение") for field in fields):
            return {"topic": "unverified_device", "text": "Для указанной модели в нашей базе нет проверенных сведений "
                    "об этой характеристике. Подскажите её точное обозначение и аппаратную версию с наклейки.",
                    "sources": []}
        return None
    if not models:
        refers_to_router = re.search(r"\b(?:мо\w* роутер\w*|у роутера|эт\w* роутер\w*|у него|у него же|в нем|его антенн\w*)\b", q)
        if state.get("router") != "CUDY_WR3000" or not refers_to_router or re.search(r"\b(?:cudy|куди)\s+\w+", q):
            return None
    rev = VERSION.match(q[models[0].end():]) if models else None
    revision = rev[1].replace(",", ".") if rev else None
    if revision and revision not in ("1", "1.0", "2", "2.0"):
        return {"topic": "unverified_device", "text": "В справочнике проверены Cudy WR3000 версий 1.0 и 2.0. "
                "Для другой версии уточните характеристики по полному обозначению с наклейки.",
                "sources": [{"title": title, "url": url} for title, url in (SOURCES["1"], SOURCES["2"])]}
    fragments, links, positions = [], [], []
    if discount:
        fields.append("Цена покупки")
    for name in fields:
        row = PRICE_ROW if name == "Цена покупки" else ROWS[name]
        value = row["data"].get("Значение")
        if name == "Цена покупки":
            fragments.append(f"В карточке SkyNet цена покупки {row['data']['Цена покупки, ₽']} ₽. "
                             "Сведений о скидке на устройство в карточке нет.")
            keys = ["shop"]
        elif value is None:
            fragments.append(f"Условия SkyNet по пункту «{name}» уточнит оператор.")
            keys = ["shop"]
        else:
            fragments.append(f"{name} — {value}.")
            keys = [revision[0]] if revision else ["1", "2"]
        for key in keys:
            title, url = SOURCES[key]
            if not any(link["url"] == url for link in links):
                links.append({"title": title, "url": url, "checked_at": row["snapshot_date"]})
        src = row["source"]
        positions.append({"id": row["id"], "path": src["path"], "line_start": src["line_start"], "line_end": src["line_end"]})
    if ACCESSORY_DETAIL.search(q):
        fragments.append("Для указанной дополнительной характеристики в этой записи нет подтверждения.")
    prefix = f"Cudy WR3000 {revision}" if revision else "Cudy WR3000 версий 1.0 и 2.0"
    return {"topic": "product_specification", "text": prefix + ". " + " ".join(fragments), "sources": links,
            "trace": {"mode": "catalog", "catalogue": "rag-data/catalog.json",
                      "passage_ids": [item["id"] for item in positions], "positions": positions}}
