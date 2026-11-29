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
async function openChat() {
  const ready = page.waitForResponse(r => r.url().endsWith("/api/session"));
  await page.getByRole("button", {name: /Открыть чат/}).click();
  assert.ok((await ready).ok());
}
async function submit(kind) {
  await page.getByLabel("Имя", {exact:true}).fill("Гость");
  await page.getByLabel("Телефон", {exact:true}).fill("+7 (000) 000-12-34");
  await page.getByRole("checkbox").check();
  const saved = page.waitForResponse(r => r.url().endsWith("/api/" + kind));
  await page.getByRole("button", {name: /Подтвердить и отправить заявку|Отправить запрос на проверку/}).click();
  const response = await saved;
  const body = await response.json();
  assert.ok(response.ok(), JSON.stringify(body));
  const id = (body.application || body.coverageRequest).id;
  await page.getByText(id, {exact:true}).waitFor();
  await page.getByRole("button", {name:"Вернуться в диалог"}).click();
  return id;
}

try {
  await page.goto(origin.href);
  await openChat();
  const film = await say("Санкт-Петербург, улица Липовых Аллей, 10. Живу один, смотрю кино. Мой роутер Cudy WR3000.");
  assert.equal(film.state.resolvedAddress.coverageStatus, "demo_confirmed");
  const tariff = page.locator(".skynet-bot-card").filter({has:page.getByText(/^[ТT][-‑]100$/)});
  const period = tariff.getByRole("button",{name:/90 дн/});
  await chat(() => period.last().click());
  const summary = await chat(() => page.getByRole("button", {name:"Оформить",exact:true}).click());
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

  await page.setViewportSize({width:390,height:780});
  await page.getByText("Фото наклейки роутера",{exact:true}).click();
  const label = new URL("../skynet-site/public/router-label/demo-label.png", import.meta.url);
  await page.locator(".skynet-bot-photo input[type=file]").setInputFiles(fileURLToPath(label));
  const seen = [];
  const observe = req => seen.push({method:req.method(),url:req.url()});
  page.on("request",observe);
  await page.getByRole("button",{name:"Прочитать модель",exact:true}).click();
  const confirm = page.getByRole("button",{name:/^Подтвердить (?:TP-Link|Cudy)/i});
  await confirm.waitFor({timeout:90000});
  assert.ok(seen.every(r => {
    const url = new URL(r.url);
    if (url.protocol === "data:" || url.protocol === "blob:") return true;
    return r.method === "GET" && url.origin === origin.origin;
  }), "Unexpected OCR network request: " + JSON.stringify(seen.map(r => {
    const u = new URL(r.url); return [r.method,u.protocol, u.protocol.startsWith("http") ? u.origin + u.pathname : ""];
  })));
  page.off("request",observe);
  console.log("Browser: on-device OCR",await confirm.textContent());
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),false);
  await chat(() => confirm.click());
  await page.getByText("Фото наклейки роутера",{exact:true}).click();
  await page.getByRole("button",{name:"Стёртая модель",exact:true}).click();
  await page.getByRole("button",{name:"Прочитать модель",exact:true}).click();
  await page.getByText(/не удалось.*(?:прочитать|уверенно)|не разобрал|не распознал|не определ/i)
    .filter({visible:true}).first().waitFor({timeout:90000});
  assert.equal(await confirm.isVisible(),false);
  console.log("Browser: an unreadable label did not select a router");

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
  assert.deepEqual(errors,[]);
} finally {
  await browser.close();
}
