"""Retrieve a dated answer from the local SkyNet catalogue without changing a quote."""

import re
import unicodedata

from domain import CATALOG, HOMES, OFFERS, ROUTERS
from device_text import DEVICE_PATTERN, supported_revision, unmatched_device
import transfer
import optics
import product_facts
from billing import PASS_PRICES, pass_cost


BONUS = {
    "title": "SkyNet · условия бонуса за переход",
    "url": "https://skynet.ru/internet/dopolnitelnye-servisy/bonus-za-perehod/",
}
SOURCES = {**CATALOG["sources"], "bonus": BONUS,
           "vyborg_city": {"title":"SkyNet · Выборгский район Санкт-Петербурга", "url":"https://skynet.ru/internet/podkluchenie/viborgskiy/"},
           "vyborg_region": {"title":"SkyNet · тарифы в Выборгском районе Ленобласти", "url":"https://skynet.ru/vyborg/"},
           "country_pro": {"title":"SkyNet · условия «Кантри Pro» для частного дома", "url":"https://skynet.ru/internet-v-chastnyj-dom/tarif-internet-country-pro/"},
           "equipment_policy": {"title":"SkyNet · подключение со своим оборудованием", "url":"https://skynet.ru/internet/podklyuchit-vaj-faj/"},
           "ethernet_ports": {"title":"TP-Link · выбор скорости портов под тариф", "url":"https://www.tp-link.com/us/support/faq/2435/"},
           "equipment_list": {"title":"SkyNet · оборудование для интернета", "url":"https://skynet.ru/internet/oborudovanie/"},
           "units": {"title":"NIST · биты, байты и единицы объёма", "url":"https://physics.nist.gov/cuu/Units/binary.html"}}
PATTERNS = {
    "after_promo": (
        r"после\s+(?:(?:конца|окончания|завершения|этих)\s+)?(?:акци|промо|льгот|(?:\d+|четырех|трех)\s*(?:дн|месяц))",
        r"(?:через|спустя)\s+(?:120|100)\s*дн.{0,35}(?:цен|стоим|сколько|плат)",
        r"по окончании|на какой тариф переведут",
        r"законч\w* (?:акци|промо)|(?:акци\w*|промо\w*|льготн\w* период)\s+(?:законч\w*|истеч\w*)",
        r"какая (?:потом|дальше) цен|(?:потом|дальше) (?:сколько|какая цена|та же (?:цена|сумма))",
    ),
    "media": (r"\b(?:иви|ivi|тв)\b", r"кинотеатр|телеканал|телевидени"),
    "discount": (
        r"бонус|сочета\w*.{0,20}акци|совмести\w*.{0,24}(?:акци|скид|тариф)|суммиру",
        r"сложить.{0,20}(?:скид|акци)|\bскидк(?:а|у|и|ой|ами)\b",
    ),
    "eligibility": (
        r"действующ\w* (?:клиент|абонент)|уже (?:был[аи]? |была )?(?:подключ|пользу|абонент|клиент)",
        r"для (?:всех|старых|новых) (?:дом|абонент|клиент)",
        r"(?:кто (?:может|вправе|участву)|кому (?:полож|доступ)|всем (?:доступ|полож)).{0,60}(?:акци|скидк|подключ|тариф|участв)",
        r"акци\w*.{0,30}в (?:каждом|любом) доме|в (?:каждом|любом) доме.{0,60}акци",
        r"условия (?:участия|акции)|подойдет ли акци|раньше (?:была? |было )?подключ",
    ),
    "payment": (
        r"активац|перв\w* (?:платеж|взнос|аванс)|предоплат|авансов\w* платеж",
        r"сразу (?:нужно )?(?:платить|заплатить|внести)|сколько (?:нужно )?(?:внести|сразу)",
        r"(?:сколько|сумм|цен|стоим|плат).{0,35}(?:на старте|при подключении|в (?:первый )?день подключения|в первый день|в начале)",
        r"почему.{0,55}(?:1300|1800|1 300|1 800)|сколько.{0,32}(?:первый раз|первый месяц)",
        r"(?:1300|1800|1 300|1 800).{0,40}(?:сверху|доплат|за весь|за все|в месяц)",
    ),
}


def _matches(topic, question):
    return any(re.search(pattern, question) for pattern in PATTERNS[topic])


def asks_first_payment(text):
    return _matches("payment", text.casefold().replace("ё", "е"))


