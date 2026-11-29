import assert from "node:assert/strict";
import test from "node:test";
import { countModelDecision } from "../src/analytics/metrics.ts";
import { readProfile } from "../src/agent/language.ts";
import { runChatTurn } from "../src/agent/orchestrator.ts";
import { createInitialSessionState } from "../src/domain/applications.ts";
import { checkRouterCompatibility } from "../src/domain/routers.ts";
import { createApiTestDb } from "./sqlite-d1.ts";

function conversation() {
  const env = { DB: createApiTestDb(), DEMO_DATE_OVERRIDE: "2026-11-29" };
  let state = createInitialSessionState();
  return async (message: string) => {
    const turn = await runChatTurn({ env, state, userMessage: message, history: [] });
    state = turn.state;
    return turn;
  };
}

test("Visitor still choosing a home gets useful speed advice without receiving a quote", async () => {
  const say = conversation();
  await say("Я ещё выбираю квартиру, можно без адреса?");
  const reply = await say("Постоянно скачиваю большие рабочие файлы");
  assert.match(reply.reply, /скачи|файл/);
  assert.equal(reply.state.needs.largeDownloads, true);
  assert.equal(reply.state.selectedTariffId, null);
  assert.equal(reply.cards.some(card => card.type === "tariff"), false);
  const resolved = await say("Санкт-Петербург, улица Липовых Аллей, дом 10");
  assert.equal(resolved.state.resolvedAddress?.coverageStatus, "demo_confirmed");
  assert.equal(resolved.state.generalConsultation, false);
  assert.ok(resolved.cards.some(card => card.type === "tariff"));
});

test("A reference to a displayed offer still works after a question about installation", async () => {
  const say = conversation();
  const first = await say("Санкт-Петербург, улица Липовых Аллей, дом 10. Живу один, работаю из дома и смотрю кино.");
  const ids = first.state.displayedOffers?.tariffIds;
  assert.equal(ids?.length, 2);
  const info = await say("Когда приедет мастер?");
  assert.match(info.reply, /согласовать/);
  assert.equal(info.state.selectedTariffId, null);
  const choice = await say("Беру второй");
  assert.equal(choice.state.selectedTariffId, ids![1]);
  assert.equal(choice.state.lastApplicationId, null);
});

test("A question about applying does not imply an instruction to start an order", async () => {
  const say = conversation();
  const result = await say("Подскажите, как оформить заявку?");
  assert.match(result.reply, /форме|форму/);
  assert.equal(result.actionRequired, "none");
  assert.equal(result.state.selectedTariffId, null);
});

test("Household size and changed wishes are parsed independently from device age", () => {
  const profile = (text: string) => readProfile(text, createInitialSessionState(), 2026);
  assert.equal(profile("нас двое взрослых и трое детей").usersCount, 5);
  assert.equal(profile("были созвоны, но теперь созвонов нет").simultaneousCalls, false);
  assert.equal(profile("не играем, зато скачиваем фильмы").largeDownloads, true);
  assert.equal(profile("я не смотрю кино").highResVideo, false);
  assert.equal(profile("роутеру примерно пять лет").routerPurchaseYear, 2021);
  assert.equal(profile("моему сыну примерно пять лет").routerPurchaseYear, undefined);
});

test("A slow LAN port alone cannot establish the internet speed over Wi-Fi", async () => {
  const result = await checkRouterCompatibility(createApiTestDb(), {
    tariffSpeedMbps: 400, technology: "Ethernet", reportedLanMbps: 100,
    reportedWanMbps: 1000, purchaseYear: 2018,
  });
  assert.equal(result.cableStatus, "limited");
  assert.equal(result.wifiStatus, "unknown");
  assert.match(result.explanation, /LAN нельзя определить предел Wi-Fi/);
});

test("Aggregate provider evidence records an outcome without visitor or conversation fields", async () => {
  const db = createApiTestDb();
  const decision = { provider: "workers-ai", model: "test", outcome: "accepted" };
  await countModelDecision(db, decision);
  await countModelDecision(db, decision);
  const row = await db.prepare("SELECT * FROM model_usage").first();
  assert.deepEqual(Object.keys(row!).sort(), ["calls", "day", "model", "outcome", "provider"]);
  assert.equal(row!.calls, 2);
});
