import assert from "node:assert/strict";
import test from "node:test";
import { runChatTurn } from "../src/agent/orchestrator.ts";
import { prepareApplication, createInitialSessionState } from "../src/domain/applications.ts";
import { quotedTariffPrice, selectsTariff } from "../src/agent/commercial-intents.ts";
import { billingIntent } from "../src/agent/commercial-intents.ts";
import type { ChatClientAction } from "../src/types.ts";
import { createApiTestDb } from "./sqlite-d1.ts";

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