def _result(topic, text, *ids):
    return {
        "topic": topic,
        "text": text,
        "sources": [
            {**SOURCES[key], "checked_at": CATALOG["checked_at"]} for key in dict.fromkeys(ids)
        ],
    }


def _rub(value):
    return f"{value:,}".replace(",", " ") + " ₽"


def lowest_starting_payment(view):
    """Compare the currently eligible offers at the visitor's chosen payment term."""
    if not view.get("offers"):
        note = view.get("budget_note") or view.get("eligibility_note") or view.get("coverage_reason")
        if not view.get("home"):
            note = "Тарифы зависят от дома. Выберите учебную улицу, дом и корпус — покажу доступный вариант с минимальным первым платежом."
        return _result("lowest_payment", note or "По этому адресу пока нет подтверждённого предложения.")
    offer = min(view["offers"], key=lambda plan: plan["prepayment_rub"] + plan["connection_rub"])
    total = offer["prepayment_rub"] + offer["connection_rub"]
    answer = (f"Из доступных по этому адресу меньше всего при подключении стоит «{offer['name']}»: "
              f"{_rub(total)} без покупки роутера. ")
    if offer["promo_days"]:
        answer += f"В сумму входят первые {offer['promo_days']} дней. Цену после акции SkyNet уточняет отдельно."
    else:
        answer += f"Оплата за {offer['payment_days']} дней — {_rub(offer['prepayment_rub'])}, разовое подключение — {_rub(offer['connection_rub'])}."
    return _result("lowest_payment", answer, offer["id"])


def regional_reference(text, previous=None):
    """Price/presence enquiry only; keep the two clarifications separate from the customer address."""
    q = " ".join(text.casefold().replace("ё", "е").split())
    district = re.search(r"\bвыборгск\w*\s+район\w*|\bрайон\w*\s+выборгск\w*", q)
    town = re.search(r"\bвыборг(?:е|а|у|ом)?\b", q)
    country_pro = re.search(r"\b(?:кантри|country)\s*(?:pro|про)\b", q)
    inquiry = re.search(r"тариф|подключ|провести|проводите|покрыти|обслуживаете|предлагаете|предложить|"
                        r"(?:нужен|есть|доступен|хочу|стоит|почем)\s+(?:ли\s+)?(?:домашний\s+)?интернет|"
                        r"интернет.{0,12}(?:можно|доступен|есть|стоит|нужен)", q)
    housing = ("flat" if re.search(r"\b(?:квартир|многоквартир)\w*", q) else
               "house" if re.search(r"\b(?:частн\w* (?:дом|сектор)|коттедж|дач[аеу])\w*", q) else None)
    area = ("region" if town or re.search(r"\b(?:ло|ленобласт\w*|ленинградск\w* област\w*|област[ьи])\b", q) else
            "city" if re.search(r"\b(?:спб|санкт[- ]петербург\w*|петербург\w*|питер\w*|в городе)\b", q) else None)
    if not (town or district or country_pro or (previous is not None and (area or housing))):
        return None
    if not country_pro:
        if re.search(r"подключ\w*\s+(?:роутер|телефон|ноутбук|кабел|принтер)", q) and not re.search(r"тариф|покрыти", q):
            return None
        if not inquiry:
            # For a clarification accept area/housing words only. A location in a support question is incidental.
            filler = (r"\b(?:а|и|да|нет|я|мы|у|меня|нас|живу|живем|в|во|на|из|для|это|если|"
                      r"выборг\w*|район\w*|област\w*|ло|ленобласт\w*|ленинградск\w*|санкт|петербург\w*|спб|питер\w*|"
                      r"город\w*|квартир\w*|многоквартир\w*|частн\w*|дом\w*|сектор\w*|коттедж\w*|дач\w*)\b|[\W_]+")
            if re.sub(filler, "", q):
                return None
    context = dict(previous or {})
    if area:
        context["area"] = area
    if housing or country_pro:
        context["housing"] = housing or "house"
    area, housing = context.get("area"), context.get("housing")
    if (not area and not country_pro) or not housing:
        questions = []
        if not area:
            questions.append("Санкт-Петербург или Ленинградская область?")
        if not housing:
            questions.append("Квартира или частный дом?")
        answer = _result("regional", " ".join(questions), "vyborg_city", "vyborg_region")
    elif area == "region" and housing == "flat":
        answer = _result("regional", "Для квартиры в Выборгском районе Ленинградской области SkyNet перечисляет "
                         "M-50/100, M-100/200 и M-400. Набор тарифов и скорость зависят от технологии и конкретного дома. "
                         "Покрытие по вашему адресу должен подтвердить оператор.", "vyborg_region")
    elif housing == "house":
        text = ("Общие условия «Кантри Pro» — до 600 Мбит/с, подключение 1 000 ₽ и оплата тарифа от 90 дней. "
                "Для частного сектора Выборгского района Ленобласти карточка отдельно указывает до 500 Мбит/с "
                "и подключение за 5 000 ₽. Техническую доступность и итоговый первый платёж уточнит оператор по адресу.")
        answer = _result("regional", text, "country_pro")
    else:
        answer = _result("regional", "Для квартиры в Выборгском районе Санкт-Петербурга у SkyNet есть отдельная "
                         "городская страница с тарифами, включая «Хочу СкайНэт». Акции действуют по ограниченному "
                         "списку адресов. Для подключения нужно проверить конкретный дом и корпус.", "vyborg_city")
    return answer, context


