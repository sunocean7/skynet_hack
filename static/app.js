"use strict";

const byId = (id) => document.getElementById(id);
const choices = {
  home: {
    H1: "Учебная, 10, корпус 1", H2: "Учебная, 10, корпус 2",
    H3: "Учебная, 14", H4: "Учебная, 20", H5: "Учебная, 22", H6: "Тестовая, 20, корпус 2", UNKNOWN: "Учебная, 99 · проверить",
  },
  usage: {
    basic: "Сайты и видео", work: "Работа и видеозвонки",
    downloads: "Большие загрузки", family: "Для всей семьи",
  },
  router: {
    C50: "TP-Link Archer C50", C54: "TP-Link Archer C54", C64: "TP-Link Archer C64",
    CUDY_WR3000: "Cudy WR3000", DECO_M4:"TP-Link Deco M4", CUDY_M3000:"Cudy M3000 (1.0)",
    WR850N:"TP-Link TL-WR850N", WR740N:"TP-Link TL-WR740N (V5)", NONE:"Своего роутера нет", UNKNOWN: "Модель неизвестна",
  },
};
const amount = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
const money = (value) => amount.format(value) + " ₽";
const isAmount = (value) => typeof value === "number" && Number.isFinite(value);
let session = null;
let busy = false;
let connecting = false;
let queuedQuestion = null;
let drawnMessages = [];
const params = new URLSearchParams(location.search);
const embedded = params.get("embed") === "1";
const customerStatus = location.pathname.replace(/\/$/, "") === "/status";
const tariffNames = { H100: "Хочу СкайНэт 100", H400: "Хочу СкайНэт 400", H1000: "Хочу СкайНэт 1000",
  T100: "Т-100", T250: "Т-250", T400: "Т-400", T500: "Т-500", T800: "Т-800", T1000: "Т-1000" };
const handoffReasons = { tariff: "Условия тарифа", equipment: "Оборудование", coverage: "Доступность дома", account: "Условия для абонента",
  duplicate_charge: "Повторное списание", missing_payment: "Платёж не зачислен", service_outage: "Пропала связь" };

function node(tag, className, label) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (label != null) el.textContent = label;
  return el;
}

function actionButton(label, cls, fn) {
  const button = node("button", cls, label);
  button.type = "button";
  button.addEventListener("click", fn);
  return button;
}

async function request(path, data) {
  const options = { credentials: "same-origin", cache: "no-store" };
  if (data !== undefined) {
    options.method = "POST";
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(data);
  }
  const result = await fetch(path, options);
  const json = await result.json();
  if (!result.ok) {
    const error = new Error(typeof json.error === "string" ? json.error : "Сервис временно недоступен.");
    error.status = result.status;
    throw error;
  }
  return json;
}

function notice(message = "") {
  byId("notice").textContent = message;
  byId("notice").hidden = !message;
}

function setBusy(value) {
  busy = value;
  byId("customer").setAttribute("aria-busy", String(value));
  for (const control of document.querySelectorAll("[data-write], #send, #reset")) {
    control.disabled = value || !session || control.dataset.unavailable === "true";
  }
  updateSend();
}

function updateSend() {
  byId("send").disabled = busy || !byId("message-input").value.trim() ||
    (!session && (!connecting || queuedQuestion !== null));
}

async function mutate(path, data) {
  if (busy || !session) return false;
  setBusy(true);
  notice();
  try {
    accept(await request(path, path === "/api/reset" ? {} : { ...data, revision: session.revision }));
    return true;
  } catch (error) {
    if (error.status === 409) {
      try {
        accept(await request("/api/session"));
        notice("Подбор обновился в другой вкладке. Проверьте новые условия и повторите действие.");
      } catch {
        notice("Не удалось получить свежие условия. Обновите страницу.");
      }
    } else {
      notice(error instanceof TypeError ? "Нет связи с консультантом. Попробуйте ещё раз." : error.message);
    }
    return false;
  } finally {
    setBusy(false);
  }
}

function change(key, value) {
  return mutate("/api/action", { changes: { [key]: value } });
}

function openSummaryField(id) {
  if (embedded) window.dispatchEvent(new Event("sky:show-summary"));
  const control = byId(id);
  if (!control) return;
  const details = control.closest("details");
  if (details) details.open = true;
  control.focus({preventScroll:true});
  control.scrollIntoView({block:"center"});
}

window.acceptRouterPhotoModel = function (code) {
  if (!Object.hasOwn(choices.router, code)) return Promise.resolve(false);
  return change("router", code);
};

function drawMessages(messages) {
  const log = byId("messages");
  let firstNew = drawnMessages.length;
  if (messages.length < firstNew || drawnMessages.some((old, index) =>
    old.text !== messages[index]?.text || old.role !== messages[index]?.role ||
    JSON.stringify(old.sources) !== JSON.stringify(messages[index]?.sources))) {
    log.replaceChildren();
    firstNew = 0;
  }
  for (const msg of messages.slice(firstNew)) {
    if (!msg.text) continue;
    const visitor = msg.role === "user";
    const bubble = node("div", visitor ? "bubble user" : "bubble");
    if (messages.length === 1 && !visitor) bubble.dataset.welcome = "1";
    bubble.append(node("span", "sr-only", visitor ? "Вы. " : "Sky. "), document.createTextNode(msg.text));
    if (!visitor && Array.isArray(msg.sources) && msg.sources.length) {
      const sources = node("div", "bubble-sources");
      for (const source of msg.sources) {
        const link = sourceLink(source);
        if (link) sources.append(link);
      }
      if (sources.childElementCount) bubble.append(sources);
      if (msg.trace?.source_date) bubble.append(node("small", "source-method", "Источники проверены " + day(msg.trace.source_date)));
    }
    if (!visitor && msg.trace?.mode === "local-rag") {
      bubble.append(node("small", "source-method", "Ответ собран локальной моделью по найденным материалам"));
    }
    if (!visitor && msg.trace?.mode === "ticket-status") {
      const status = node("a", "case-link", "Мои обращения →");
      status.href = "/status";
      if (embedded) status.target = "_parent";
      bubble.append(status);
    }
    if (!visitor && msg.handoff_reason && ["billing-support", "connection-support"].includes(msg.trace?.mode)) {
      const label = msg.handoff_reason === "service_outage" ? "Попросить проверить связь" : "Передать вопрос об оплате оператору";
      const send = actionButton(label, "chip", () =>
        mutate("/api/handoff", {reason: msg.handoff_reason}));
      send.dataset.supportReason = msg.handoff_reason;
      send.dataset.write = "";
      bubble.append(send);
    } else if (!visitor && Object.hasOwn(handoffReasons, msg.handoff_reason)) {
      const review = actionButton("Посмотреть сводку", "chip", () => {
        if (embedded) window.dispatchEvent(new Event("sky:show-summary"));
        const panel = document.querySelector('[data-disclosure="handoff"]');
        if (panel) {
          panel.open = true;
          const select = panel.querySelector("select");
          select.value = msg.handoff_reason;
          select.dispatchEvent(new Event("change"));
          panel.scrollIntoView({block:"center"});
          select.focus({preventScroll:true});
        }
      });
      bubble.append(review);
    }
    log.append(bubble);
  }
  const offered = messages.at(-1)?.handoff_reason;
  const supportButtons = log.querySelectorAll("[data-support-reason]");
  for (const button of supportButtons) button.hidden = true;
  const lastButton = supportButtons[supportButtons.length - 1];
  if (lastButton?.dataset.supportReason === offered && offered && !session.view.open_consultations?.[offered]) {
    lastButton.hidden = false;
  }
  if (messages.length > firstNew) {
    if (embedded && firstNew && !document.body.classList.contains("view-summary")) {
      const conversation = log.parentElement;
      const latest = log.lastElementChild;
      if (latest) requestAnimationFrame(() => {
        conversation.scrollTop += latest.getBoundingClientRect().top - conversation.getBoundingClientRect().top - 12;
      });
    } else {
      log.scrollTop = log.scrollHeight;
    }
  }
  drawnMessages = messages.slice();
}

