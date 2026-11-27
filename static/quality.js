"use strict";
function element(tag, text) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  return el;
}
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