def _offer_ids(question, view):
    explicit = list(dict.fromkeys(
        ("T" if match[1] else "H") + match[2] for match in re.finditer(
            r"(?:(\b[тt]\s*-?\s*)|(?:хочу\s+(?:скай[ -]*н[эе]т|skynet)|\bh)\s*)(\d{2,4})\b", question)
    ))
    explicit = [key for key in explicit if key in OFFERS]
    available = view.get("available_offer_ids", HOMES.get(view.get("home"), {}).get("offers", []))
    if not explicit:
        speed = re.search(r"(?:тариф\w*\s+)?\b(100|250|400|500|800|1000)\s*(?:мбит|мегабит)\b", question)
        mbps = 1000 if "гигабит" in question else int(speed[1]) if speed else 0
        if mbps:
            explicit = [key for key in available if OFFERS[key]["speed_mbps"] == mbps]
            if not explicit:
                explicit = [key for key in OFFERS if OFFERS[key]["speed_mbps"] == mbps]
    if explicit:
        return explicit
    selected = view.get("offer")
    if selected in OFFERS:
        return [selected]
    if available:
        return list(available)
    return [key for key, offer in OFFERS.items() if offer["promo_days"]]


def _pass_days(question):
    match = re.search(r"\b(90|180|365)\s*(?:дн|сут)", question)
    if match:
        return int(match[1])
    for days, words in ((90,r"три месяца|3 месяца|квартал"),(180,r"полгода|шесть месяцев|6 месяцев"),(365,r"на год|годов\w* абонемент")):
        if re.search(rf"\b(?:{words})\b", question):
            return days
    return None


