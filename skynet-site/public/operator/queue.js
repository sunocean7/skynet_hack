"use strict";
const login = document.querySelector("#login");
const access = document.querySelector("#access");
const notice = document.querySelector("#notice");
const queue = document.querySelector("#queue");
const rows = document.querySelector("#rows");
let credential = "";
let controller;

function logout() {
  controller?.abort();
  credential = "";
  access.value = "";
  login.hidden = false;
  queue.hidden = true;
  rows.replaceChildren();
  notice.textContent = "";
}

function item(ticket) {
  const row = document.createElement("li");
  const heading = document.createElement("strong");
  heading.textContent = (ticket.kind === "coverage" ? "Проверка покрытия" : "Помощь оператора") + " · " + ticket.id;
  const facts = document.createElement("p");
  const summary = ticket.summary || {};
  const coverage = {demo_confirmed: "Покрытие подтверждено", unknown: "Нужна проверка покрытия", unavailable: "Вне покрытия"};
  const needs = summary.needs || {};
  const needsFacts = [
    needs.usersCount && ("Пользователей: " + needs.usersCount),
    needs.monthlyBudgetRub && ("До " + needs.monthlyBudgetRub + " ₽/мес"),
    needs.simultaneousCallsCount && ("Видеозвонков одновременно: " + needs.simultaneousCallsCount),
    needs.largeDownloads && "Большие загрузки", needs.highResVideo && "Видео 4K", needs.gaming && "Игры"
  ];
  facts.textContent = [summary.address, coverage[summary.coverageStatus], summary.technology,
    summary.selectedTariffId, summary.selectedPeriodDays && (summary.selectedPeriodDays + " дн."), summary.routerModel, ...needsFacts
  ].filter(Boolean).join(" · ");
  const stamp = document.createElement("small");
  const date = new Date(ticket.createdAt || "");
  stamp.textContent = Number.isNaN(date.getTime()) ? "" : date.toLocaleString("ru-RU", {timeZone: "Europe/Moscow"}) + " МСК";
  row.append(heading, facts, stamp);
  return row;
}

async function refresh() {
  controller?.abort();
  const current = new AbortController();
  controller = current;
  notice.textContent = "Загружаем обращения…";
  try {
    const response = await fetch("/api/operator/tickets", {
      headers: { Authorization: "Bearer " + credential }, cache: "no-store", signal: current.signal
    });
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) logout();
      notice.textContent = response.status === 401 || response.status === 403 ? "Проверьте ключ доступа." : "Очередь временно недоступна.";
      return;
    }
    const { tickets } = await response.json();
    if (current.signal.aborted) return;
    rows.replaceChildren(...tickets.map(item));
    login.hidden = true;
    queue.hidden = false;
    access.value = "";
    notice.textContent = tickets.length ? "Обращений в списке · " + tickets.length : "Пока обращений нет.";
  } catch {
    if (!current.signal.aborted) notice.textContent = "Не удалось загрузить очередь.";
  }
}
login.addEventListener("submit", event => { event.preventDefault(); credential = access.value.trim(); refresh(); });
document.querySelector("#refresh").addEventListener("click", refresh);
document.querySelector("#logout").addEventListener("click", logout);
window.addEventListener("pagehide", logout);