function drawStep(view) {
  const container = byId("step-panel");
  container.replaceChildren();
  byId("operator-help").hidden = view.coverage === "unavailable";
  if (session.messages.at(-1)?.trace?.mode === "billing-support") return;
  if (session.order) {
    container.append(displayReceipt(session.order));
    return;
  }
  if (view.coverage === "unavailable") {
    container.append(coverageHandoff(view));
    return;
  }
  if (!view.home && session.messages.length === 1 && !session.pending_clarification) {
    if (!byId("product-context").hidden) return;
    const starts = node("div", "chips");
    starts.append(
      actionButton("Подобрать тариф", "chip", () => openSummaryField("pick-home")),
      actionButton("Проверить роутер", "chip", () => {
        byId("photo-details").open = true;
        byId("close-photo").focus();
      })
    );
    container.append(starts);
    return;
  }
  const facts = [
    ["home", "Адрес", view.home && view.home_label],
    ["budget", "Бюджет", isAmount(view.monthly_budget_rub) && "до " + money(view.monthly_budget_rub) + "/мес."],
    ["router", "Роутер", view.coverage === "connected" && view.router && view.router_label],
  ].filter(([, , value]) => value);
  if (facts.length > 1) {
    const chips = node("div", "known-facts");
    for (const [key, label, value] of facts) {
      const edit = actionButton(value, "fact-link", () => openSummaryField("pick-" + key));
      edit.setAttribute("aria-label", "Изменить поле «" + label + "»: " + value);
      chips.append(edit);
    }
    container.append(chips);
  }
  if (view.ready) {
    const panel = node("div", "chat-quote");
    const quote = view.quote;
    if (view.order_kind === "connection") {
      panel.append(node("strong", "", quote.offer_label),
        node("p", "", quote.equipment_label + " · Первый платёж " + money(quote.upfront_rub)),
        node("small", "helper", paymentSchedule(quote)));
    } else {
      panel.append(node("strong", "", "Проверка покрытия"), node("p", "", view.home_label));
    }
    const change = session.change_summary?.[0];
    if (change) panel.append(node("p", "quote-change", change));
    const saving = sameSpeedSaving(view);
    if (saving) panel.append(saving);
    panel.append(confirmButton(view, "chat-confirm"));
    container.append(panel);
    return;
  }
  let field, title;
  if (session.pending_clarification === "home") {
    field = "home"; title = "Уточните дом и корпус";
  } else if (session.pending_clarification === "router") {
    field = "router"; title = "Уточните модель с наклейки";
  } else if (!view.home) {
    field = "home"; title = "Выберите учебный адрес";
  } else if (view.coverage === "connected" && view.offers?.length && !view.usage) {
    field = "usage"; title = "Для чего вам интернет?";
  } else if (view.coverage === "connected" && view.offers?.length && !view.router) {
    field = "router"; title = "Какая модель указана на наклейке?";
  } else if (view.coverage === "unknown" && !view.ready) {
    const chip = actionButton(choices.home.UNKNOWN, "chip", () => change("home", "UNKNOWN"));
    chip.dataset.write = "";
    container.append(node("span", "step-title", "Оформить проверку по учебному адресу"), chip);
    return;
  } else {
    const jump = node("a", "jump-summary", "Посмотреть условия");
    jump.href = "#summary-card";
    container.append(jump);
    return;
  }
  container.append(node("span", "step-title", title));
  const chips = node("div", "chips");
  const more = field === "usage" ? null : node("details", "more-addresses");
  const extra = more && node("div", "chips");
  if (more) more.append(node("summary", "", field === "home" ? "Другие учебные адреса" : "Выбрать модель"), extra);
  for (const [id, label] of Object.entries(choices[field])) {
    const chip = actionButton(label, "chip", () => change(field, id));
    chip.dataset.write = "";
    const primary = field === "home" ? id === "H1" || id === "H2" : id === "NONE" || id === "UNKNOWN";
    (more && !primary ? extra : chips).append(chip);
  }
  container.append(chips);
  if (more) container.append(more);
}

function fieldSelect(key, label, value, placeholderText = "Выберите…", customLabel = null) {
  const field = node("div", "field");
  const caption = node("label", "", label);
  caption.htmlFor = "pick-" + key;
  const select = node("select");
  select.id = caption.htmlFor;
  select.dataset.write = "";
  const placeholder = new Option(placeholderText, "");
  placeholder.disabled = true;
  select.add(placeholder);
  if (customLabel) {
    const current = new Option(customLabel, "current-address");
    current.disabled = true;
    select.add(current);
  }
  for (const [code, text] of Object.entries(choices[key])) select.add(new Option(text, code));
  const initialValue = customLabel ? "current-address" : value || "";
  select.value = initialValue;
  select.addEventListener("change", async () => {
    if (!await change(key, select.value)) select.value = initialValue;
  });
  field.append(caption, select);
  return field;
}