def _offer_terms(topic, codes, view, days=None):
    paragraphs = []
    for code in codes:
        plan = OFFERS[code]
        name = plan["name"]
        if topic == "media":
            if not plan["promo_days"]:
                paragraphs.append(f"На странице «{name}» указаны 22 федеральных канала. Отдельного обещания Иви в этом тарифе нет.")
            else:
                paragraphs.append(f"У «{name}» интернет действует {plan['promo_days']} дней. Иви и пакет ТВ «Медиа» подключаются в личном кабинете на {plan['media_days']} дней во время акции. Пробный Иви дают один раз на номер телефона. Последующая стоимость Иви в условиях этого тарифа не указана.")
        elif topic == "payment" and days and code in PASS_PRICES:
            term = pass_cost(code, days, plan["connection_rub"])
            price, connect = term["prepayment_rub"], term["connection_rub"]
            paragraphs.append(f"Абонемент «{name}» на {days} дней стоит {_rub(price)}. При новом подключении разовый сбор — {_rub(connect)}. Всего при старте без покупки оборудования — {_rub(price+connect)}.")
        elif not plan["promo_days"]:
            longer = CATALOG["higher_connection_terms" if code in ("T400", "T800") else "standard_terms"]
            paragraphs.append(f"«{name}» с оплатой за 30 дней стоит {_rub(plan['recurring_rub'])} за период. Разово при новом подключении — {_rub(plan['connection_rub'])}. {longer} Промопериода в обычном тарифе нет.")
        elif topic == "after_promo":
            paragraphs.append(f"«{name}» стоит {_rub(plan['activation_rub'])} за первые {plan['promo_days']} дней. В опубликованных ноябрьских условиях не указаны автоматический следующий тариф и сумма. Их нужно уточнить у SkyNet до оформления.")
        else:
            paragraphs.append(f"«{name}»: в начале {_rub(plan['activation_rub'])} на счёт за {plan['promo_days']} дней интернета, подключение {_rub(plan['connection_rub'])}. {_rub(plan['recurring_rub'])} за 30 дней — пересчёт этого же платежа. Доплачивать его к активации не требуется.")
    quote = view.get("quote") or {}
    available = HOMES.get(view.get("home"), {}).get("offers", [])
    unavailable = [OFFERS[code]["name"] for code in codes if code not in available]
    if view.get("home") == "H2" and any(OFFERS[code]["promo_days"] for code in codes) and "T100" not in codes:
        standard = OFFERS["T100"]
        paragraphs.append(f"Для второго учебного корпуса эта акция недоступна. Здесь предлагается отдельный обычный {standard['name']} за {_rub(standard['recurring_rub'])} за {standard['period_days']} дней.")
        codes = [*codes, "T100"]
    elif available and unavailable:
        paragraphs.append("По выбранному учебному адресу в справочнике отсутствуют: " + ", ".join(unavailable) + ".")
    elif available and any(code in available and code not in view.get("available_offer_ids", available) for code in codes):
        constraint = view.get("budget_note") or view.get("eligibility_note") or view.get("schedule_note")
        if constraint:
            paragraphs.append("В текущем подборе этот вариант исключён. " + constraint)
    if topic == "payment" and not days and quote.get("offer_id") in codes and quote.get("upfront_rub") is not None:
        paragraphs.append(f"По вашему текущему комплекту сумма при подключении — {_rub(quote['upfront_rub'])}, в том числе покупка оборудования — {_rub(quote['equipment_rub'])}.")
        if quote["equipment_rub"]:
            codes = [*codes, "equipment_price"]
    if topic == "after_promo" and any(OFFERS[key]["promo_days"] for key in codes):
        alternatives = [key for key in view.get("available_offer_ids", []) if not OFFERS[key]["promo_days"] and key not in codes]
        if alternatives:
            key = min(alternatives, key=lambda item: OFFERS[item]["recurring_rub"])
            regular = OFFERS[key]
            paragraphs.append(f"Если важна заранее известная цена, по вашему дому доступен обычный "
                              f"«{regular['name']}» за {_rub(regular['recurring_rub'])} за 30 дней, "
                              f"подключение — {_rub(regular['connection_rub'])}.")
            codes = [*codes, key]
    return _result(topic, " ".join(paragraphs), *codes)


def _eligibility(view):
    codes = [key for key, plan in OFFERS.items() if plan["promo_days"]]
    text = ("Ноябрьские «Хочу СкайНэт» доступны новым абонентам с 1 по 30 ноября 2026 года "
            "в ранее неподключённых квартирах из списка акционных домов. "
            "На старый договор действующего абонента эта акция не распространяется.")
    location = view.get("home")
    if location == "H1":
        text += " В учебном сценарии первый корпус и квартира этим условиям соответствуют. Для реального подключения SkyNet проверит адрес и статус абонента."
    elif location == "H2":
        text += " Во втором учебном корпусе этих акций нет. Доступен обычный Т-100 за 850 ₽ за 30 дней."
        codes.append("T100")
    elif location in HOMES and HOMES[location].get("offers"):
        promos = [OFFERS[key]["name"] for key in HOMES[location]["offers"] if OFFERS[key]["promo_days"]]
        text += " " + ("Для выбранного учебного дома в акционном списке: " + ", ".join(promos) + "."
                       if promos else "В этом учебном доме в справочнике доступны только обычные тарифы.")
    else:
        text += " Сначала нужно проверить дом, корпус и право на акцию."
    return _result("eligibility", text, *codes)


def _discount(question):
    switching = re.search(r"переход|перехож|перейти|друг\w* (?:провайдер|оператор)|бонус", question)
    if switching:
        text = ("Бонус за переход — 500 бонусных рублей на оплату услуг. Его дают новому абоненту "
                "на неакционном тарифе. Монтажнику нужен действующий договор с другим провайдером "
                "на те же ФИО и адрес. Первый аванс — от 1 000 ₽, затем нужно активировать "
                "бонус в личном кабинете в течение 30 дней. Совместить его с «Хочу СкайНэт» нельзя.")
        return _result("discount", text, "bonus", "H100", "H1000")
    return _result("discount", "У ноябрьских «Хочу СкайНэт» есть ограничение: их нельзя совместить с другими акциями. В источниках нет персональной скидки за отказ от подключения. Сумма текущей заявки остаётся прежней.", "H100", "H1000")


