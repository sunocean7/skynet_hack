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