function budgetField(value) {
  const form = node("form", "field budget-field");
  const label = node("label", "", "Бюджет, ₽/мес.");
  label.htmlFor = "pick-budget";
  const input = node("input");
  input.type = "number";
  input.id = label.htmlFor;
  input.min = "0";
  input.max = "999999";
  input.inputMode = "numeric";
  input.placeholder = "Без лимита";
  input.value = value;
  input.dataset.write = "";
  const apply = node("button", "chip", "Сохранить");
  apply.type = "submit";
  apply.dataset.write = "";
  form.append(label, input, apply);
  form.onsubmit = async event => {
    event.preventDefault();
    if (input.value !== "" && input.valueAsNumber === value) return;
    await mutate("/api/message", {text: input.value === "" ? "Убери ограничение по бюджету" :
      "Мой бюджет " + input.valueAsNumber + " рублей в месяц"});
  };
  return form;
}

function section(title) {
  const container = node("section", "summary-section");
  if (title) container.append(node("h3", "", title));
  return container;
}

function row(list, label, value) {
  if (value == null || value === "") return;
  const pair = node("div", "cost-row");
  pair.append(node("dt", "", label), node("dd", "", value));
  list.append(pair);
}

function choice(title, caption, selected, fn, enabled = true) {
  const el = actionButton("", "choice", fn);
  el.dataset.write = "";
  el.dataset.unavailable = String(!enabled);
  el.disabled = !enabled;
  el.setAttribute("aria-pressed", String(selected));
  el.append(node("strong", "", title));
  if (caption) el.append(node("small", "", caption));
  return el;
}

function day(date) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(date || ""));
  return match ? match[3] + "." + match[2] + "." + match[1] : "";
}

function offerSection(view) {
  const container = section("Доступные тарифы");
  for (const offer of view.offers) {
    const period = !offer.promo_days && offer.payment_days > 30 ? " в месяц при оплате за " + offer.payment_days + " дней" :
      (offer.promo_days ? " в пересчёте за " : " за ") + offer.period_days + " дней";
    const caption = "До " + amount.format(offer.speed_mbps) + " Мбит/с · " + money(offer.recurring_rub) + period;
    const option = choice(offer.name, caption, view.offer === offer.id, () => change("offer", offer.id));
    option.title = offer.reason || "";
    container.append(option);
    if (offer.id === view.offer && offer.reason) container.append(node("p", "offer-reason", offer.reason));
  }
  const remaining = (view.available_offer_ids || []).filter(id => !view.offers.some(item => item.id === id));
  if (remaining.length) {
    container.append(node("p", "helper", "Также можно выбрать по вашему адресу"));
    for (const id of remaining) {
      const option = choice(tariffNames[id], "Показать условия и сумму на старте", false, () => change("offer", id));
      container.append(option);
    }
  }
  return container;
}

function gearSection(view) {
  const container = section("Скорость с вашим роутером");
  if (!view.router) {
    container.append(node("p", "helper", "Укажите модель роутера, чтобы увидеть ограничение порта."));
    return container;
  }
  const alternatives = view.comparison.filter((item) => item.selectable || item.equipment === "keep");
  for (const item of alternatives) {
    let caption = "Скорость порта пока неизвестна";
    if (isAmount(item.limit_mbps)) {
      caption = "До " + amount.format(item.limit_mbps) + " Мбит/с по кабелю";
      if (isAmount(item.download_minutes)) caption += " · 50 ГБ от " + amount.format(item.download_minutes) + " мин";
    }
    const label = item.label + (item.equipment === "add" ? " · " + money(item.equipment_rub) : "");
    const option = choice(label, caption, view.equipment === item.equipment,
      () => change("equipment", item.equipment), item.selectable !== false);
    if (item.limit_mbps > 0 && item.plan_mbps > 0) {
      const gauge = node("meter", "throughput");
      gauge.min = 0;
      gauge.max = item.plan_mbps;
      gauge.value = item.limit_mbps;
      gauge.setAttribute("aria-label", "Доступная проводная скорость относительно тарифа");
      option.append(gauge);
    }
    container.append(option);
  }
  if (view.router === "NONE") {
    container.append(node("p", "helper", "Для Wi-Fi нужен роутер. Выберите оборудование, если хотите добавить его в заявку. Подбор модели можно обсудить с оператором."));
  } else if (view.router === "UNKNOWN") {
    container.append(node("p", "helper", "Предел скорости ещё неизвестен. Если оформить так, в заявке будет пометка о проверке оборудования специалистом."));
  } else {
    const gear = alternatives.find(item => item.equipment === view.equipment);
    if (gear?.wifi) {
      const summary = "Вход от провайдера — до " + amount.format(gear.wan_mbps) + " Мбит/с. Проводной выход к компьютеру — до " +
        amount.format(gear.lan_mbps) + " Мбит/с. " + gear.wifi + ". Скорость в комнате зависит от телефона, стен и помех. Точный результат даст замер на месте.";
      container.append(disclosure("Что с портами и Wi-Fi", summary, "port-types"));
    }
  }
  if (view.comparison_note && alternatives.some((item) => isAmount(item.download_minutes))) {
    container.append(disclosure("Как рассчитано время", view.comparison_note, "timing"));
  }
  return container;
}

function disclosure(label, text, key) {
  const details = node("details", "sources");
  details.dataset.disclosure = key;
  details.append(node("summary", "", label), node("p", "helper", text));
  return details;
}

function fold(label, body, key) {
  const details = node("details", "fold");
  details.dataset.disclosure = key;
  details.append(node("summary", "", label), body);
  return details;
}

function paymentSchedule(quote) {
  if (quote.promo_days) return "Акция на " + quote.promo_days + " дней. " + (quote.after_promo || "");
  if (quote.payment_days > 30) return "Абонемент на " + quote.payment_days + " дней с полной предоплатой.";
  return "Далее — " + money(quote.recurring_rub) + " за " + quote.period_days + " дней.";
}