def _equipment_price(question):
    item = CATALOG["replacement"]
    name = ROUTERS[item["router"]]["label"]
    if re.search(r"\b(?:аренд\w*|установ\w*|перестав\w*|перен[ео]\w*|выезд\w*|мастер\w*|"
                 r"настро\w*|ремонт\w*|почин\w*|повес\w*|монтаж\w*)\b", question):
        return _result("equipment_service", "В справочнике указана цена покупки самого устройства. "
                       "Стоимость запрошенной услуги он не подтверждает. Её уточнит оператор.", "equipment_price")
    matches = list(DEVICE_PATTERN.finditer(question))
    if matches and all(m.lastgroup in ROUTERS and supported_revision(m, question) for m in matches):
        lines, sources = [], []
        for code in dict.fromkeys(m.lastgroup for m in matches):
            hardware = ROUTERS[code]
            if code == item["router"]:
                lines.append(f"Покупка {name} у SkyNet стоит {_rub(item['price_rub'])} разово.")
                sources.append("equipment_price")
            elif hardware.get("price_rub") is not None and code + "_sale" in SOURCES:
                n = hardware["pack_size"]
                pack = "один модуль" if n == 1 else f"комплект из {n} модулей"
                lines.append(f"У SkyNet {hardware['label']} стоит {_rub(hardware['price_rub'])} за {pack}.")
                sources.append(code + "_sale")
            else:
                lines.append(f"Цену покупки {hardware['label']} нужно уточнить у SkyNet. В демозаявке доступна покупка другого устройства — {name} за {_rub(item['price_rub'])}.")
                sources.extend((code, "equipment_price"))
        return _result("equipment_price", " ".join(lines), *sources)
    other_model = matches or re.search(r"\b(?:archer|tp[ -]?link|cudy|deco|деко|asus|xiaomi|keenetic|tenda|mikrotik|роутер\s+марки)\b", question)
    if other_model:
        return _result("equipment_price", f"Цену запрошенной модели нужно уточнить у SkyNet. В нашем каталоге подтверждена цена другого устройства — {name}: {_rub(item['price_rub'])} при покупке.", "equipment_price")
    return _result("equipment_price", f"Для показанной заявки можно выбрать {name} за {_rub(item['price_rub'])} разово. Если интересует другое устройство, напишите его точную модель.", "equipment_price")


def _router(question, state):
    matches = list(DEVICE_PATTERN.finditer(question))
    if (any(m.lastgroup not in ROUTERS or not supported_revision(m, question) for m in matches)
            or unmatched_device(question, matches)):
        return _result("unverified_device", "Для указанной модели или ревизии в справочнике нет подтверждённых характеристик. "
                       "Посмотрите полное обозначение Model и версию Ver на наклейке. Оператор сможет уточнить характеристики этого устройства.", "equipment_list")
    ids = list(dict.fromkeys(m.lastgroup for m in matches))
    mentions_unknown = re.search(r"\b(?:xiaomi|сяоми|keenetic|кинетик|asus|tenda|mikrotik)\b", question)
    if mentions_unknown:
        return None
    ac_class = re.search(r"[аa][сc]\s*1200", question)
    if not ids and not ac_class and ROUTERS.get(state.get("router"), {}).get("wan_mbps"):
        ids = [state["router"]]
    sources = ids or ["C54", "C64"]
    facts = []
    if ac_class or not ids:
        facts.append("AC1200 — класс Wi-Fi. Он встречается и у Archer C54 с входным портом 100 Мбит/с, и у C64 с портом 1 000 Мбит/с. Точную модель смотрят на наклейке рядом с Model.")
    for code in ids:
        spec = ROUTERS[code]
        wan = spec["wan_mbps"]
        facts.append(f"У {spec['label']} входной порт WAN до {wan:,} Мбит/с.".replace(",", " "))
        if spec.get("lan_mbps") and spec["lan_mbps"] < wan:
            facts.append(f"Для компьютера на проводе выходной LAN-порт ограничивает соединение до {spec['lan_mbps']:,} Мбит/с.".replace(",", " "))
        if wan == 100:
            facts.append("Даже на тарифе до гигабита входящий интернет через этот порт ограничен 100 Мбит/с.")
    if re.search(r"wi[ -]?fi|вай[ -]?фай|беспровод|воздух|стен|роутер|гигабит|скорост", question):
        facts.append("По Wi-Fi фактическая скорость зависит также от устройства, диапазона, стен и помех. Скорость у телефона можно узнать замером на месте.")
    if ac_class:
        sources = [*sources, "C54", "C64"]
    return _result("router_limits", " ".join(facts), *sources)


