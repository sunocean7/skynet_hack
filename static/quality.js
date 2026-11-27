"use strict";
function element(tag, text) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  return el;
}
const checkButton = document.getElementById("start-check");
const checkStatus = document.getElementById("live-status");
const liveResults = document.getElementById("live-results");
const money = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", maximumFractionDigits: 0 });
const seconds = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
const metricNames = {
  home: "дом", offer: "код тарифа", router: "роутер", equipment_rub: "оборудование", upfront_rub: "первый платёж",
  count: "заявок", same_receipt: "один номер у обоих подтверждений", in_queue: "заявка в очереди"
};
function measurements(values) {
  return Object.entries(values).map(([key, raw]) => {
    let value = raw;
    if (raw == null) value = "нет данных";
    else if (key.endsWith("_rub")) value = money.format(raw);
    else if (typeof raw === "boolean") value = raw ? "да" : "нет";
    return (metricNames[key] || key) + " — " + value;
  }).join(", ");
}
function engineName(mode) {
  if (mode === "local" || mode === "ollama") return "локальная языковая модель (" + mode + ")";
  if (mode === "rules") return "локальные правила";
  if (mode?.startsWith("rules:")) {
    const cause = mode.endsWith("-unavailable") ? "модель недоступна" : "ответ модели не прошёл проверку";
    return "резервные правила, " + cause + " (" + mode + ")";
  }
  return mode || "нет данных";
}
function renderCheck(report) {
  const clock = new Date(report.started_at).toLocaleTimeString("ru-RU");
  const summary = report.passed ? "Сценарий пройден" : "Сценарий не прошёл";
  const turns = report.steps.filter(step => step.utterance);
  const local = turns.filter(step => ["local", "ollama"].includes(step.engine)).length;
  const fallback = turns.filter(step => step.engine?.startsWith("rules:")).length;
  checkStatus.textContent = summary + " · начало в " + clock + " · " + seconds.format(report.elapsed_ms / 1000) + " с.";
  if (turns.length) checkStatus.textContent += " Локальная модель обработала " + local + " из " + turns.length + " реплик.";
  if (fallback) checkStatus.textContent += " На резервные правила перешло реплик — " + fallback + ".";
  const list = element("ol");
  list.className = "check-steps";
  for (const step of report.steps) {
    const item = element("li");
    item.className = step.passed ? "success" : "failure";
    const label = element("strong", step.title);
    item.append(label, element("small", (step.passed ? "Совпало" : "Расхождение") + " · " + seconds.format(step.elapsed_ms / 1000) + " с"));
    if (step.utterance) {
      item.append(element("p", "«" + step.utterance + "»"), element("p", "Обработка реплики — " + engineName(step.engine)));
    }
    item.append(element("p", "Получили — " + measurements(step.actual)));
    if (!step.passed) item.append(element("p", "Ожидали — " + measurements(step.expected)));
    if (step.receipts) item.append(element("p", "Номера после двух нажатий — " + step.receipts.map(id => id || "нет номера").join(" / ")));
    list.append(item);
  }
  liveResults.replaceChildren(list);
  if (report.error) {
    liveResults.append(element("p", "Сбой на шаге «" + report.error.stage + "» (" + report.error.type + ")."));
  }
}
checkButton.addEventListener("click", async () => {
  checkButton.disabled = true;
  checkStatus.textContent = "Проверяем адрес, две реплики, оплату и очередь…";
  liveResults.replaceChildren();
  try {
    const response = await fetch("/api/self-check", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}"
    });
    const report = await response.json();
    if (response.ok) renderCheck(report);
    else checkStatus.textContent = report.error || "Серверу не удалось запустить проверку.";
  } catch {
    checkStatus.textContent = "Не удалось получить результат от локального сервера. Проверку можно запустить ещё раз.";
  } finally {
    checkButton.disabled = false;
  }
});
function renderRunSet(data) {
  const container = document.getElementById("measured");
  container.replaceChildren(element("p", data.context));
  for (const group of data.groups) {
    const section = element("section");
    section.append(element("h2", group.title), element("p", group.description));
    const table = element("table");
    const heading = table.createTHead().insertRow();
    for (const name of ["Условие проверки", "Результат"]) heading.append(element("th", name));
    const body = table.createTBody();
    for (const row of group.rows) {
      const line = body.insertRow();
      line.append(element("td", row.label), element("td", row.value));
    }
    section.append(table);
    if (group.note) section.append(element("p", group.note));
    if (group.examples?.length) {
      const details = element("details");
      details.append(element("summary", "Сценарии и результаты"));
      const list = element("ul");
      for (const item of group.examples) list.append(element("li", item));
      details.append(list); section.append(details);
    }
    const command = element("details");
    command.append(element("summary", "Воспроизвести"), element("code", group.command));
    section.append(command);
    container.append(section);
  }
}
fetch("/static/quality-results.json").then(r => {
  if (!r.ok) throw Error("missing results");
  return r.json();
}).then(renderRunSet).catch(() => {
  document.getElementById("measured").textContent = "Файл измерений не загрузился. Команды и исходные наборы находятся в репозитории.";
});
