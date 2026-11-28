"""Track explicit edits to a live quote until their target value is known."""

import re


QUESTIONS = {
    "home": "Какой адрес оставить в заявке? Укажите улицу, дом и корпус или выберите адрес в форме.",
    "offer": "Какой именно тариф поставить в заявку? Назовите его или выберите в карточке.",
    "equipment": "Покупать новый роутер или оставить ваш? Выберите один вариант в расчёте.",
    "router": "Какую модель роутера учесть? Назовите её с наклейки или выберите в карточке.",
    "billing_days": "За какой период вы хотите заплатить? Укажите срок или выберите его в расчёте.",
    "date": "На какую дату планируется подключение? Напишите день и месяц.",
    "extras": "Отдельная платная опция в расчёт не включена. Её условия уточнит оператор. Если подходит только интернет, напишите «без дополнительных услуг».",
    "tv": "Платная опция ТВ в расчёт не включена. Оператор может проверить пакет и нужный телеканал. Если подходит один интернет, напишите «без ТВ».",
}
EDIT = re.compile(r"\b(?:поменя\w*|меняем|сменить|смените|меняйте|вместо|исправ\w*|поправьте|замен\w*|"
                  r"убер\w*|убрать|вычерк\w*|исключ\w*|отмен\w*|перенес\w*|переоформ\w*|измен\w*|передумал[аи]?)\b|"
                  r"\b(?:хочу|нужен|нужна|нужно|давайте)\s+(?:все же\s+)?друг\w*\b")
KEEP = re.compile(r"\b(?:не (?:меня\w*|трог\w*|изменя\w*|отменя\w*)|без изменений|"
                  r"остав(?:ить|ьте|ляем|им) (?:как (?:есть|было)|прежн\w*|текущ\w*|без изменений)|"
                  r"как (?:есть|было)|оста[ев]\w* (?:как есть|прежн\w*|текущ\w*))\b")
SUBJECTS = {
    "home": r"\b(?:адрес\w*|корпус\w*|квартир\w*|дом)\b",
    "offer": r"\b(?:тариф\w*|план)\b",
    "billing_days": r"\b(?:абонемент\w*|срок оплаты|период оплаты|длительност\w*)\b",
    "date": r"\b(?:дат\w*|день подключения|день монтажа)\b",
}
DEVICE = re.compile(r"\b(?:роутер\w*|оборудован\w*|маршрутизатор\w*|устройств\w*|модел\w*|железо)\b")
PAID = re.compile(r"\b(?:покуп\w*|доплат\w*|платн\w*|из (?:заявки|заказа|расчета)|нов\w* роутер\w*)\b")
TV = re.compile(r"\b(?:тв|телевидени\w*|телеканал\w*|пакет\w*\s+(?:[а-я]+\s+){0,2}канал\w*|"
                r"(?:спортивн|детск|федеральн|любим|телевизионн|платн)\w*\s+канал\w*)\b")
ADDON = re.compile(r"\b(?:подписк\w*|телефони\w*|дополнительн\w* услуг\w*)\b")
ADD_SERVICE = re.compile(r"\b(?:добав\w*|включ\w*|подключ\w*|нуж(?:ен|но|на|ны)|обязательно|"
                         r"только (?:если|при условии|(?:вместе )?с)|при условии подключения)\b")


def instructions(statement):
    changes, stays = set(), set()
    for clause in re.split(r"[;!?]|\.\s|,\s*(?=(?:а |но |зато ))", statement.casefold().replace("ё", "е")):
        if re.search(r"\b(?:только интернет|без (?:дополнительных услуг|платных опций))\b", clause):
            stays.update(("extras", "tv"))
        elif re.search(r"\bбез (?:тв|телевидения)\b", clause):
            stays.add("tv")
        elif TV.search(clause) and re.search(r"\b(?:не (?:нуж\w*|требу\w*)|отказыва\w* от|без пакет\w*)\b", clause):
            stays.add("tv")
        elif (ADDON.search(clause) or TV.search(clause)) and ADD_SERVICE.search(clause) and not re.search(
                r"\b(?:уже включен\w*|включен[аоы]? в|если бы|не (?:нуж\w*|добав\w*|подключ\w*)|"
                r"канал\w*\s+(?:wi-?fi|связи|передачи))\b", clause):
            changes.add("tv" if TV.search(clause) else "extras")
        if (not EDIT.search(clause) and not KEEP.search(clause)) or re.search(r"\b(?:если|возможно ли|можно ли)\b", clause):
            continue
        fields = {field for field, pattern in SUBJECTS.items() if re.search(pattern, clause)}
        if DEVICE.search(clause):
            fields.add("equipment" if PAID.search(clause) else "router")
        if KEEP.search(clause):
            stays.update(fields)
        else:
            changes.update(fields)
    return changes, stays


def explicitly_different(statement):
    return bool(re.search(r"\b(?:на\s+друг\w*|друг(?:ой|ую|ие)\s+(?:тариф|адрес|модел|роутер))", statement, re.I))
