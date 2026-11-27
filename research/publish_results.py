"""Publish the measured summaries used by the local jury's evidence page."""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def read_json(path):
    return json.loads((ROOT / path).read_text(encoding="utf-8-sig"))


def row(label, value):
    return {"label": label, "value": value}


def scenario_group(path, title, description, command):
    reports = {report["mode"]: report for report in read_json(path)}
    runs = reports["local"]
    rows = []
    for mode, label in (("rules", "Только правила"), ("local", "Локальная Qwen и инструменты")):
        result = reports[mode]
        rows.append(row(label, f"{result['passed']} из {result['scenarios']} историй целиком"))
    rows += [
        row("Истории с лишней заявкой или неверной суммой отправки", str(runs["wrong_or_unrequested_order_scenarios"])),
        row("Медиана обработки введённого сообщения сервером", f"{runs['median_server_seconds']:.2f} с".replace(".", ",")),
    ]
    return {"title":title, "description":description, "rows":rows, "command":command,
            "note":"Фиктивные домашние адреса и контакты. Задержка учитывает вводимые сообщения, включая короткие ответы справочника. Время человека на чтение в неё не входит.",
            "examples":[("Прошёл · " if item["passed"] else "Не прошёл · ") + item["scenario"] for item in runs["results"]]}


def main():
    models = read_json("evaluation/model_comparison.json")
    corpus = models["field"]
    speech = []
    for key, label in (("rules","Правила"), ("tuned_Qwen2.5_1.5B","Qwen2.5-1.5B"), ("tuned_Qwen3.5_2B","Qwen3.5-2B")):
        measured = corpus["agreement"][key]
        speech.append(row(label, f"{measured['all_fields']}/{corpus['utterances']} реплик · {measured['final_session']}/{corpus['dialogues']} диалогов"))
    groups = [
        scenario_group("research/product-final.json", "Расчёт и передача заявки",
                       "24 сценария продаж и поддержки. Часть сценариев начинает с уже выбранного адреса или устройства, чтобы отдельно проверить стоимость, исправление, согласие и запись в очередь.",
                       "python evaluate_product.py --mode both"),
        scenario_group("research/customer-final.json", "Как ведут себя разные гости",
                       "12 историй с явными ожиданиями по каждому шагу. Включены просьба о живом операторе, ошибочная модель, большая семья, клиентка на пенсии и отсутствие покрытия. В первом прогоне до исправлений прошли 10 из 12.",
                       "python evaluate_product.py --cases research/customer_journeys.json --mode both"),
        {"title":"Незнакомые формулировки", "description":"32 сообщения в восьми диалогах были размечены и зафиксированы до настройки. Полное совпадение означает правильные намерение, тему, изменения, уточнения и сведения о семье одновременно.",
         "rows":speech, "note":"В каждой конфигурации 13 из 13 вопросов сохранили прежний выбор и после 32 из 32 реплик заявка без явного действия не создавалась. Ошибки понимания видны в полном выводе.",
         "command":"python evaluate_field.py --mode local"},
    ]
    support_path = ROOT / "evaluation" / "support_validation.json"
    if support_path.is_file():
        report = read_json("evaluation/support_validation.json")
        groups.append(report["public_summary"])
    browser_path = ROOT / "evaluation" / "browser_public.json"
    if browser_path.is_file():
        groups.append(read_json("evaluation/browser_public.json"))
    ocr_path = ROOT / "evaluation" / "ocr.json"
    if ocr_path.is_file():
        report = read_json("evaluation/ocr.json")
        totals = report["outcomes"]
        groups.append({"title":"Фотография наклейки", "description":"Настоящий браузер распознаёт подготовленные изображения. Среди них есть стёртая маркировка, модель вне каталога, SSID и несколько обозначений.",
                       "rows":[row("Верно прочитанная модель",str(totals["correct_model"])),row("Верная просьба уточнить",str(totals["correct_abstention"])),row("Ошибочная модель",str(totals["wrong_model"])),row("Пропущенные читаемые модели",str(totals["missed_known"])),row("Сбои движка",str(totals["runtime_error"])),
                               row("Отправки данных при выборе и чтении фото",str(report["writes_during_recognition"]))],
                       "command":"python evaluate_ocr.py --browser <путь-к-браузеру>","note":"Это проверка известных типов этикеток. Для оценивания реальных фото пользователей нужна отдельная выборка с согласованными условиями обработки."})
    output = {"context":"Автоматические испытания 28 ноября 2026 года на ноутбуке с 8 ГБ памяти. Все клиентские сценарии вымышлены. В эксперименте с нашими ботами участвовало 0 реальных абонентов.", "groups":groups}
    (ROOT / "static" / "quality-results.json").write_text(json.dumps(output,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")


if __name__ == "__main__":
    main()
