import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const origin = new URL(process.env.BASE_URL || "http://127.0.0.1:8787");
if (!["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname)) {
  throw new Error("Run the browser checks against a local copy with its own database.");
}
const browser = await chromium.launch({
  executablePath: process.env.BROWSER_BIN || undefined,
  channel: process.env.BROWSER_BIN ? undefined : "msedge",
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
page.setDefaultTimeout(16000);
const errors = [];
page.on("pageerror", error => errors.push(error.message));

async function chat(action) {
  const arrival = page.waitForResponse(r => r.url().endsWith("/api/chat") && r.request().method() === "POST");
  await action();
  const response = await arrival;
  assert.equal(response.status(), 200);
  return response.json();
}
async function say(text) {
  const input = page.getByRole("textbox", {name: "Сообщение для помощника SkyNet"});
  return chat(async () => { await input.fill(text); await input.press("Enter"); });
}
async function checkRouterAndOpenForm(selectedEquipmentId) {
  const summary = await say("Подготовьте заявку");
  const quote = summary.cards.find(card => card.type === "application_summary");
  assert.ok(quote?.ready);
  const card = page.locator(".skynet-bot-card--summary").last();
  const routerLine = root => root.locator(":scope > div").filter({has:page.getByText("Роутер", {exact:true})});
  const line = await routerLine(card.locator(".skynet-bot-summary-grid")).innerText();
  if (selectedEquipmentId) {
    const item = quote.snapshot.equipment.find(item => item.role === "router" && item.id === selectedEquipmentId);
    assert.ok(item?.model && item.priceRub != null);
    assert.ok(line.includes(item.model) && line.includes(item.priceRub.toLocaleString("ru-RU")));
    assert.match(line, /покупка.*₽ разово/u);
  } else {
    assert.match(line, /свой Cudy WR3000.*покупка не включена/u);
  }
  await chat(() => card.getByRole("button", {name:"Открыть форму заявки"}).click());
  assert.equal(await routerLine(page.locator(".skynet-bot-snapshot")).innerText(), line);
  return summary;
}
async function openChat() {
  const ready = page.waitForResponse(r => r.url().endsWith("/api/session"));
  await page.getByRole("button", {name: /Открыть чат/}).click();
  assert.ok((await ready).ok());
}
async function submit(kind) {
  const form = page.locator("form.skynet-bot-form");
  await form.waitFor();
  const trainingCopy = /учебн|вымышлен|конкурсн[а-я]* стенд|demo_confirmed|demo_eligible/iu;
  assert.doesNotMatch(await form.innerText(), trainingCopy);
  await form.getByLabel("Имя", {exact:true}).fill("Гость");
  const phone = form.getByLabel("Телефон", {exact:true});
  await phone.fill("123");
  await form.getByRole("button", {name:"Назад к чату"}).click();
  if (kind === "applications")
    await chat(() => page.getByRole("button", {name:"Оформить", exact:true}).click());
  else
    await page.getByRole("button", {name:"Проверить покрытие", exact:true}).click();
  assert.equal(await form.getByLabel("Имя", {exact:true}).inputValue(), "Гость");
  assert.equal(await phone.inputValue(), "123");
  assert.equal(await form.getByRole("checkbox").isChecked(), false);
  await form.getByRole("checkbox").check();
  const send = form.locator('button[type="submit"]');
  await send.click();
  const validation = await form.getByRole("alert").innerText();
  assert.match(validation, /телефон/iu);
  assert.doesNotMatch(validation, trainingCopy);
  await phone.fill("+7 (000) 000-12-34");
  let originalAddress;
  if (kind === "applications") {
    const path = "**/api/applications";
    for (const code of ["session_busy", "quote_changed"]) {
      await page.route(path, route => route.fulfill({ status: 409, contentType: "application/json",
        body: JSON.stringify({ code, error: code === "session_busy" ? "Предыдущее действие ещё выполняется." : "Проверьте условия ещё раз." }) }), { times: 1 });
      await send.click();
      await form.getByRole("alert").filter({ hasText: code === "session_busy" ? "ещё выполняется" : "условия ещё раз" }).waitFor();
      if (code === "session_busy") {
        assert.equal(await send.isEnabled(), true);
        assert.equal(await form.getByRole("checkbox").isChecked(), true);
      } else {
        await chat(() => form.getByRole("button", { name: "Посмотреть актуальные условия" }).click());
        assert.equal(await form.getByLabel("Телефон", { exact: true }).inputValue(), "+7 (000) 000-12-34");
        assert.equal(await form.getByRole("checkbox").isChecked(), false);
        await form.getByRole("checkbox").check();
        assert.equal(await send.isEnabled(), true);
      }
    }
  } else {
    const address = form.getByLabel("Адрес для проверки");
    originalAddress = await address.inputValue();
    assert.match(originalAddress, /99$/);
    await address.fill(originalAddress.replace(/99$/, "98"));
    assert.equal(await form.getByRole("checkbox").isChecked(), false);
    assert.equal(await send.isEnabled(), false);
    await form.getByRole("checkbox").check();
  }
  const saved = page.waitForResponse(r => r.url().endsWith("/api/" + kind));
  await send.click();
  const response = await saved;
  if (originalAddress) {
    const request = response.request().postDataJSON();
    assert.equal(request.originalAddressText, originalAddress);
    assert.equal(request.addressText, originalAddress.replace(/99$/, "98"));
    assert.equal(request.consent, true);
  }
  const body = await response.json();
  assert.ok(response.ok(), JSON.stringify(body));
  const id = (body.application || body.coverageRequest).id;
  await page.getByText(id, {exact:true}).waitFor();
  await page.getByRole("button", {name:"Вернуться в диалог"}).click();
  return id;
}

try {
  const landing = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  await landing.clock.install({ time: new Date("2026-11-30T20:58:00Z") });
  await landing.goto(origin.href);
  const internetPrice = landing.locator(".service-card").filter({ has: landing.getByRole("heading", { name: "Интернет", exact: true }) }).locator(".price");
  await internetPrice.getByText("325", { exact: true }).waitFor();
  const promotions = landing.locator('.hero-slide a[href*="hochu-skynet-"]');
  assert.ok(await promotions.count() >= 2);
  await landing.clock.fastForward(120_000);
  await internetPrice.waitFor({ state: "detached" });
  assert.equal(await promotions.count(), 0);
  await landing.reload();
  assert.equal(await internetPrice.count(), 0);
  assert.equal(await promotions.count(), 0);
  assert.ok(await landing.locator(".hero-slide a").count() >= 2);
  for (const current of [true, false]) {
    await landing.clock.setSystemTime(new Date(current ? "2026-11-30T15:00:00Z" : "2026-12-01T15:00:00Z"));
    for (const path of ["internet/", "internet/tarify/"]) {
      await landing.goto(new URL(path, origin).href);
      const cards = landing.locator('.tariff-grid h2 a[href*="hochu-skynet-"]');
      if (current) await cards.first().waitFor();
      assert.equal(await cards.count(), current ? 3 : 0);
    }
    for (const [speed, price] of [[100, 325], [400, 575], [1000, 540]]) {
      await landing.goto(new URL("internet/tarify/hochu-skynet-" + speed + "/", origin).href);
      const article = landing.locator(".tariff-detail");
      if (current) {
        await article.getByRole("link", { name: "ПОДКЛЮЧИТЬ", exact: true }).waitFor();
        assert.equal(await article.locator(".money-number").innerText(), String(price));
      } else {
        await article.getByRole("link", { name: "Посмотреть доступные тарифы" }).waitFor();
        assert.equal(await article.getByRole("link", { name: "ПОДКЛЮЧИТЬ", exact: true }).count(), 0);
        assert.equal(await article.locator(".money-number").count(), 0);
      }
    }
  }
  await landing.close();
  console.log("Browser: November banners and advertised internet price expire at Moscow midnight");

  const catalog = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  const failedSegments = [];
  catalog.on("response", res => {
    // Workers Assets redirects unescaped $ characters to their canonical percent-encoded paths.
    if (res.url().includes("/__next.") && res.status() >= 400)
      failedSegments.push(res.status() + " " + res.url());
  });
  await catalog.goto(origin.href);
  await catalog.getByRole("button", { name: "Понятно" }).click();
  await catalog.getByRole("button", { name: /Открыть чат/ }).click();
  const draft = catalog.getByRole("textbox", { name: "Сообщение для помощника SkyNet" });
  await draft.fill("Сколько стоит пакет Медиа за 90 дней?");
  await draft.press("Enter");
  const references = catalog.locator(".skynet-bot-sources").last();
  await references.locator("summary").click();
  assert.equal(await references.getByRole("link", { name: /ТВ-пакет «Медиа»/ }).getAttribute("href"),
    "https://skynet.ru/tv/pakety/tarif-media/");
  await draft.fill("Ещё один вопрос");
  await catalog.getByRole("navigation", { name: "Услуги", exact: true }).getByRole("link", { name: "Интернет", exact: true }).click();
  await catalog.waitForURL(new URL("/internet/", origin).href);
  await catalog.getByRole("navigation", { name: "Разделы домашнего интернета" }).getByRole("link", { name: "Интернет тарифы" }).click();
  await catalog.waitForURL(new URL("/internet/tarify/", origin).href);
  assert.equal(await draft.inputValue(), "Ещё один вопрос");
  assert.deepEqual(failedSegments, []);
  await catalog.close();
  console.log("Browser: official TV source opens in the chat and catalog navigation preserves the draft without prefetch errors");

  await page.goto(origin.href);
  await openChat();
  const film = await say("Санкт-Петербург, улица Липовых Аллей, 10. Живу один, смотрю кино. Мой роутер Cudy WR3000.");
  assert.equal(film.state.resolvedAddress.coverageStatus, "demo_confirmed");
  const tariff = page.locator(".skynet-bot-card").filter({has:page.getByText(/^[ТT][-‑]100$/)});
  const period = tariff.getByRole("button",{name:/90 дн/});
  await chat(() => period.last().click());
  const summary = await checkRouterAndOpenForm();
  const quote = summary.cards.find(c => c.type === "application_summary");
  assert.equal(quote.ready, true, JSON.stringify(quote));
  assert.equal(quote.snapshot.totalDueNowRub, 2400);
  assert.ok(quote.quoteVersion);
  const app = await submit("applications");
  console.log("Browser: film address → 90 days → 2400 RUB → confirmed receipt", app);

  await page.getByRole("button", {name:"Начать новый диалог"}).click();
  await say("Санкт-Петербург, Демо-улица, дом 99, квартира");
  await page.getByRole("button",{name:"Проверить покрытие",exact:true}).click();
  const coverage = await submit("coverage-requests");
  const queued = page.waitForResponse(r => r.url().endsWith("/api/handoff"));
  await page.getByRole("button", {name:"Сводка для оператора"}).click();
  const ticket = (await (await queued).json()).ticket.id;
  await page.getByText(new RegExp(ticket)).waitFor();
  console.log("Browser: unknown coverage and operator receipts", coverage, ticket);

  await page.setViewportSize({width:320,height:568});
  const titleFits = await page.locator(".skynet-bot-header-title strong, .skynet-bot-header-title small")
    .evaluateAll(labels => labels.length === 2 && labels.every(label => label.scrollWidth <= label.clientWidth));
  assert.ok(titleFits, "Chat title and subtitle should fit at 320px");
  const photo = page.locator("details.skynet-bot-photo");
  const file = photo.getByLabel("Выбрать фото", {exact:true});
  const model = photo.getByRole("textbox", {name:"Модель роутера"});
  const confirm = photo.getByRole("button", {name:"Подтвердить модель"});
  const sample = fileURLToPath(new URL("../skynet-site/public/router-label/demo-label.png", import.meta.url));
  const faded = fileURLToPath(new URL("../skynet-site/public/router-label/demo-unreadable.png", import.meta.url));
  await photo.locator("summary").click();
  assert.equal(await photo.locator("input[type=range], canvas, select").count(), 0);
  assert.equal(await confirm.isEnabled(), false);

  const seen = [];
  const observe = req => seen.push({method:req.method(),url:req.url()});
  page.on("request",observe);
  await file.setInputFiles(faded);
  await file.setInputFiles(sample);
  await photo.getByText("Сверьте название с наклейкой.").waitFor({timeout:90000});
  assert.equal(await model.inputValue(), "TP-Link Archer C64");
  const leaked = seen.filter(r => {
    const url = new URL(r.url);
    if (url.protocol === "data:" || url.protocol === "blob:") return false;
    return r.method !== "GET" || url.origin !== origin.origin;
  });
  assert.equal(leaked.length, 0, "Unexpected outgoing request during OCR");
  page.off("request",observe);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),false);

  async function acceptModel(expected) {
    const sent = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith("/api/chat"));
    const response = await chat(() => confirm.click());
    assert.equal((await sent).postDataJSON().message, "Мой роутер — " + expected);
    await model.waitFor({state:"hidden"});
    return response.state;
  }
  await acceptModel("TP-Link Archer C64");
  console.log("Browser: replacing a file runs OCR locally; confirmation sends only the selected model");

  await photo.locator("summary").click();
  await file.setInputFiles(faded);
  await photo.getByText("Не удалось прочитать модель. Введите её вручную.").waitFor({timeout:90000});
  assert.equal(await model.inputValue(), "");
  assert.equal(await confirm.isEnabled(), false);
  await model.fill("Archer C50");
  await acceptModel("TP-Link Archer C50");
  console.log("Browser: unreadable label leaves the field empty; manual model is accepted");

  await photo.locator("summary").click();
  await file.setInputFiles(sample);
  await page.getByRole("button", {name:"Закрыть чат"}).click();
  await page.getByRole("button", {name:/Открыть чат/}).click();
  await photo.locator("summary").click();
  assert.equal(await model.inputValue(), "");
  await file.setInputFiles(sample);
  await model.fill("Cudy WR3000");
  const withRouter = await acceptModel("Cudy WR3000");
  assert.match(withRouter.clientRouter?.model ?? "", /WR3000/i);
  console.log("Browser: closing during OCR or typing before it finishes keeps the latest choice");

  await photo.locator("summary").click();
  const sentChat = [];
  const record = request => {
    if (request.method() === "POST" && request.url().endsWith("/api/chat")) {
      sentChat.push(request.postDataJSON().message);
    }
  };
  page.on("request",record);
  await file.setInputFiles(faded);
  await photo.getByText("Не удалось прочитать модель. Введите её вручную.").waitFor({timeout:90000});
  assert.deepEqual(sentChat, []);
  await model.fill("Cudy WR3000 v17");
  const unknown = await chat(() => confirm.click());
  page.off("request",record);
  assert.deepEqual(sentChat, ["Не знаю модель роутера"]);
  assert.equal(unknown.state.clientRouter, null);
  assert.equal(unknown.state.routerCheck, null);
  assert.equal(unknown.state.keepCurrentRouter, false);
  await photo.getByText(/Точной модели нет в справочнике/).waitFor();
  console.log("Browser: uncertain OCR sends nothing; explicit unknown model clears the previous router");

  if (process.env.ADMIN_TOKEN) {
    const admin = await browser.newPage();
    await admin.goto(new URL("operator/",origin).href);
    await admin.getByLabel("Ключ сотрудника").fill(process.env.ADMIN_TOKEN);
    await admin.getByRole("button",{name:"Открыть очередь"}).click();
    await admin.getByText(new RegExp(coverage)).waitFor();
    await admin.getByText(new RegExp(ticket)).waitFor();
    await admin.getByRole("button",{name:"Выйти"}).click();
    assert.equal(await admin.locator("#rows li").count(),0);
    console.log("Browser: both customer receipts match the protected operator queue");
  }

  // Losing the first response to "start again" must leave no orderable state from the previous customer.
  const photoPanel = page.locator("details.skynet-bot-photo");
  if (await photoPanel.evaluate(element => element.open)) await photoPanel.locator("summary").click();
  await page.route("**/api/session", route => route.abort("internetdisconnected"));
  await page.getByRole("button", { name: "Начать новый диалог" }).click();
  const retry = page.getByRole("button", { name: "Повторить", exact: true });
  await retry.waitFor();
  assert.equal(await page.locator(".skynet-bot-status-bar").count(), 0);
  assert.equal(await page.getByRole("button", { name: "Оформить", exact: true }).count(), 0);
  await page.unroute("**/api/session");
  const recovery = page.waitForResponse(r => r.url().endsWith("/api/session"));
  await retry.click();
  assert.equal((await recovery).status(), 201);
  await page.getByText("Адрес не указан", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Сводка для оператора" }).focus();
  await page.keyboard.press("Shift+Tab");
  assert.ok(await page.getByRole("dialog").evaluate(panel => panel.contains(document.activeElement)));
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.activeElement?.matches(".skynet-bot-launcher-btn"));
  console.log("Browser: a failed reset releases the previous address; retry opens a clean chat and keyboard focus returns");

  await page.getByRole("button", { name: /Открыть чат/ }).click();
  await say("Санкт-Петербург, улица Липовых Аллей, 10. Нас четверо. Двое ведут видеозвонки, дети скачивают большие игры. Мой роутер TP-Link Archer C50.");
  assert.equal(await page.getByRole("button", { name: "Сначала выберите тариф" }).first().isEnabled(), false);
  const faster = page.locator(".skynet-bot-card").filter({has:page.getByText(/^[ТT][-‑]400$/)}).last();
  await chat(() => faster.getByRole("button", {name:"Выбрать этот тариф"}).click());
  let committedSelection;
  await page.route("**/api/chat", async route => {
    committedSelection = route.request().postDataJSON().clientAction;
    const saved = await route.fetch();
    assert.ok(saved.ok());
    await route.abort("internetdisconnected");
  });
  await page.getByRole("button", { name: "Добавить роутер к заявке" }).filter({visible:true}).last().click();
  await retry.waitFor();
  await page.unroute("**/api/chat");
  assert.equal(committedSelection.type, "toggle_equipment");
  assert.equal(committedSelection.selected, true);
  const retriedOrder = await chat(() => retry.click());
  assert.deepEqual(retriedOrder.state.selectedEquipmentIds, [committedSelection.equipmentId]);
  await checkRouterAndOpenForm(committedSelection.equipmentId);
  await page.getByRole("button", {name:"Назад к чату"}).click();
  console.log("Browser: retry after a lost confirmation keeps the intended item in the order");

  const prompt = "Выбираю Т-100 на 90 дней.";
  const userBubbles = page.locator(".skynet-bot-msg--user");
  const assistantBubbles = page.locator(".skynet-bot-msg--assistant");
  const previousUsers = await userBubbles.count();
  const previousReplies = await assistantBubbles.count();
  let originalRevision;
  let firstTurnId;
  await page.route("**/api/chat", async route => {
    firstTurnId = route.request().postDataJSON().clientTurnId;
    const response = await route.fetch();
    const saved = await response.json();
    assert.ok(response.ok() && saved.chatRevision && firstTurnId);
    assert.equal(saved.state.selectedTariffId, "spb-t100");
    assert.equal(saved.state.selectedPeriodDays, 90);
    originalRevision = saved.chatRevision;
    await route.abort("internetdisconnected");
  }, { times: 1 });
  const composer = page.getByRole("textbox", { name: "Сообщение для помощника SkyNet" });
  await composer.fill(prompt);
  await composer.press("Enter");
  await retry.waitFor();
  const retryRequest = page.waitForRequest(req => req.url().endsWith("/api/chat") && req.method() === "POST");
  const recovered = await chat(() => retry.click());
  assert.equal((await retryRequest).postDataJSON().clientTurnId, firstTurnId);
  assert.equal(recovered.recovery, "applied");
  assert.equal(recovered.chatRevision, originalRevision);
  await assistantBubbles.getByText(/Предыдущее сообщение уже обработано/).waitFor();
  assert.equal(await userBubbles.count(), previousUsers + 1);
  assert.equal(await assistantBubbles.count(), previousReplies + 1);
  console.log("Browser: a committed text turn with a lost response keeps one selection and one reply");

  const restricted = await browser.newPage();
  restricted.on("pageerror", error => errors.push(error.message));
  await restricted.addInitScript(() => {
    Object.defineProperty(window, "localStorage", { get() { throw new DOMException("Storage disabled", "SecurityError"); } });
  });
  await restricted.goto(origin.href);
  await restricted.getByRole("button", { name: "Понятно" }).click();
  await restricted.getByRole("link", { name: "Проверить адрес", exact: true }).click();
  await restricted.getByText("Адрес не указан", { exact: true }).waitFor();
  assert.equal(new URL(restricted.url()).origin, origin.origin);
  assert.equal(await restricted.getByRole("dialog").getAttribute("aria-modal"), null);
  await restricted.close();
  console.log("Browser: privacy settings that disable storage allow a new chat for the current visit");
  assert.deepEqual(errors,[]);
} finally {
  await browser.close();
}
