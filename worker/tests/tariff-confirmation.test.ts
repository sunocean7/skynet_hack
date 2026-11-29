import assert from "node:assert/strict";
import test from "node:test";
import { runChatTurn } from "../src/agent/orchestrator.ts";
import { prepareApplication, createInitialSessionState } from "../src/domain/applications.ts";
import { asksForUnlistedPeriod, billingIntent, quotedTariffPrice, replacementTariff, selectsTariff, speedSelection } from "../src/agent/commercial-intents.ts";
import type { ChatClientAction } from "../src/types.ts";
import { createApiTestDb } from "./sqlite-d1.ts";

test("Смена скорости выделяет целевое значение и сохраняет единицы других величин", () => {
  for (const [text, mbps] of [
    ["переключите с 250 на 1 000 мбит/с",1000], ["переведите на полгигабита на 180 дней",500],
    ["меняем на 0,5 гбит/с",500], ["выбираю двести пятьдесят на год",250], ["переходим на сотку",100],
  ] as const) assert.deepEqual(speedSelection(text)?.speeds, [mbps], text);
  for (const text of ["меняем на 500/1000", "переключите на 500-1000", "оформите 500 или другой вариант"])
    assert.equal(speedSelection(text)?.ambiguous, true, text);
  for (const text of ["беру 1000 рублей", "меняем на 90 дней", "выбираю 365", "беру 250 устройств", "меняем бюджет на тысячу",
    "оформите на год", "берем тысячу за роутер", "беру 3500 в месяц", "возьму роутер на 1000 мбит/с"]) {
    assert.equal(speedSelection(text), undefined, text);
  }
  for (const text of ["меняем на два месяца", "оформите на 2,5 месяца", "хочу т-500 на четыре или шесть месяцев"])
    assert.equal(asksForUnlistedPeriod(text),true,text);
  assert.deepEqual(billingIntent("беру на триста шестьдесят пять дней").periods,[365]);
});

function conversation() {
  const db = createApiTestDb();
  let state = createInitialSessionState();
  const today = "2026-11-29";
  return {
    async turn(input: string | ChatClientAction) {
      const action = typeof input === "string" ? { userMessage: input } : { clientAction: input };
      const turn = await runChatTurn({ env: { DB: db, DEMO_DATE_OVERRIDE: today }, state, history: [], ...action });
      state = turn.state;
      return turn;
    },
    prepare() { return prepareApplication(db, state, today); },
  };
}

test("A household can change its mind and open the quote by payment", async () => {
  const chat = conversation();
  await chat.turn("Санкт-Петербург, улица Липовых Аллей, дом 10. Работаем из дома. Роутер Cudy WR3000 уже есть.");
  await chat.turn({ type: "select_tariff", tariffId: "spb-t400" });
  await chat.turn({ type: "keep_current_router" });
  const changed = await chat.turn("Всё обсудили, берём тариф Т-100 за 850.");
  assert.equal(changed.state.selectedTariffId, "spb-t100");
  const quote = await chat.turn("Перейдём к оформлению с вариантом за 850, оставляем свой роутер.");
  const card = quote.cards.find(item => item.type === "application_summary");
  assert.equal(card?.snapshot?.tariff.id, "spb-t100");
  assert.equal(card?.snapshot?.tariff.paymentRub, 850);
});

test("The server blocks a previous quote when a requested tariff price conflicts", async () => {
  const chat = conversation();
  await chat.turn("Санкт-Петербург, улица Липовых Аллей, дом 10. Мой роутер Cudy WR3000.");
  await chat.turn({ type: "select_tariff", tariffId: "spb-t400" });
  await chat.turn({ type: "keep_current_router" });
  assert.equal((await chat.prepare()).ready, true);
  const conflict = await chat.turn("Оформите тариф T-400 за 800 рублей");
  assert.match(conflict.reply, /800 ₽/u);
  assert.equal(conflict.state.requiresTariffConfirmation, true);
  assert.equal((await chat.prepare()).ready, false);
  await chat.turn({ type: "select_tariff", tariffId: "spb-t100" });
  await chat.turn({ type: "keep_current_router" });
  const valid = await chat.prepare();
  assert.equal(valid.ready, true);
  assert.equal(valid.snapshot?.tariff.paymentRub, 850);
  assert.equal(quotedTariffPrice("берём т-100 за 90 дней"), null);
  assert.equal(quotedTariffPrice("т-400 и роутер за 3500 рублей"), null);
  assert.equal(selectsTariff("мы не берём т-400"), false);
});

test("Declining an advance payment never selects that period or consumes the household budget as a prepayment", async () => {
  const chat = conversation();
  const start = await chat.turn("Санкт-Петербург, улица Липовых Аллей, дом 10. Наш общий лимит 900 рублей в месяц.");
  assert.equal(start.state.needs.monthlyBudgetRub, 900);
  const reply = await chat.turn("Работаем из дома, годовой платёж нам не подходит.");
  const offer = reply.cards.find(card => card.type === "tariff" && card.recommended);
  assert.ok(offer && offer.type === "tariff");
  assert.equal(offer.periodDays, 30);
  assert.equal(offer.paymentRub, 850);
  assert.deepEqual(billingIntent("не могу платить сразу за 365 дней").rejected, [365]);
  assert.deepEqual(billingIntent("сравните оплату за год и за квартал").rejected, []);
});

test("A replacement has one target, while an unresolved choice keeps checkout closed", async () => {
  assert.equal(replacementTariff("беру t-100 вместо t-400"), "t100");
  assert.equal(replacementTariff("вместо т-400 выбираю т-100"), "t100");
  assert.equal(replacementTariff("переключите меня с t-400 на t-800 ultra"), "t800ultra");
  assert.equal(replacementTariff("не меняйте т-400 на т-800"), null);
  const chat = conversation();
  await chat.turn("Санкт-Петербург, улица Липовых Аллей, дом 10. У нас свой Cudy WR3000.");
  await chat.turn({ type: "select_tariff", tariffId: "spb-t400" });
  const changed = await chat.turn("Вместо T-400 выбираю T-100");
  assert.equal(changed.state.selectedTariffId, "spb-t100");
  const unclear = await chat.turn("Откройте форму на T-100 или T-800");
  assert.equal(unclear.state.requiresTariffConfirmation, true);
  assert.equal((await chat.prepare()).ready, false);
});

test("An internet spending limit applies when the same message names the router", async () => {
  const chat = conversation();
  const start = await chat.turn("Санкт-Петербург, улица Липовых Аллей, дом 10. Работаем дома. Наш роутер Cudy WR3000. Бюджет до 300 рублей в месяц.");
  assert.equal(start.state.needs.monthlyBudgetRub, 300);
  assert.equal(start.cards.some(card => card.type === "tariff" && card.recommended), false);
  const denied = await chat.turn({ type: "select_tariff", tariffId: "spb-t100", periodDays: 30 });
  assert.equal(denied.state.selectedTariffId, null);
  assert.match(denied.reply, /300 ₽/u);
  const updated = await chat.turn("Могу увеличить бюджет до 850 рублей в месяц. Подберите тариф.");
  assert.equal(updated.state.needs.monthlyBudgetRub, 850);
  assert.ok(updated.cards.some(card => card.type === "tariff" && card.recommended && card.paymentRub === 850));
});
