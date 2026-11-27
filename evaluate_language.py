"""Run authored Russian cases against rules, a running loopback model, or both.

    python evaluate_language.py
    python evaluate_language.py --mode both

The local adapter reads SKYNET_LOCAL_URL and SKYNET_LOCAL_MODEL. The evaluation
does not start or download a model and does not use cloud services.
"""

import argparse
from collections import Counter
import math
import os
from statistics import median
from time import perf_counter

from language import interpret


def case(text, intent, topic, *, changes=None, clarify=None, household=None):
    return text, {"intent": intent, "topic": topic, "changes": changes or {},
                  "clarify": clarify, "household": household or {}}


# Each row starts with the same previous selection. Ordered rows are independent.
PREVIOUS = {"home": "H1", "router": "C64", "equipment": "keep", "offer": "H100"}
CASES = (
    case("Мы делим квартиру втроём и по вечерам все выходим онлайн.",
         "update", "usage", changes={"usage": "family"}, household={"people": 3}),
    case("Патчи игр на сотню гигов прилетают каждую пятницу.",
         "update", "usage", changes={"usage": "downloads"}),
    case("Нужна стабильная связь для лекций, я преподаю онлайн.",
         "update", "usage", changes={"usage": "work"}),
    case("Читаю новости, переписываюсь с родными в Telegram.",
         "update", "usage", changes={"usage": "basic"}),
    case("С каждого месяца какая сумма улетает?", "ask", "price"),
    case("В кошельке свободных денег немного, есть экономный вариант?", "ask", "budget"),
    case("Я бы с окончательным решением повременил.", "hold", "general"),
    case("В большой квартире по вечерам обычно трое одновременно работают или учатся.",
         "update", "usage", changes={"usage": "family"}),
    case("Из лаунчера постоянно вытягиваю здоровенные обновления.",
         "update", "usage", changes={"usage": "downloads"}, household={"downloads": True}),
    case("Собеседую кандидатов из квартиры через Teams целый рабочий день.",
         "update", "usage", changes={"usage": "work"}),
    case("Собственно только листаю сайты и погоду.", "update", "usage", changes={"usage": "basic"}),
    case("Что будет, если я поставлю 1000 мегабит?", "ask", "comparison"),
    case("Если поставить роутер C54, сколько я потеряю?", "ask", "router"),
    case("Наклейка: AC1200. Это точное название?", "update", "router",
         changes={"router": "UNKNOWN"}, clarify="router"),
    case("У меня роутер марки Незнакомка Y-54. Оформлять пока не надо.", "hold", "router",
         changes={"router": "UNKNOWN"}, clarify="router"),
    case("Нас трое, одновременно будут два созвона, игры не качаем.", "update", "usage",
         changes={"usage": "work"}, household={"people": 3, "simultaneous_calls": 2, "downloads": False}),
    case("Ой, это не Archer C54, а С64. Оставлю старый. Сколько стоит?", "update", "price",
         changes={"router": "C64", "equipment": "keep"}),
    case("Сравни Т-100 и H1000, пока я выбираю.", "ask", "comparison"),
)


def evaluate(mode):
    previous_mode = os.environ.get("SKYNET_LANGUAGE")
    os.environ["SKYNET_LANGUAGE"] = mode
    engines, correct = Counter(), Counter()
    latencies, exact = [], 0
    try:
        for index, (text, expected) in enumerate(CASES, 1):
            start = perf_counter()
            result = interpret(text, PREVIOUS.copy())
            latencies.append(perf_counter() - start)
            engines[result["engine"]] += 1
            actual = {field: result.get(field) for field in expected}
            actual["household"] = result.get("household", {})
            differences = []
            for key in expected:
                if expected[key] == actual[key]:
                    correct[key] += 1
                else:
                    differences.append(f"{key}: ожидали {expected[key]!r}, получили {actual[key]!r}")
            if differences:
                print(f"  {index:2d}. {text}\n      " + " | ".join(differences))
            else:
                exact += 1
    finally:
        if previous_mode is None:
            os.environ.pop("SKYNET_LANGUAGE", None)
        else:
            os.environ["SKYNET_LANGUAGE"] = previous_mode
    count = len(CASES)
    print(f"  Полное совпадение: {exact}/{count}. Совпадение по каждому полю:")
    print("  " + ", ".join(f"{key} {correct[key]}/{count}" for key in CASES[0][1]))
    print("  Фактический режим: " + ", ".join(f"{key}={value}" for key, value in engines.items()))
    fallback = sum(value for key, value in engines.items() if key != mode)
    print(f"  Переход на запасной режим: {fallback}/{count}.")
    p95 = sorted(latencies)[math.ceil(0.95 * count) - 1]
    print(f"  Время ответа: первый {latencies[0]:.3f} с, медиана {median(latencies):.3f} с, p95 {p95:.3f} с.")
    if mode == "local" and engines["local"] == 0:
        print("  Локальная модель не ответила. Эти результаты характеризуют запасные правила.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=("rules", "local", "both"), default="rules")
    args = parser.parse_args()
    for selected in (("rules", "local") if args.mode == "both" else (args.mode,)):
        print(f"\n{selected}: {len(CASES)} синтетических сообщений, расхождения с явной разметкой")
        evaluate(selected)
