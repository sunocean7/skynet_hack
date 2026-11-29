import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handleApiRequest } from "../worker/src/routes/api.ts";
import { createApiTestDb } from "../worker/tests/sqlite-d1.ts";

// Compare several ways of requesting the same basket with the independently published price files.
// Each visitor starts a separate real API session. No model bindings or keys are supplied.
const data = name => JSON.parse(readFileSync(new URL("../demo-data/" + name + ".json", import.meta.url), "utf8").trimStart());
const tariffs = data("tariffs").tariffs.filter(plan => plan.zone_id === "spb-apartment" && plan.technology === "Ethernet" &&
  plan.type === "standard" && plan.status === "published");
const routers = data("routers").routers.filter(device => device.device_role === "router" && device.offer?.price_rub != null);
const start = "Санкт-Петербург, улица Липовых Аллей, дом 10. Живу один, работаю из дома.";

const paths = [
  { id: "buttons", buy: true, messages: (plan, days, router) => [
    {type: "select_tariff", tariffId: plan.id, periodDays: days},
    {type: "toggle_equipment", equipmentId: router.id, selected: true}] },
  { id: "separate", buy: true, messages: (plan, days, router) => [
    "Выбираю " + plan.name + " на " + days + " дней.", "Добавьте к заявке роутер " + router.model + "."] },
  { id: "together", buy: true, messages: (plan, days, router) => [
    "Беру " + plan.name + " на " + days + " дней и покупаю " + router.model + "."] },
  { id: "model-later", buy: true, messages: (plan, days, router) => [
    "Хочу купить роутер у вас.", "Выбираю " + plan.name + " на " + days + " дней и роутер " + router.model + "."] },
  { id: "keep-after-enquiry", buy: false, messages: (plan, days, router) => [
    "Сколько стоит " + router.model + " у вас?", "Выбираю " + plan.name + " на " + days + " дней.",
    "Новый роутер покупать не буду, оставляю свой."] },
  { id: "withdraw-purchase", buy: false, messages: (plan, days, router) => [
    "Выбираю " + plan.name + " на " + days + " дней.", "Добавьте к заявке " + router.model + ".",
    "Передумал покупать роутер. Оставляю свой."] },
  { id: "unagreed-price", clarify: true, messages: (plan, days, router) => [
    "Выбираю " + plan.name + " на " + days + " дней.", "Куплю " + router.model + " за " + (router.offer.price_rub - 500) + " рублей."] },
  { id: "unresolved-replacement", clarify: true, messages: (plan, days, router) => [
    "Выбираю " + plan.name + " на " + days + " дней.", "Добавьте " + router.model + ".",
    "Передумал. Замените на другой роутер. Модель пока не выбрал."] },
];

async function chatSession() {
  const env = { DB: createApiTestDb(), DEMO_DATE_OVERRIDE: "2026-11-29" };
  const opened = await handleApiRequest(new Request("https://checkout.test/api/session", {method: "POST", body: "{}"}), env);
  assert.equal(opened.status, 201);
  const {sessionId, sessionToken} = await opened.json();
  return async input => {
    const body = typeof input === "string" ? {message: input} : {clientAction: input};
    const res = await handleApiRequest(new Request("https://checkout.test/api/chat", {
      method: "POST", headers: {"Content-Type": "application/json", "X-Session-Token": sessionToken},
      body: JSON.stringify({sessionId, ...body}),
    }), env);
    assert.equal(res.status, 200);
    return res.json();
  };
}

const totals = {};
const mismatches = [];
const clarificationExamples = {};
for (const path of paths) {
  const counts = totals[path.id] = { correct: 0, correctlyStopped: 0, unexpectedStop: 0, wrongReady: 0 };
  for (const tariff of tariffs) for (const days of [30, 90, 180, 365]) for (const router of routers) {
    const say = await chatSession();
    await say(start);
    for (const input of path.messages(tariff, days, router)) await say(input);
    const result = await say({type: "prepare_application"});
    const card = result.cards.find(card => card.type === "application_summary");
    if (!card?.ready) {
      if (path.clarify) counts.correctlyStopped++;
      else counts.unexpectedStop++;
      clarificationExamples[path.id] ??= {tariff: tariff.id, days, router: router.id, reply: result.reply, missing: card?.missingFields};
      continue;
    }
    const quote = card.snapshot, devices = quote.equipment.map(item => item.id);
    const expected = tariff.payments_rub["days_" + days] + (path.buy ? router.offer.price_rub : 0);
    const correct = !path.clarify && quote.address.id === "address-film-10" && quote.tariff.id === tariff.id &&
      quote.tariff.periodDays === days && quote.totalDueNowRub === expected &&
      (path.buy ? devices.length === 1 && devices[0] === router.id : devices.length === 0);
    if (correct) counts.correct++;
    else {
      counts.wrongReady++;
      mismatches.push({path: path.id, tariff: tariff.id, days, router: router.id, expected: path.clarify ? "clarification" : expected, actual: quote.totalDueNowRub, devices});
    }
  }
}
console.log(JSON.stringify({totals, mismatches, clarificationExamples}, null, 2));
if (!tariffs.length || !routers.length || mismatches.length || Object.values(totals).some(result => result.unexpectedStop))
  process.exitCode = 1;