function quoteSection(quote) {
  const pendingTerminal = quote.optical_terminal === "missing";
  const container = section(pendingTerminal ? "Предварительный расчёт" : "Первый платёж");
  const total = node("p", "price", money(quote.upfront_rub));
  total.append(node("small", "", pendingTerminal ? "  за тариф и выбранный Wi-Fi-роутер" : "  всего на старте"));
  const list = node("dl", "costs");
  if (quote.promo_days) {
    row(list, "На баланс за " + quote.promo_days + " дней", money(quote.activation_rub));
  } else if (quote.payment_days > 30) {
    row(list, "Абонемент на " + quote.payment_days + " дней", money(quote.prepayment_rub));
  } else {
    row(list, "Первый платёж за " + quote.period_days + " дней", money(quote.recurring_rub));
  }
  row(list, "Подключение", money(quote.connection_rub));
  row(list, "Оборудование", money(quote.equipment_rub));
  container.append(total, node("p", "helper", paymentSchedule(quote)));
  const costs = fold("Из чего складывается сумма", list, "costs");
  container.append(costs);
  if (quote.promo_end || quote.after_promo || quote.terms) {
    const text = [quote.promo_end && "Подключение по акции до " + day(quote.promo_end) + ".", quote.terms, quote.after_promo].filter(Boolean).join(" ");
    container.append(disclosure("Все условия оплаты", text, "terms"));
  }
  return container;
}

