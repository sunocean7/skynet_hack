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
    support = models["final_source_selection_Qwen2.5_1.5B"]["preregistered_reserve"]
    groups.append({"title":"Первый прогон на новых вопросах по документам", "description":"Для проверки поиска и ответа зафиксированы 10 бытовых вопросов с подтверждёнными сведениями и два вопроса вне базы.",
                   "rows":[row("Ответ содержит нужное объяснение до / после проверки предложений",f"{support['useful_before']}/10 → {support['useful_after']}/10"),row("Выбран нужный документ", f"{support['source_correct']}/10"),
                           row("На вопрос вне справочника ответ не выдуман",f"{support['abstained'][0]}/{support['abstained'][1]}")],
                   "command":"python evaluate_support.py --mode local --fixture evaluation/support_reserve.json",
                   "note":"В одном случае человек спрашивал о замере скорости по кабелю, а бот объяснил, что кабель может ограничить скорость. Ссылка была по теме оборудования, но не решала задачу человека."})
    replay_file = ROOT / "evaluation" / "support_retrieval_replay.json"
    if replay_file.is_file():
        replay = json.loads(replay_file.read_text(encoding="utf-8"))["runs"]["support_reserve"]["local"]
        scores, engines = replay["scores"], replay["engines"]
        groups[-1]["rows"].append(row("Повтор после исправления поиска", f"{scores['supported_useful_answer']}/{scores['supported']}"))
        groups[-1]["note"] += (f" После разбора ошибки повторили те же вопросы. В повторе модель выбрала выдержку "
                              f"в {engines.get('local-rag', 0)} ответах, в остальных сработал локальный поиск без генерации.")
    browser_path = ROOT / "evaluation" / "browser_customers_verified.json"
    if browser_path.is_file():
        report = read_json("evaluation/browser_customers_verified.json")
        original = read_json("evaluation/browser_customers_initial.json")
        groups.insert(0, {"title":"Путь посетителя в настоящем браузере",
                          "description":"Каждая история начинается с нового профиля Edge. Проверка пишет сообщения, нажимает кнопки, читает видимые данные формы, перезагружает страницу и проверяет статус. Сервер запускается из отдельной копии репозитория с пустой базой.",
                          "rows":[row("До исправлений",f"{original['passed']}/{original['total']}"),row("После исправлений",f"{report['passed']}/{report['total']}"),row("Участники эксперимента","Автоматический браузер, 0 реальных клиентов")],
                          "command":"python evaluate_browser.py --temporary-playwright --output browser-results.json",
                          "note":"Первые два промаха: скрытый Т-1000 для подключённого дома и роутер с витрины, который попадал в заявку как собственный. Все исходные ожидания сохранились."})
    ocr_path = ROOT / "evaluation" / "ocr.json"
    if ocr_path.is_file():
        report = read_json("evaluation/ocr.json")
        totals = report["outcomes"]
        groups.append({"title":"Фотография наклейки", "description":"Настоящий браузер распознаёт подготовленные изображения. Среди них есть стёртая маркировка, модель вне каталога, SSID и несколько обозначений.",
                       "rows":[row("Верно прочитанная модель",str(totals["correct_model"])),row("Верная просьба уточнить",str(totals["correct_abstention"])),row("Ошибочная модель",str(totals["wrong_model"])),row("Пропущенные читаемые модели",str(totals["missed_known"])),row("Сбои движка",str(totals["runtime_error"])),
                               row("Отправки данных при выборе и чтении фото",str(report["writes_during_recognition"]))],
                       "command":"python evaluate_ocr.py --browser <путь-к-браузеру>","note":"Это проверка известных типов этикеток. Для оценивания реальных фото пользователей нужна отдельная выборка с согласованными условиями обработки."})
    payment = read_json("evaluation/payment-final.json")
    groups.append({"title":"Бюджет и срок оплаты в браузере", "description":"Четыре истории от выбора условий до проверки формы или записи у оператора. Годовой абонемент учитывает всю предоплату. Для Т-400 и Т-500 проверены разные сборы за подключение при одном и том же сроке.",
                   "rows":[row("Полностью прошли", f"{payment['passed']} из {payment['total']}")],
                   "command":"python evaluate_browser.py --temporary-playwright --suite evaluation/payment_journeys.json --output payment-replay.json"})
    initial = read_json("evaluation/manufacturer_labels_initial.json")["outcomes_by_framing"]["whole_label"]
    tuned = read_json("evaluation/manufacturer_labels.json")["outcomes_by_framing"]["whole_label"]
    reserve = read_json("evaluation/ocr_reserve_results.json")
    fresh = reserve["fcc_only_by_framing"]["whole"]
    groups.append({"title":"Как OCR читает настоящую маркировку", "description":"Использованы материалы производителей и сертификационных заявок. Это заводские макеты, иллюстрации и фотографии устройств. Распознавание выполнял тот же виджет, что открывается на сайте.",
                   "rows":[row("Пять известных моделей, полный кадр до исправления", f"{initial.get('correct_model', 0)} из 5"),
                           row("Те же пять после исправления", f"{tuned['correct_model']} из 5"),
                           row("Две посторонние модели после исправления", f"{tuned['correct_abstention']} из 2 отправлены на уточнение"),
                           row("Отдельный набор FCC, известные модели", f"{fresh['correct_model']} из 3"),
                           row("Там же, неподтверждённые ревизии", f"{fresh['correct_abstention']} из 2 отправлены на уточнение")],
                   "note":"Настройку проверяли повторно на первых пяти. Эталоны отдельного набора были записаны заранее. Иллюстрация, повторённая в двух инструкциях, исключена из цифр по FCC. Мелкая надпись на физическом Cudy осталась нечитаемой. Доля успеха на фотографиях клиентов неизвестна.",
                   "command":"python evaluation/ocr_reserve.py --widget-sha " + reserve["photo_js_sha256_finish"] + " --output label-replay.json"})
    laptop_file = ROOT / "evaluation" / "laptop_model_results.json"
    if laptop_file.is_file():
        laptop = read_json("evaluation/laptop_model_results.json")
        rows = []
        for name, result in laptop["after_app_fix"].items():
            original = result["field"]
            held = result["holdout"]
            rows.append(row(name, f"{original['final_state_exact']}/{original['dialogs']} исходных · "
                                  f"{held['final_state_exact']}/{held['dialogs']} новых"))
        groups.insert(0, {
            "title": "Выбор модели для ноутбука", "rows": rows,
            "description": "В восьми исходных и восьми новых диалогах сверили параметры подбора и число заявок с ожидаемым итогом. Новые реплики составили отдельно от исправлений.",
            "note": f"Для показа выбрана {laptop['selected_laptop_model']}. Обе модели Qwen3.5 дали правильный итог в 15 из 16 диалогов. На 32 отдельных сообщениях 4B полностью разобрала 28, а 2B — 26. Остальные разделы ниже описывают испытания первоначальной сборки с Qwen2.5-1.5B.",
            "command": "python evaluate_field.py --mode local --phase journeys --fixture evaluation/laptop_holdout.json",
        })
    output = {"context":"Автоматические испытания 28 ноября 2026 года на ноутбуке с 8 ГБ памяти. Все клиентские сценарии вымышлены. В эксперименте с нашими ботами участвовало 0 реальных абонентов.", "groups":groups}
    (ROOT / "static" / "quality-results.json").write_text(json.dumps(output,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")


if __name__ == "__main__":
    main()
