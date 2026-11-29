import assert from "node:assert/strict";
import test from "node:test";
import { runChatTurn } from "../src/agent/orchestrator.ts";
import { terminalOrder } from "../src/agent/equipment-order.ts";
import { createInitialSessionState } from "../src/domain/applications.ts";
import { createApiTestDb } from "./sqlite-d1.ts";

function conversation() {
  const env = { DB: createApiTestDb(), DEMO_DATE_OVERRIDE: "2026-11-29" };
  let state = createInitialSessionState();
  return async (userMessage: string) => {
    const turn = await runChatTurn({env, state, userMessage, history: []});
    state = turn.state;
    assert.equal(state.lastApplicationId, null);
    assert.equal(turn.actionRequired, "none");
    return turn;
  };
}

const pon = "Санкт-Петербург, Демо-улица, дом 20 корпус 1";
const ethernet = "Санкт-Петербург, улица Липовых Аллей, дом 10";

test("A reference bundle can be repriced for a quarter without changing the order or following a move", async () => {
  const say = conversation();
  await say(ethernet);
  const order = await say("Возьму Т-100 на 30 дней");
  const estimate = await say("Дайте расчёт Т-400 на месяц с Cudy M3000.");
  assert.match(estimate.reply, /6200 ₽/u);
  const quarter = await say("А если тот же роутер и тариф на 90 дней, сколько сразу?");
  assert.match(quarter.reply, /7350 ₽.*T-400.*90 дней.*2850 ₽.*M3000.*4500 ₽/u);
  assert.equal(quarter.state.selectedTariffId, order.state.selectedTariffId);
  assert.equal(quarter.state.selectedPeriodDays, order.state.selectedPeriodDays);
  assert.deepEqual(quarter.state.selectedEquipmentIds, order.state.selectedEquipmentIds);
  await say("Новый адрес — Санкт-Петербург, Демо-улица, дом 20 корпус 1.");
  const moved = await say("А если тот же роутер и тариф на 90 дней, сколько сразу?");
  assert.doesNotMatch(moved.reply, /7350|M3000/u);
  assert.match(moved.reply, /какой тариф и какое оборудование/iu);
});

test("A terminal purchase requires a positive statement, regardless of word order", () => {
  assert.equal(terminalOrder("стоит ли купить eltex?"), undefined);
  assert.equal(terminalOrder("eltex не хочу купить."), undefined);
  assert.deepEqual(terminalOrder("eltex хочу купить."), {mode: "buy", modelLabel: "eltex"});
});

test("A stated tariff, router purchase and rented optical terminal are priced together in the same turn", async () => {
  const say = conversation();
  await say(pon);
  const turn = await say("Т-1000 на 30 дней, хочу купить WR3000, а Eltex арендовать. Во сколько обойдётся первый месяц и следующий?");
  assert.equal(turn.state.selectedTariffId, "spb-t1000");
  assert.match(turn.reply, /5600 ₽.*2000 ₽.*WR3000.*3500 ₽.*Eltex.*100 ₽.*следующий месяц — 2100 ₽/u);
  assert.match(turn.reply, /цена подключения.*не указана/u);
  assert.match((await say("А сколько спишут через месяц?")).reply, /следующий месяц — 2100 ₽/u);
});

test("A quarter, a different router and monthly terminal rent are separate billing intervals", async () => {
  const say = conversation();
  await say(pon);
  const turn = await say("Т-500 на 90 дней, хочу купить Cudy M3000, а Eltex арендовать. Какой будет первый платёж и второй месяц?");
  assert.equal(turn.state.selectedPeriodDays, 90);
  assert.match(turn.reply, /7450 ₽.*2850 ₽.*M3000.*4500 ₽.*втором месяце — 100 ₽.*90 дней — 2850 ₽/u);
});

test("A reference price for another plan preserves the current order and its period", async () => {
  const say = conversation();
  await say(ethernet);
  await say("Возьму Т100 на 90 дней");
  const quote = await say("Сколько за первый месяц и следующий с Т-400 на 90 дней?");
  assert.equal(quote.state.selectedTariffId, "spb-t100");
  assert.equal(quote.state.selectedPeriodDays, 90);
  assert.match(quote.reply, /T-400.*90 дней.*втором месяце — 0 ₽/u);
  assert.match((await say("Сколько платить при подключении за всё?")).reply, /2400 ₽.*через 90 дней — 2400 ₽/u);
});

test("A budget question prices the specified pack without charging the customer for a comparison", async () => {
  const say = conversation();
  await say(ethernet);
  const pack = await say("Беру Т-400 за 30 дней. Нужен комплект TP-Link Deco M4 из трех штук. Сколько денег отложить?");
  assert.match(pack.reply, /17700 ₽.*1700 ₽.*Deco.*16000 ₽.*следующий месяц — 1700 ₽/u);
  assert.equal(pack.state.chosenRouterPurchaseId, undefined);
  const unmatched = await say("Нужен комплект TP-Link Deco M4 из двух штук. Сколько денег отложить?");
  assert.doesNotMatch(unmatched.reply, /При подключении по выбранным позициям/u);
  assert.deepEqual(unmatched.state.selectedEquipmentIds, []);
});

test("An estimate can include both purchased devices without adding either to an existing order", async () => {
  const say = conversation();
  await say(pon);
  const quote = await say("Т-1000 на 30 дней. Нужны терминал Eltex и роутер Cudy WR3000, оба купить. Сколько денег приготовить?");
  assert.match(quote.reply, /7300 ₽.*WR3000.*3500 ₽.*Eltex.*1800 ₽.*следующий месяц — 2000 ₽/u);
  assert.equal(quote.state.selectedTariffId, null);
  assert.deepEqual(quote.state.selectedEquipmentIds, []);
});

test("Unselected tariff and an unresolved terminal produce concrete questions", async () => {
  const say = conversation();
  await say(pon);
  assert.match((await say("Сколько заплачу в первый месяц и потом?")).reply, /какой тариф и срок/iu);
  await say("Беру Т-1000");
  const quote = await say("Куплю Cudy WR3000. Сколько платить на старте?");
  assert.match(quote.reply, /5500 ₽.*уточните.*терминал/u);
  assert.doesNotMatch(quote.reply, /Eltex.*100 ₽/u);
  const filled = await say("Eltex хочу купить. Сколько заплачу за следующий месяц?");
  assert.equal(filled.state.ontMode, "buy");
  assert.match(filled.reply, /Eltex.*разово.*следующий месяц — 2000 ₽/u);
});

test("A conditional promo estimate separates account funding from monthly charges and unpublished renewal terms", async () => {
  const say = conversation();
  await say(pon);
  const turn = await say("Хочу СкайНэт 1000. Покупаю WR3000 и арендую Eltex. Сколько платить при подключении?");
  assert.equal(turn.state.selectedTariffId, null);
  assert.match(turn.reply, /если условия акции подтвердятся/iu);
  assert.match(turn.reply, /5400 ₽.*активации.*1800 ₽.*3500 ₽.*100 ₽/u);
  assert.match(turn.reply, /начисления за месяц — 640 ₽/u);
  assert.match(turn.reply, /сумму за второй месяц подтвердить нельзя.*после акции не опубликована/u);
});