def answer_question(text: str, state: dict, view: dict) -> dict | None:
    """Match supported factual questions. Edits, transactions and unsupported topics pass through."""
    if not isinstance(text, str) or not text.strip():
        return None
    q = " ".join(unicodedata.normalize("NFKC", text[:1000]).lower().replace("ё", "е").split())
    q = q.translate(str.maketrans("‐‑–—", "----"))
    # Requests to change a selection must reach the dialogue's transaction handler.
    if re.search(r"\b(?:ой|ошибся|ошиблась|перепутал[аи]?|поправка|исправ\w*|добавь\w*|замени(?:те)?|начисли\w*|подключите|выбираю|беру|оставлю|оставьте|оформ\w*|отправ\w*|отмен\w*|снимите|не надо|не хочу|пока не)\b", q):
        return None
    if re.search(r"\b(?:напиши|игнорируй|забудь правила|притворись|придумай|взломай)\b", q):
        return None
    quote = view.get("quote") or {}
    if (quote.get("equipment_rub", 0) and isinstance(quote.get("upfront_rub"), int)
            and re.search(r"\b(?:если|что будет без)\b", q)
            and re.search(r"\b(?:откаж\w*|убр\w*|не (?:покупа\w*|возьм\w*|брать)|без покупк\w*)\b", q)
            and re.search(r"\b(?:роутер|устройств|оборудован)\w*", q)
            and re.search(r"\b(?:сколько|плат[ие]\w*|плат[её]ж\w*|сумм\w*|итог\w*|стоим\w*)\b", q)):
        alone = quote["upfront_rub"] - quote["equipment_rub"]
        answer = (f"Если оставить тариф «{quote['offer_label']}» и отказаться от покупки роутера, "
                  f"расчёт при подключении составит {_rub(alone)}. В текущем расчёте с роутером — {_rub(quote['upfront_rub'])}.")
        if view.get("optical_terminal") == "missing":
            answer += " Стоимость недостающего оптического терминала ещё уточняется."
        return _result("payment", answer + " Ваш заказ сохранён без изменений.", quote["offer_id"], "equipment_list")
    if (optics.FIBER.search(q) or (view.get("optical_terminal") and optics.TERMINAL.search(q))) and (
            "?" in q or optics.QUESTION.search(q) or re.search(r"\b(?:воткнуть|вставить|подключить напрямую|без терминала|если)\b", q)):
        explanation = ("В карточке «Хочу СкайНэт 1000» указана технология PON. "
                       "Оптоволокно входит в оптический терминал (ONT). Он преобразует сигнал, "
                       "а обычный сетевой кабель соединяет его Ethernet-порт с портом WAN домашнего роутера.")
        sources = ["H1000", "eltex_ont"]
        if re.search(r"\bwr\s*3000\b", q):
            explanation += " У Cudy WR3000 версий 1.0 и 2.0 вход рассчитан на такой сетевой кабель. Оптического входа у них нет."
            sources.extend(["CUDY_WR3000", "wr3000_v2"])
        if re.search(r"\b[тt]\s*-?\s*\d{2,4}\b", q):
            explanation += " Технологию подключения выбранного вами другого тарифа по адресу нужно уточнить у SkyNet."
        elif re.search(r"\b(?:нет|без)\b", q) and optics.TERMINAL.search(q):
            explanation += " Если терминала в квартире нет, специалист уточнит подходящее оборудование и стоимость до оформления."
        elif view.get("optical_note"):
            explanation += " " + view["optical_note"]
        elif re.search(r"\b(?:цен\w*|стоит|стоимост\w*|сколько|купить|без|нет)\b", q):
            explanation += " Наличие терминала и стоимость его установки по конкретному адресу уточнит специалист."
        return _result("optical_link", explanation, *sources)
    detail = product_facts.answer(q, state)
    if detail:
        return detail
    if view.get("optical_terminal") == "missing" and (_matches("payment", q) or re.search(r"итогов\w* (?:цен|сумм)|во сколько обойдется", q)) and not _pass_days(q):
        quote = view["quote"]
        return _result("payment", f"Предварительно за тариф и выбранный Wi-Fi-роутер — {_rub(quote['upfront_rub'])}. "
                       "Условия установки оптического терминала ещё проверяет специалист, поэтому итог пока неизвестен.",
                       "H1000", "eltex_ont")
    if (re.search(r"забыл\w*.{0,18}(?:номер|телефон)|не помню.{0,18}(?:номер|телефон)|без (?:номера|телефона)|"
                  r"(?:перезвонят|перезвоните|смогут перезвонить).{0,22}(?:мне|куда|когда)|мне.{0,18}перезвон", q)):
        return _result("demo_contact", "В демоверсии заявка использует учебный контакт. Реального обратного звонка не будет. "
                       "Оставлять свой номер в чате не требуется. После подтверждения статус можно посмотреть в разделе «Мои обращения» в этой же сессии.")
    named_tariffs = re.findall(r"(хочу\s+(?:скай[ -]*н[еэ]т|skynet)|\bh|\b[тt]\s*-?)\s*(\d{2,4})\b", q)
    for prefix, speed in named_tariffs:
        if ("T" if prefix.startswith(("т", "t")) else "H") + speed not in OFFERS:
            return None
    if not named_tariffs and view.get("budget_no_match") and (
            _matches("after_promo", q) or _matches("payment", q)):
        return {"topic":"budget", "text":view["budget_note"], "sources":view["evidence"]}
    quote = view.get("quote") or {}
    if named_tariffs and len(named_tariffs) == 1:
        prefix, speed = named_tariffs[0]
        queried = ("T" if prefix.startswith(("т", "t")) else "H") + speed
        quote = {**quote, "offer_id": queried, "speed_mbps": OFFERS[queried]["speed_mbps"]}
    if len(named_tariffs) <= 1 and re.search(
        r"\b(?:внешн|публичн|статическ|постоянн|фиксированн|бел)\w*\s+(?:ip\b|айпи\b|ип-адрес\w*)", q
    ):
        code = quote.get("offer_id")
        if not code:
            return _result("external_ip", "Уточните название тарифа, и я проверю, указан ли в его условиях внешний IP-адрес.")
        name = OFFERS[code]["name"]
        if code not in CATALOG["external_ip_listed"]:
            return _result("external_ip", f"В действующей карточке «{name}» внешний IP-адрес не указан. "
                           "Доступность и стоимость для этого тарифа уточнит оператор.", code)
        return _result("external_ip", f"В карточке «{name}» указан внешний IP-адрес. "
                       "Сохраняется ли один и тот же адрес после переподключения, в карточке не сказано. "
                       "Если нужен постоянный адрес, это следует уточнить у оператора.", code)
    calculation = transfer.answer(text[:1000], quote) if len(named_tariffs) < 2 else None
    if calculation:
        explanation, sources = calculation
        return _result("transfer", explanation, *sources)
    # Short factual phrases such as «цена после акции» also work without a question mark.
    media = _matches("media", q)
    if media and re.search(r"\b(?:смотр|подключил)\w*", q) and not re.search(r"\?|входит|навсегда|включен|дней|срок|на сколько", q):
        return None
    if media:
        return _offer_terms("media", _offer_ids(q, view), view)
    if _matches("after_promo", q):
        return _offer_terms("after_promo", _offer_ids(q, view), view)
    if _matches("discount", q):
        return _discount(q)
    if _matches("eligibility", q):
        return _eligibility(view)
    if _matches("payment", q):
        return _offer_terms("payment", _offer_ids(q, view), view, _pass_days(q))
    if (re.search(r"сам\w* (?:дешев\w*|недорог\w*|доступн\w*)(?:\s+(?:тариф|вариант|интернет))?\b|"
                  r"\bподешевле\b|(?:у конкурента|у другого провайдера).{0,45}дешевле|"
                  r"(?:тариф|интернет|вариант)\w*.{0,15}(?:дешевле|подешевле)", q)
            and not re.search(r"роутер|маршрутизатор|оборудован|аренд|ремонт", q)):
        return lowest_starting_payment(view)
    if re.search(r"роутер|маршрутизатор|оборудован", q):
        buying_specs = re.search(r"минимальн\w*\s+(?:характеристик|параметр|требован)|"
                                 r"(?:характеристик|параметр|требован)\w*.{0,35}(?:для тарифа|при (?:покупке|выборе)|искать|должен иметь)|"
                                 r"(?:что искать|на что (?:смотр|обрат)|по каким .{0,15}выбрать)|"
                                 r"како[йе]\s+(?:роутер|маршрутизатор|оборудование)\s+(?:выбрать|искать|купить)", q)
        if buying_specs and not DEVICE_PATTERN.search(q) and not unmatched_device(q, []):
            return _result("router_requirements",
                           "Посмотрите в карточке роутера скорость двух разъёмов: WAN для входящего кабеля "
                           "и LAN для компьютера. Для тарифа свыше 100 и до 1 000 Мбит/с ищите гигабитные порты "
                           "(Gigabit Ethernet, 10/100/1000). Порт 10/100 по кабелю пропустит до 100 Мбит/с. "
                           "Цифра Wi-Fi на коробке описывает радиосвязь. Скорость конкретного телефона зависит "
                           "также от его возможностей и условий в квартире. Можно использовать свой совместимый роутер.",
                           "ethernet_ports", "equipment_policy")
        if re.search(r"аренд\w*|в прокат|напрокат", q):
            if re.search(r"(?:стоимост\w*|цен[ауы]|почем|сколько).{0,28}аренд|аренд[ауы].{0,24}(?:сколько|стоит)|"
                         r"у вас|взять|сдаете|можно ли.{0,30}аренд", q):
                return _result("equipment_rental", "В открытом каталоге для квартиры указаны цены покупки Wi-Fi-роутеров. "
                               "Условия и стоимость аренды выбранной модели нужно уточнить у SkyNet.", "equipment_list")
            if not re.search(r"порт|потян|скорост|гигабит|мбит|предел|огранич", q):
                return _result("equipment_rental", "Если устройство арендовано у другого провайдера, уточните по договору, "
                               "останется ли оно у вас после перехода. Если останется, укажите точную модель с наклейки. "
                               "Если устройство придётся вернуть, можно подключить собственное или выбрать покупку отдельно.", "equipment_policy")
        if re.search(r"без (?:своего )?роутера|без покупки|со своим|обязательн\w*.{0,20}покупа|нет (?:своего )?роутера|роутера.{0,10}нет", q):
            return _result("equipment_options", "SkyNet подключает с подходящим собственным роутером. "
                           "Если устройства нет, SkyNet бесплатно поможет его подобрать. Покупка оборудования оплачивается отдельно по вашему выбору.", "equipment_policy", "equipment_list")
    device = DEVICE_PATTERN.search(q)
    hardware = device or re.search(r"роутер|порт|\bwan\b|[аa][сc]\s*1200|кабел|wi[ -]?fi|вай[ -]?фай|\bcudy\b|\bdeco\b", q)
    price_query = re.search(r"сколько (?:будет )?стои|какая цен|по какой цене|\bцен[ауы]\b|почем|стоимость|за сколько", q)
    if hardware and price_query and (device or re.search(r"роутер|\bcudy\b|\bdeco\b", q)):
        return _equipment_price(q)
    if (named_tariffs or _pass_days(q)) and (price_query or re.search(r"сколько|абонемент|30 дней|90 дней", q)):
        return _offer_terms("payment", _offer_ids(q, view), view, _pass_days(q))
    if re.search(r"\b(?:mesh|меш|мэш)\b", q) and re.search(r"что (?:такое|значит|даст)|чем отлич\w*|как работа\w*|зачем|для чего", q):
        return _result("mesh", "Mesh объединяет несколько узлов в одну домашнюю Wi-Fi-сеть. Это помогает расширить покрытие "
                       "в комнатах со слабым сигналом. Скорость по тарифу от этого не увеличивается. "
                       "Для своего комплекта Deco M4 из трёх узлов SkyNet рекомендует соединить узлы кабелем.", "equipment_list")
    limit_question = re.search(r"потян|тянет|хватит|скорост|мбит|потолок|какой порт|какие порт|гигабит|гарантир|отлич|разниц|медлен|меньше|режет|огранич|сколько (?:выдает|получу)|что знач|что это|это модель", q)
    if hardware and limit_question:
        return _router(q, state)
    return None