function sourceLink(source) {
  if (!source || typeof source.url !== "string") return null;
  let url;
  try { url = new URL(source.url); } catch { return null; }
  if (url.protocol !== "https:") return null;
  const link = node("a", "", source.title || url.hostname);
  link.href = url.href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

function evidenceSection(items) {
  const details = node("details", "sources");
  details.dataset.disclosure = "sources";
  details.append(node("summary", "", "Источники условий (" + items.length + ")"));
  const links = node("ul");
  for (const source of items) {
    const link = sourceLink(source);
    if (!link) continue;
    const li = node("li");
    li.append(link);
    if (day(source.checked_at)) li.append(node("span", "source-date", "Сверено " + day(source.checked_at)));
    links.append(li);
  }
  details.append(links);
  return details;
}

function displayReceipt(order) {
  const block = node("div", "receipt");
  const label = order.status === "received" ? "Принято в учебную очередь" : order.status_label || "Заявка оформлена";
  block.append(node("strong", "", label), node("p", "", "Номер обращения " + order.id));
  if (order.outcome_label) block.append(node("p", "", order.outcome_label));
  const link = node("a", "", "Посмотреть статус обращения");
  link.href = "/status";
  if (embedded) link.target = "_parent";
  block.append(link);
  return block;
}

function coverageHandoff(view) {
  const ticket = view.open_consultations?.coverage;
  if (ticket) return displayReceipt(ticket);
  const send = actionButton("Передать на проверку оператору", "primary",
    () => mutate("/api/handoff", {reason:"coverage"}));
  send.dataset.write = "";
  return send;
}

function confirmButton(view, id) {
  const label = view.order_kind === "coverage" ? "Отправить запрос на проверку" : "Отправить заявку";
  const send = actionButton(label, "primary", () => mutate("/api/confirm", {}));
  send.id = id;
  send.dataset.write = "";
  return send;
}

function planComparison(result) {
  const inner = section("");
  const table = node("table", "compare-plans");
  const caption = node("caption", "", "Со своим роутером · " + (result.router_label || "модель уточняется"));
  table.append(caption);
  const head = table.createTHead().insertRow();
  for (const name of ["Показатель", ...result.rows.map(item => item.name)]) head.append(node("th", "", name));
  const body = table.createTBody();
  for (const [title, key, format] of [
    ["За 30 дней¹", "recurring_rub", money], ["Первый платёж", "first_payment_rub", money],
    ["Предел по кабелю", "limit_mbps", n => amount.format(n) + " Мбит/с"],
    ["50 ГБ, минимум", "download_minutes", n => amount.format(n) + " мин"],
  ]) {
    const tr = body.insertRow();
    tr.append(node("th", "", title));
    for (const item of result.rows) tr.append(node("td", "", isAmount(item[key]) ? format(item[key]) : "Уточним"));
  }
  inner.append(table, node("p", "helper", "¹ Для акции указана цена в пересчёте на 30 дней."));
  if (result.note) inner.append(node("p", "helper", result.note));
  return fold("Сравнить два тарифа на моём роутере", inner, "plan-comparison");
}

function sameSpeedSaving(view) {
  const comparison = view.plan_comparison;
  if (!view.ready || session.order || !comparison?.lower_start_offer ||
      comparison.lower_start_offer === view.offer) return null;
  const current = comparison.rows.find(row => row.offer_id === view.offer);
  const other = comparison.rows.find(row => row.offer_id === comparison.lower_start_offer);
  if (!current || !other) return null;
  const box = node("aside", "wired-saving");
  box.setAttribute("aria-label", "Сравнение тарифов для своего роутера");
  box.append(node("strong", "", "На старте можно заплатить на " + money(current.first_payment_rub - other.first_payment_rub) + " меньше"),
    node("p", "", "У обоих тарифов с вашим " + comparison.router_label + " предел по кабелю — " +
      other.limit_mbps + " Мбит/с. Первый платёж на «" + other.name + "» — " + money(other.first_payment_rub) + "."));
  if (current.payment_days !== other.payment_days) {
    box.append(node("small", "helper", "На «" + other.name + "» оплачивается " + other.payment_days +
      " дней, на выбранном тарифе — " + current.payment_days + "."));
  }
  if (current.external_ip_listed && !other.external_ip_listed) {
    box.append(node("small", "helper", "Внешний IP указан только в карточке «" + current.name + "»."));
  }
  const changes = {offer: other.offer_id};
  if (view.billing_days) changes.billing_days = view.billing_days;
  const choose = actionButton("Выбрать «" + other.name + "»", "chip", () => mutate("/api/action", {changes}));
  choose.dataset.write = "";
  box.append(choose);
  return box;
}

function billingSection(view) {
  const options = view.billing_options || [];
  if (!options.length) return null;
  const body = node("div", "billing-preview");
  const plan = node("select"), term = node("select");
  for (const [title, control] of [["Тариф для сравнения", plan], ["Срок оплаты", term]]) {
    const label = node("label", "review-field", title);
    control.setAttribute("aria-label", title);
    label.append(control);
    body.append(label);
  }
  const unique = new Map(options.map(option => [option.offer_id, option.offer_label]));
  for (const [id, label] of unique) plan.add(new Option(label, id));
  const cheapest = options.filter(o => o.within_budget).sort((a,b) => a.upfront_without_equipment_rub - b.upfront_without_equipment_rub)[0];
  const initial = options.find(o => o.selected) || cheapest || options[0];
  plan.value = initial.offer_id;
  const price = node("p", "");
  price.setAttribute("aria-live", "polite");
  const apply = actionButton("Применить к подбору", "chip", () => mutate("/api/action", {
    changes: {offer: plan.value, billing_days: Number(term.value)},
  }));
  apply.dataset.write = "";
  function showPrice() {
    const selected = options.find(o => o.offer_id === plan.value && o.payment_days === Number(term.value));
    if (!selected) return;
    const details = selected.payment_days === 30 ? "Оплата каждые 30 дней." :
      "Весь абонемент оплачивается сразу. На странице тарифа это " + money(selected.recurring_rub) + " в месяц.";
    price.textContent = details + " Интернет — " + money(selected.prepayment_rub) + ", подключение — " +
      money(selected.connection_rub) + ". До покупки оборудования на старте «" + selected.offer_label + "» — " +
      money(selected.upfront_without_equipment_rub) + "." + (selected.within_budget ? "" : " Ставка выше вашего месячного бюджета.");
    apply.dataset.unavailable = String(selected.selected || !selected.within_budget);
    apply.disabled = busy || apply.dataset.unavailable === "true";
    apply.textContent = selected.selected ? "Уже в подборе" : "Применить к подбору";
  }
  function showTerms(preferred) {
    const choices = options.filter(o => o.offer_id === plan.value);
    term.replaceChildren(...choices.map(o => new Option(o.payment_days + " дней", o.payment_days)));
    const candidate = choices.find(o => o.payment_days === preferred) || choices.find(o => o.within_budget) || choices[0];
    term.value = String(candidate.payment_days);
    showPrice();
  }
  plan.onchange = () => showTerms(Number(term.value));
  term.onchange = showPrice;
  showTerms(initial.payment_days);
  body.append(price, apply);
  const box = fold("Сравнить сроки оплаты", body, "billing");
  if (view.budget_no_match && cheapest) box.open = true;
  return box;
}

function compareHomes(view) {
  const body = node("div", "home-comparison");
  const select = node("select");
  select.setAttribute("aria-label", "Другой адрес для сравнения");
  for (const [id, label] of Object.entries(choices.home)) if (id !== view.home) select.add(new Option(label, id));
  const output = node("div");
  output.setAttribute("aria-live", "polite");
  const compare = actionButton("Сравнить адреса", "chip", async () => {
    compare.disabled = true;
    const id = select.value;
    try {
      const packet = await request("/api/compare-home?home=" + encodeURIComponent(id));
      output.replaceChildren();
      for (const item of [packet.current, packet.alternative]) {
        const card = node("div", "preview-home");
        card.append(node("strong", "", item.address), node("p", "", item.selected || item.offers.join(" / ") ||
          (item.coverage === "business" ? "Подключение для бизнеса" : "Нужна проверка покрытия")));
        if (isAmount(item.first)) card.append(node("p", "", "На старте " + money(item.first) + " · " +
          money(item.per_30_days) + (item.promo_days ? " в пересчёте за 30 дней" : " за 30 дней")));
        if (isAmount(item.limit)) card.append(node("p", "", "До " + item.limit + " Мбит/с на выбранном оборудовании"));
        output.append(card);
      }
      const apply = actionButton("Выбрать " + packet.alternative.address, "chip", () => {
        if (session.revision !== packet.revision) {notice("Условия изменились. Повторите сравнение."); return;}
        change("home", id);
      });
      output.append(apply);
    } catch (e) { output.textContent = e.message; }
    finally { compare.disabled = false; }
  });
  select.onchange = () => output.replaceChildren();
  body.append(select, compare, output);
  return fold("Сравнить с другим домом", body, "homes");
}

function contactSection(view) {
  const body = node("div", "handoff-details");
  const label = node("label", "", "Тема обращения");
  const select = node("select");
  select.id = "handoff-reason";
  select.setAttribute("aria-label", "Тема обращения");
  for (const [id, text] of Object.entries(handoffReasons)) select.add(new Option(text, id));
  select.value = ["unknown","no_offers","unavailable"].includes(view.coverage) ? "coverage" : view.eligibility_note ? "account" : "tariff";
  if (view.optical_terminal === "missing") select.value = "equipment";
  const offered = session.messages.at(-1)?.handoff_reason;
  if (Object.hasOwn(handoffReasons, offered)) select.value = offered;
  if (session.handoff?.reason) select.value = session.handoff.reason;
  label.append(select);
  const details = [view.home_label, view.household || view.usage_label, view.router_label, view.quote?.offer_label];
  const matched = details.filter(Boolean).join(" · ");
  const submit = actionButton("Передать сводку оператору", "chip", async () => {
    if (await mutate("/api/handoff", { reason: select.value }) && session.handoff) {
      notice("Обращение " + session.handoff.id + " · " + session.handoff.status_label);
    }
  });
  submit.dataset.write = "";
  const receipt = node("p", "helper");
  const preview = node("p", "helper");
  function showTicket() {
    const billingIssue = select.value === "duplicate_charge" || select.value === "missing_payment";
    preview.textContent = billingIssue ? "Специалист получит тему проверки и учебный контакт." :
      select.value === "service_outage" ? "Специалист получит тему неполадки, учебный контакт и уже известные сведения о доме и роутере." :
      matched || "Специалист получит тему обращения и учебный контакт.";
    const open = view.open_consultations?.[select.value];
    receipt.hidden = !open;
    receipt.textContent = open ? "Обращение " + open.id + " · " + open.status_label : "";
    submit.hidden = Boolean(open && open.revision === session.revision);
    submit.textContent = open ? "Обновить сводку в обращении" : "Передать сводку оператору";
  }
  select.addEventListener("change", showTicket);
  showTicket();
  const statusLink = node("a", "case-link", "Мои обращения и статус");
  statusLink.href = "/status";
  if (embedded) statusLink.target = "_parent";
  body.append(label, preview, receipt, submit, statusLink);
  return fold("Помощь оператора", body, "handoff");
}

function drawSummary(view) {
  const container = byId("summary-content");
  const opened = new Set([...container.querySelectorAll("details[open]")].map((el) => el.dataset.disclosure));
  const focused = container.contains(document.activeElement) ? document.activeElement.id : "";
  const needsDemoAddress = view.coverage === "unknown" && !view.ready && !view.quote?.address_ref;
  const customAddress = view.home === "UNKNOWN" && view.quote?.address_ref && view.quote.address_ref !== "DEMO-099";
  let next = ["home", "router"].includes(session.pending_clarification) ? session.pending_clarification : null;
  if (!next && (!view.home || needsDemoAddress)) next = "home";
  if (!next && view.budget_no_match) next = "budget";
  if (!next && view.coverage === "connected" && view.offers?.length) {
    if (!view.usage) next = "usage";
    else if (!view.router) next = "router";
  }
  const questions = {home: "Где подключаем интернет?", usage: "Для чего вам интернет?",
    router: "Какой у вас роутер?", budget: "Какой бюджет вам подойдёт?"};
  const heading = byId("summary-heading");
  heading.textContent = questions[next] || (view.quote?.offer_label || "Подключение по адресу");
  heading.tabIndex = -1;
  const selectors = {
    home: fieldSelect("home", "Адрес", needsDemoAddress ? null : view.home,
      "Выберите учебный адрес", customAddress ? view.home_label : null),
    usage: fieldSelect("usage", "Для чего", view.usage, "Выберите, чем будете пользоваться"),
    router: fieldSelect("router", "Роутер", view.router, "Выберите модель"),
  };
  if (isAmount(view.monthly_budget_rub)) selectors.budget = budgetField(view.monthly_budget_rub);
  container.replaceChildren();
  if (selectors[next]) {
    selectors[next].classList.add("summary-next");
    container.append(selectors[next]);
  }
  const fields = node("div", "fields");
  for (const [key, field] of Object.entries(selectors)) {
    if (key !== next && (key === "budget" || view[key])) fields.append(field);
  }
  if (fields.childElementCount) {
    const label = view.home_label && next !== "home" ? view.home_label + " · изменить" : "Изменить данные";
    container.append(fold(label, fields, "fields"));
  }
  if (view.quote?.household) container.append(node("p", "status-line", view.quote.household));
  if (view.budget_no_match) {
    container.append(node("p", "helper", view.budget_note));
  }
  if (view.review_question) container.append(node("p", "status-line", view.review_question));
  if (view.schedule_note) container.append(node("p", "status-line", view.schedule_note));
  if (view.optical_note) container.append(node("p", view.optical_terminal === "missing" ? "changes" : "status-line", view.optical_note));
  if (view.eligibility_note) {
    const eligibility = section("Условия акции для этой квартиры");
    eligibility.append(node("p", "helper", view.eligibility_note));
    container.append(eligibility);
  }
  if (!view.review_question && ["home", "router"].includes(session.pending_clarification)) {
    const prompt = session.pending_clarification === "home" ? "Уточните дом и корпус." : "Модель указана на наклейке роутера.";
    container.append(node("p", "helper", prompt));
  }
  if (["business","unknown","unavailable","no_offers"].includes(view.coverage)) {
    const titles = {business: "Подключение для бизнеса", unknown: "Покрытие пока неизвестно",
      no_offers: "В доме нет доступных тарифов", unavailable: "Справочник временно недоступен"};
    const info = section(titles[view.coverage]);
    info.append(node("p", "helper", view.coverage_reason));
    container.append(info);
  }
  if (view.quote?.kind === "connection" && !next) container.append(quoteSection(view.quote));
  if (embedded) {
    const saving = sameSpeedSaving(view);
    if (saving) container.append(saving);
  }
  if (session.order) container.append(displayReceipt(session.order));
  else if (view.coverage === "unavailable") container.append(coverageHandoff(view));
  else if (view.ready) container.append(confirmButton(view, "confirm-order"));
  const changes = session.change_summary || [];
  if (Array.isArray(changes) && changes.length) {
    const changed = node("div", "changes");
    changed.append(node("strong", "", "Что изменилось"));
    const items = node("ul");
    for (const text of changes) items.append(node("li", "", text));
    changed.append(items);
    container.append(changed);
  }
  if (view.offers?.length) {
    const offers = offerSection(view);
    const hasRouterOptions = view.router && view.comparison?.length;
    if (hasRouterOptions && view.ready) offers.append(gearSection(view));
    const label = hasRouterOptions && view.ready ? "Тарифы и оборудование" : "Тарифы по адресу";
    if (!hasRouterOptions || !view.ready) offers.querySelector("h3").remove();
    const tariffPicker = fold(label, offers, "offers");
    if (session.pending_clarification === "offer") tariffPicker.open = true;
    container.append(tariffPicker);
  }
  if (!next && !view.ready && view.router && view.comparison?.length) container.append(gearSection(view));
  const billing = billingSection(view);
  if (billing) {
    if (session.pending_clarification === "billing_days") billing.open = true;
    container.append(billing);
  }
  const details = node("div", "selection-details");
  if (view.budget_note && !view.budget_no_match) details.append(node("p", "helper", view.budget_note));
  if (view.plan_comparison?.rows?.length === 2) details.append(planComparison(view.plan_comparison));
  if (view.home) details.append(compareHomes(view));
  if (view.evidence?.length) details.append(evidenceSection(view.evidence));
  if (details.childElementCount) container.append(fold("Сравнение и источники", details, "more"));
  if (view.ready && !session.order) {
    const form = node("a", "case-link form-link", "Посмотреть заполненную форму на сайте →");
    form.href = "/site/order/";
    if (embedded) form.target = "_parent";
    container.append(form);
  }
  container.append(contactSection(view));
  for (const detail of container.querySelectorAll("details")) {
    if (opened.has(detail.dataset.disclosure)) detail.open = true;
  }
  if (focused) {
    const previous = byId(focused);
    const target = previous && !previous.closest("details:not([open])") ? previous :
      (selectors[next]?.querySelector("select,input") || heading);
    target.focus({preventScroll:true});
  }
}

function fitWidgetToStep() {
  if (!embedded || !window.frameElement?.hasAttribute("data-sky-widget")) return;
  const summary = document.body.classList.contains("view-summary");
  const section = document.querySelector(summary ? "#summary-card" : ".chat-card");
  const started = session?.messages?.length > 1 || session?.view.home || session?.view.router || session?.view.usage;
  const expanded = started || section.querySelector("details[open]") || !byId("product-context").hidden;
  window.frameElement.toggleAttribute("data-expanded", Boolean(expanded));
}

function accept(data) {
  session = data;
  byId("mode").textContent = data.mode === "cloud-demo" ? "Разбор · Qwen3.8-Max" : "На связи";
  drawMessages(data.messages || []);
  drawStep(data.view);
  drawSummary(data.view);
  if (data.messages?.length > 1) {
    const explanation = document.createElement("div");
    const trace = data.messages.at(-1)?.trace;
    const explanationByMode = {
      catalog: "Последний вопрос получил ответ из справочника SkyNet с датированными источниками.",
      local: "Последнюю свободную реплику разбирала локальная языковая модель.",
      ollama: "Последнюю свободную реплику разбирала локальная модель Ollama.",
      "cloud-demo": "Qwen3.8-Max помогла понять вашу реплику. Тариф и цену проверил расчёт по каталогу SkyNet.",
      "related-material": "По формулировке вопроса RuBERT на вашем устройстве подобрал статью. Ссылка на источник находится под ответом.",
      "local-rag": "Локальная модель выбрала фразы из найденной справки. Источники указаны под ответом.",
      "local-retrieval": "Ответ собран из найденной справки. Источники указаны под ответом.",
      "ticket-status": "Статус прочитан из журнала обращений этой учебной сессии."
    };
    const engine = explanationByMode[trace?.mode] || explanationByMode[data.mode] || (String(data.mode).includes(":") ? "Последнюю реплику разобрали правила в резервном режиме." :
      "В этом подборе использованы кнопки или локальные правила разбора текста.");
    explanation.append(node("p", "helper", engine), node("p", "helper",
      "Покрытие взято из учебной базы домов. Цены и пределы портов взяты из справочника с источниками. Сервер пересчитывает сумму и передаёт её оператору после подтверждения."));
    byId("summary-content").append(fold("Как получен ответ", explanation, "trace"));
  }
  fitWidgetToStep();
}

function operatorCard(order) {
  const quote = order.quote || {};
  const card = node("article", "order-card");
  const title = order.kind === "coverage" ? "Проверка покрытия" :
    order.kind === "consultation" ? quote.reason || "Консультация" : "Заявка на подключение";
  card.append(node("h2", "", title), node("p", "case-state", order.status_label || "Принято"));
  if (order.outcome_label) card.append(node("p", "helper", order.outcome_label));
  card.append(node("p", "order-meta", "Обращение " + order.id));
  if (quote.next_step) card.append(node("p", "helper", quote.next_step));
  const list = node("dl", "costs");
  row(list, "Адрес", quote.home_label);
  row(list, "Сценарий", quote.usage_label);
  row(list, "Условия дома", quote.household);
  row(list, "Учебный контакт", quote.contact_ref);
  row(list, "Тариф", quote.offer_label);
  if (quote.requested_offer_label && !quote.offer_label) row(list, "Хочет подключить · уточнить доступность", quote.requested_offer_label);
  if (!quote.promo_days && quote.payment_days > 30) {
    row(list, "Абонемент", quote.payment_days + " дней · " + money(quote.prepayment_rub));
  }
  if (isAmount(quote.recurring_rub)) row(list,
    !quote.promo_days && quote.payment_days > 30 ? "Цена за месяц по карточке" :
      (quote.promo_days ? "В пересчёте за " : "За ") + quote.period_days + " дней", money(quote.recurring_rub));
  row(list, "Роутер клиента", quote.router_label);
  row(list, "Оборудование", quote.equipment_label);
  if (quote.optical_terminal === "missing") row(list, "Оптический терминал", "У гостя отсутствует. Уточнить оборудование и итоговую стоимость.");
  if (quote.equipment_requires_review) row(list, "Проверка модели", "Нужно уточнение у клиента");
  if (isAmount(quote.limit_mbps)) row(list, "Предел по кабелю", amount.format(quote.limit_mbps) + " Мбит/с");
  if (isAmount(quote.upfront_rub)) row(list, "При подключении", money(quote.upfront_rub));
  card.append(list);
  if (quote.coverage_note && order.kind === "coverage") card.append(node("p", "helper", quote.coverage_note));
  if (quote.evidence?.length) card.append(evidenceSection(quote.evidence));
  if (!customerStatus && order.status !== "closed") {
    const working = order.status === "working";
    let outcome;
    if (working && order.kind === "connection") {
      const label = node("label", "review-field", "Итог проверки условий");
      outcome = node("select");
      for (const [key, text] of [["","Выберите результат"], ["clean","Приняты без уточнений"], ["clarification","Потребовалось уточнение"], ["declined","Клиент отказался"]]) outcome.add(new Option(text, key));
      label.append(outcome);
      card.append(label);
    }
    const advance = actionButton(working ? "Завершить обращение" : "Взять в работу", "chip", async () => {
      if (outcome && !outcome.value) { outcome.focus(); return; }
      advance.disabled = true;
      try {
        const body = { id: order.id, status: working ? "closed" : "working" };
        if (outcome) body.outcome = outcome.value;
        await request("/api/status", body);
        await drawOrders();
      } catch {
        notice("Не удалось изменить статус. Обновите очередь и попробуйте снова.");
        advance.disabled = false;
      }
    });
    card.append(advance);
  }
  return card;
}

async function drawOrders() {
  const refresh = byId("refresh-orders");
  refresh.disabled = true;
  notice();
  try {
    const [orderResult, metricsResult, reviews] = await Promise.allSettled([request("/api/tickets"), customerStatus ? null : request("/api/metrics"), customerStatus ? null : request("/api/review-metrics")]);
    if (!customerStatus && metricsResult.status === "fulfilled") drawMetrics(metricsResult.value);
    else byId("metrics").hidden = true;
    if (!customerStatus && reviews.status === "fulfilled" && reviews.value) {
      const r = reviews.value;
      byId("metrics-note").append(document.createTextNode(r.reviewed ? " Оператор принял условия без уточнений в " + r.clean + " из " + r.reviewed + " оценённых заявок." : " Для оценки полноты заявки оператор отмечает итог при её закрытии."));
    }
    if (orderResult.status === "rejected") throw orderResult.reason;
    const { tickets: orders } = orderResult.value;
    const list = byId("orders-list");
    list.replaceChildren();
    if (orders.length) {
      for (const order of orders) list.append(operatorCard(order));
    } else {
      const empty = node("div", "order-card empty-order");
      const link = node("a", "", "Перейти к подбору →");
      link.href = "/";
      empty.append(node("h2", "", "Очередь пуста"), node("p", "helper", "Здесь появятся обращения, отправленные после подтверждения условий."), link);
      list.append(empty);
    }
  } catch {
    notice("Не удалось загрузить очередь. Нажмите «Обновить», чтобы повторить.");
  } finally {
    refresh.disabled = false;
  }
}

function drawMetrics(metrics) {
  const labels = {
    started: "Начатые подборы", quoted: "Получили расчёт", ready: "Расчёт был готов к отправке",
    connections: "Подборы с заявкой", coverage_requests: "Подборы с запросом покрытия", corrected: "Уточнили данные",
  };
  const list = byId("metrics-values");
  list.replaceChildren();
  for (const [key, label] of Object.entries(labels)) {
    const cell = node("div", "metric");
    cell.append(node("dt", "", label), node("dd", "", isAmount(metrics[key]) ? amount.format(metrics[key]) : "—"));
    list.append(cell);
  }
  let note = window.skyJury ? "Подборы в этой вкладке." : "Подборы на учебном стенде.";
  if (metrics.started > 0 && isAmount(metrics.connections) && metrics.connections <= metrics.started) {
    note += " Заявку на подключение отправили в " + metrics.connections + " из " + metrics.started +
      " подборов (" + amount.format(100 * metrics.connections / metrics.started) + " %).";
  }
  note += " Считаем диалог о подборе или выбор на форме, включая региональные тарифы. Просмотры сайта, проверка статуса и разбор списаний сами по себе подбор не открывают.";
  byId("metrics-note").textContent = note;
  const method = node("a", "", "Как проверены счётчики");
  method.href = "/quality/#funnel-check";
  byId("metrics-note").append(document.createTextNode(" "), method);
  byId("metrics").hidden = false;
}

async function start() {
  const isOperator = location.pathname.replace(/\/$/, "") === "/operator";
  byId(isOperator || customerStatus ? "operator" : "customer").hidden = false;
  byId(isOperator ? "nav-orders" : customerStatus ? "nav-status" : "nav-chat").setAttribute("aria-current", "page");
  if (isOperator || customerStatus) {
    if (customerStatus) {
      byId("inbox-heading").textContent = "Мои обращения";
      byId("inbox-caption").textContent = "Номер, статус и согласованные условия по каждому обращению.";
    }
    document.title = byId("inbox-heading").textContent + " · Sky";
    byId("refresh-orders").addEventListener("click", drawOrders);
    await drawOrders();
    return;
  }
  const input = byId("message-input");
  const photo = byId("photo-details");
  function closePhoto() {
    photo.open = false;
    photo.querySelector("summary").focus();
  }
  byId("close-photo").addEventListener("click", closePhoto);
  photo.addEventListener("keydown", event => {
    if (event.key === "Escape" && photo.open) {
      event.stopPropagation();
      closePhoto();
    }
  });
  byId("operator-help").addEventListener("click", () => openSummaryField("handoff-reason"));
  if (embedded) {
    document.body.classList.add("embedded");
    document.addEventListener("toggle", fitWidgetToStep, true);
    const tabs = node("nav", "embed-tabs");
    tabs.setAttribute("aria-label", "Разделы помощника");
    const setTab = summary => {
      if (summary && session?.order && !busy) {
        const current = session;
        request("/api/session").then(fresh => {
          if (!busy && session === current && fresh.revision === current.revision && fresh.order &&
              (fresh.order.status !== current.order.status || fresh.order.outcome !== current.order.outcome)) {
            session.order = fresh.order;
            drawSummary(session.view);
          }
        }).catch(() => notice("Не удалось обновить статус заявки. Откройте «Мои обращения», чтобы проверить его снова."));
      }
      document.body.classList.toggle("view-summary", summary);
      dialogue.setAttribute("aria-pressed", String(!summary));
      calculation.setAttribute("aria-pressed", String(summary));
      fitWidgetToStep();
    };
    const dialogue = actionButton("Диалог", "", () => setTab(false));
    const calculation = actionButton("Мой подбор", "", () => setTab(true));
    window.addEventListener("sky:show-summary", () => setTab(true));
    tabs.append(dialogue, calculation);
    document.querySelector("#customer .workspace").before(tabs);
    setTab(false);
    byId("step-panel").addEventListener("click", event => {
      if (event.target.closest('a[href="#summary-card"]')) { event.preventDefault(); setTab(true); }
    });
  }
  const offer = tariffNames[params.get("offer")];
  const product = params.get("product") === "CUDY_WR3000" ? "Cudy WR3000" : "";
  if (embedded && (product || offer)) {
    const box = byId("product-context");
    box.hidden = false;
    box.append(node("span", "step-title", "Вы смотрите · " + (product || offer)));
    const question = product ? "Сколько стоит заменить мой роутер на Cudy WR3000?" : "Какой первый платёж у тарифа " + offer + "?";
    const ask = actionButton(product ? "Сколько стоит замена?" : "Узнать условия тарифа", "chip",
      () => mutate("/api/message", { text: question }));
    ask.dataset.write = "";
    box.append(ask);
  }
  const form = byId("chat-form");
  function fitInput() {
    input.style.height = "auto";
    input.style.height = Math.min(118, input.scrollHeight) + "px";
    updateSend();
  }
  input.addEventListener("input", () => {
    if (queuedQuestion !== null && input.value !== queuedQuestion) {
      queuedQuestion = null;
      byId("startup-note").textContent = "Отправьте изменённый вопрос.";
    }
    fitInput();
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  async function sendQuestion(original) {
    if (await mutate("/api/message", { text: original.trim() }) && input.value === original) {
      input.value = "";
      fitInput();
    }
  }
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!input.value.trim() || busy) return;
    if (session) {
      void sendQuestion(input.value);
    } else if (connecting && queuedQuestion === null) {
      queuedQuestion = input.value;
      byId("startup-note").textContent = "Вопрос отправится, когда откроется чат.";
      updateSend();
    }
  });
  byId("reset").addEventListener("click", async () => {
    if (!await mutate("/api/reset", {})) return;
    input.value = "";
    fitInput();
    byId("photo-details").open = false;
    window.dispatchEvent(new Event("sky-reset-photo"));
  });
  async function connect() {
    if (connecting || session) return;
    connecting = true;
    setBusy(false);
    byId("startup-actions").hidden = true;
    byId("mode").textContent = "Загрузка…";
    const note = byId("startup-note");
    note.textContent = "";
    const slow = setTimeout(() => {
      note.textContent = queuedQuestion !== null ? "Ваш вопрос в очереди." : "Чат загружается… Можно писать.";
    }, 3000);
    let deadline;
    try {
      const timeout = new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error("timeout")), 60000); });
      const data = await Promise.race([request("/api/session"), timeout]);
      const pending = queuedQuestion;
      queuedQuestion = null;
      byId("startup-welcome").remove();
      accept(data);
      if (pending !== null && pending === input.value) await sendQuestion(pending);
    } catch {
      queuedQuestion = null;
      byId("mode").textContent = "Нет связи";
      note.textContent = "Не удалось запустить помощника. " +
        (input.value.trim() ? "Ваш вопрос остался в поле. " : "") + "Попробуйте ещё раз или откройте тарифы.";
      byId("startup-actions").hidden = false;
    } finally {
      clearTimeout(slow);
      clearTimeout(deadline);
      connecting = false;
      setBusy(false);
    }
  }
  byId("retry-start").addEventListener("click", connect);
  await connect();
}

start();
