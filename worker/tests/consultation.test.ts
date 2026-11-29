import assert from "node:assert/strict";
import test from "node:test";
import { countModelDecision } from "../src/analytics/metrics.ts";
import { readProfile } from "../src/agent/language.ts";
import { withCatalogRequirements } from "../src/agent/catalog-dialog.ts";
import { asksForUnlistedPeriod, billingIntent, requestedHardware } from "../src/agent/commercial-intents.ts";
import { runChatTurn } from "../src/agent/orchestrator.ts";
import { faqAnswer } from "../src/agent/replies.ts";
import { consultationQuestions } from "../src/agent/utterance.ts";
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

test("Budget offers and later explanations use the visitor's actual workload", async () => {
  const home = "Санкт-Петербург, Демо-улица, дом 10. ";
  for (const [activity, reason] of [
    ["Один смотрю сериалы по вечерам, нужен недорогой интернет.", /сериал.*одном экране/u],
    ["В основном звоню родителям через интернет.", /одного интернет-звонка/u],
    ["Раз в месяц скачиваю большую игру на 45 ГБ.", /изредка.*время/u],
    ["Каждый вечер отправляю рабочие архивы в облако.", /облако.*уточнить скорость отдачи/u],
  ] as const) {
    const say = conversation();
    const offer = await say(home + activity);
    assert.ok(offer.cards.some(card => card.type === "tariff" && card.recommended && card.tariffId === "spb-t100"), activity);
    assert.match(offer.reply, reason);
    const followup = await say("Почему вы предложили именно этот тариф?");
    assert.match(followup.reply, reason);
    assert.doesNotMatch(followup.reply, /почт|переписк/u);
  }
});

test("An upload is not a download and a rare large download can later become regular", async () => {
  const say = conversation();
  await say("Санкт-Петербург, Демо-улица, дом 10. Выгружаю архивы по 40 ГБ на сервер.");
  const timing = await say("Сколько времени займёт 20 ГБ?");
  assert.match(timing.reply, /отдачи/u);
  assert.doesNotMatch(timing.reply, /около \d+ мин/u);
  const corrected = await say("В облако больше ничего не отправляю. Изредка скачиваю большие игры.");
  assert.equal(corrected.state.needs.fileUploads, false);
  assert.equal(corrected.state.needs.occasionalLargeDownloads, true);
  assert.equal(corrected.state.needs.largeDownloads, false);
  const regular = await say("Теперь скачиваю большие игры каждый день.");
  assert.equal(regular.state.needs.occasionalLargeDownloads, false);
  assert.equal(regular.state.needs.largeDownloads, true);
});

test("A price comparison answers the download question with the two published speeds", async () => {
  const say = conversation();
  const compared = await say("Демо-улица 10, выбираем между Т-100 и Т-400 на месяц. Какая разница в рублях и что почувствуем при скачивании?");
  assert.match(compared.reply, /дороже на 850 ₽/u);
  assert.match(compared.reply, /скачивание.*75%.*сервер/u);
});

test("Time to receive or send work files uses the right direction and declared unit", async () => {
  const inbound = conversation();
  await inbound("Санкт-Петербург, улица Липовых Аллей, дом 10");
  const received = await inbound("Я видеомонтажёр. Как долго скачивать архив 12,5 ГБ на 100 Мбит/с?");
  assert.match(received.reply, /17 мин/u);
  assert.doesNotMatch(received.reply, /экран|смотреть кино/u);
  const small = await inbound("А сколько займёт скачать 25 МБ на 100 Мбит/с?");
  assert.match(small.reply, /2 с(?:\W|$)/u);

  const outbound = conversation();
  const sent = await outbound("Сколько времени потребуется загрузить папку на сервер? Объём 2 ТБ, тариф 400 Мбит/с.");
  assert.match(sent.reply, /уточнить скорость отдачи/u);
  assert.doesNotMatch(sent.reply, /расчётное время/u);
  const guaranteed = await outbound("Какая минимальная исходящая скорость гарантируется?");
  assert.match(guaranteed.reply, /гарантированная скорость отдачи не опубликована/u);
  assert.doesNotMatch(guaranteed.reply, /кино|\d+ Мбит/u);
});

test("A visitor can accept a coverage check in a later message without selecting a tariff", async () => {
  const say = conversation();
  const house = await say("Санкт-Петербург, Демо-улица 20, корпус 2");
  assert.equal(house.actionRequired, "open_coverage_form");
  const ask = await say("Раз нет уверенности, прошу проверку возможности подключения по этому дому.");
  assert.equal(ask.actionRequired, "open_coverage_form");
  assert.equal(ask.state.selectedTariffId, null);
  const confirm = await say("Да, согласна.");
  assert.equal(confirm.actionRequired, "open_coverage_form");
  assert.equal(confirm.state.lastCoverageRequestId, null);
  const different = await say("Как проверить мой роутер?");
  assert.notEqual(different.actionRequired, "open_coverage_form");
});

test("The fallback consults the current home and selected tariff before asking for their details", async () => {
  const env = { DB: createApiTestDb(), DEMO_DATE_OVERRIDE: "2026-11-29" };
  const facts = await runChatTurn({ env, state: createInitialSessionState(), history: [],
    userMessage: "Санкт-Петербург, улица Липовых Аллей, дом 10. Живу один и смотрю кино." });
  const chosen = await runChatTurn({ env, state: facts.state, history: [], clientAction: { type: "select_tariff", tariffId: "spb-t100", periodDays: 90 } });
  const amount = await faqAnswer(env, "price", "подскажите цену", chosen.state);
  assert.match(amount.reply, /T-100.*2400 ₽ за 90/iu);
  assert.doesNotMatch(amount.reply, /уточните тариф|напишите адрес/u);
  const coverage = await faqAnswer(env, "coverage", "напомните про мой дом", chosen.state);
  assert.match(coverage.reply, /Липовых Аллей.*10/u);
});

test("A requested speed comparison keeps the same two plans across time and price questions", async () => {
  const say = conversation();
  const a = await say("Санкт-Петербург, Демо-улица, дом 20, корпус 1. Сравните 500 и 1000 Мбит/с.");
  assert.equal(a.state.speedComparison?.tariffIds.length, 2);
  const b = await say("Скачиваем рабочий архив на 30 ГБ. Сколько времени это занимает в минутах?");
  assert.match(b.reply, /T-500 — около 8 мин/u);
  assert.match(b.reply, /T-1000 — около 4 мин/u);
  const c = await say("Сколько нужно доплатить за следующий тариф за 30 дней?");
  assert.match(c.reply, /Доплата.*300 ₽/u);
  assert.equal(c.state.selectedTariffId, null);
});

test("A single question mark can contain two unrelated read-only requests", async () => {
  const message = "можно ли оставить свой роутер и когда приедет мастер?";
  assert.equal(consultationQuestions(message).length, 2);
  assert.deepEqual(consultationQuestions("оформите т-100, а когда приедет мастер?"), []);
  const say = conversation();
  const reply = await say(message);
  assert.match(reply.reply, /роутер/u);
  assert.match(reply.reply, /врем[яени]|дат[ау]/u);
  assert.equal(reply.state.selectedTariffId, null);
});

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

test("A comparison, another household and a conditional are read-only, including their subordinate clauses", () => {
  const initial = createInitialSessionState();
  for (const text of [
    "сравните тарифы для кино и больших загрузок",
    "если нас будет шесть, все будут играть, хватит скорости?",
    "у коллеги трое взрослых, часто скачивают большие архивы, нужен внешний ip",
    "для игр и скачивания фильмов тариф подходит?",
    "а мой роутер потянет игры и большие загрузки?",
    "у друга бюджет до 750 рублей в месяц и обязательно нужен тв",
  ]) {
    assert.deepEqual(readProfile(text, initial), {}, text);
    assert.equal(withCatalogRequirements(initial, text), initial, text);
  }
  const mixed = "у соседа трое взрослых, а у нас двое. бюджет до 900 рублей. а если нужен тв?";
  assert.equal(readProfile(mixed, initial).usersCount, 2);
  assert.equal(withCatalogRequirements(initial, mixed).needs.monthlyBudgetRub, 900);
  assert.deepEqual(withCatalogRequirements(initial, mixed).needs.requiredFeatures ?? [], []);
});

test("A product enquiry keeps a chosen plan; a mixed turn saves the customer's own workload and answers the scenario", async () => {
  const say = conversation();
  await say("Липовых Аллей, дом 10. Живу один, только читаю новости.");
  const chosen = await say("Беру Т-100");
  assert.equal(chosen.state.selectedTariffId, "spb-t100");
  for (const text of [
    "А если у меня начнутся большие загрузки и восемь созвонов?",
    "У друга четверо взрослых, постоянно скачивают большие игры и кино.",
  ]) {
    const reply = await say(text);
    assert.deepEqual(reply.state.needs, chosen.state.needs);
    assert.equal(reply.state.selectedTariffId, chosen.state.selectedTariffId);
    assert.match(reply.reply, /скач|файл/u);
  }
  const mixed = await say("Теперь нас двое, а если скачивать большие файлы каждый день?");
  assert.equal(mixed.state.needs.usersCount, 2);
  assert.equal(mixed.state.needs.largeDownloads, false);
  assert.match(mixed.reply, /файл|скачив/u);
  const catalog = await say("Я играю онлайн. Сколько стоит Cudy M3000?");
  assert.equal(catalog.state.needs.gaming, true);
  assert.match(catalog.reply, /M3000.*4500/u);
  assert.equal(catalog.state.clientRouter, null);
});

test("A negated workload clears an obsolete call count without treating a downloaded game as a second activity", () => {
  const state = createInitialSessionState();
  state.needs.simultaneousCallsCount = 8;
  const updated = readProfile("созвонов больше нет, большие игры не скачиваю", state);
  assert.equal(updated.largeDownloads, false);
  assert.equal(updated.simultaneousCalls, false);
  assert.equal(updated.simultaneousCallsCount, 0);
  assert.equal(readProfile("не скачиваю большие игры", state).gaming, undefined);
  assert.equal(readProfile("скачивание больших файлов мне не нужно", state).largeDownloads, false);
  assert.equal(readProfile("у нас восемь одновременных созвонов", state).simultaneousCallsCount, 8);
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

test("Payment terms have the same meaning in numbers, months and ordinary Russian", () => {
  for (const [words, days] of [["раз в квартал", 90], ["на три месяца", 90], ["за 6 месяцев", 180], ["за двенадцать месяцев", 365]] as const)
    assert.deepEqual(billingIntent("Сколько будет стоить тариф " + words + "?").periods, [days]);
  assert.equal(asksForUnlistedPeriod("Сколько платить за два месяца?"), true);
  assert.equal(asksForUnlistedPeriod("Сколько платить за 6 месяцев?"), false);
});

test("Declined hardware or rent without a choice never becomes an outright purchase", () => {
  for (const message of [
    "беру т-400, но не добавляйте новый wr3000",
    "беру т-400, у меня новый wr3000",
    "беру т-400, сколько стоит новый wr3000",
    "беру т-400 и ont",
  ]) assert.deepEqual(requestedHardware(message), {});
  assert.equal(requestedHardware("беру т-400 и новый wr3000, беру терминал в аренду").terminal, "rent");
  assert.equal(requestedHardware("беру т-400 и новый wr3000, покупаю ont").router, "wr3000");
});

test("A request to disregard a location revokes eligibility even when checkout was already prepared", async () => {
  for (const withdrawal of ["Прежний адрес прошу больше не использовать", "Тот дом нужно исключить", "Прошу забыть ранее указанный адрес"]) {
    const say = conversation();
    await say("Санкт-Петербург, улица Липовых Аллей, дом 10. Живу один, смотрю кино, мой роутер Cudy WR3000");
    await say("Беру Т-100");
    await say("Оставлю свой");
    const stale = await say(withdrawal);
    assert.notEqual(stale.state.resolvedAddress?.coverageStatus, "demo_confirmed");
    assert.equal(stale.state.selectedTariffId, null);
    assert.notEqual((await say("Оформите заявку")).actionRequired, "open_application_form");
  }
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

test("An exact named order is distinct from a comparison, a variant and a request for a quote", async () => {
  const say = conversation();
  await say("Санкт-Петербург, улица Липовых Аллей, дом 10");
  assert.equal((await say("Возьму Т100")).state.selectedTariffId, "spb-t100");
  for (const request of ["Сравните Т-100 и Т-400", "Т-400 или Т-250?", "Если я возьму Т-400?", "Хочу узнать про T-400", "Оформите Т-100 Ультра", "Т-400 не беру"]) {
    const answer = await say(request);
    assert.equal(answer.state.selectedTariffId, "spb-t100", request);
    assert.equal(answer.state.lastApplicationId, null);
  }
  assert.equal((await say("Остановлюсь на Т-400")).state.selectedTariffId, "spb-t400");
});

test("Total uses the checkout quote and distinguishes charges whose amount has not been published", async () => {
  const say = conversation();
  await say("Санкт-Петербург, улица Липовых Аллей, дом 10");
  const chosen = await say("Возьму Т100 на 90 дней");
  assert.equal(chosen.state.selectedTariffId, "spb-t100");
  const quote = await say("Сколько платить при подключении за все?");
  assert.match(quote.reply, /2400 ₽/u);
  assert.match(quote.reply, /цена подключения.*не указана/u);
  assert.equal(quote.state.lastApplicationId, null);
});

test("Two product questions get separate grounded answers and leave the customer's selections untouched", async () => {
  const say = conversation();
  await say("Санкт-Петербург, улица Липовых Аллей, дом 10");
  const choice = await say("Возьму Т100");
  const answer = await say("Сколько стоит Медиа за 30 дней? Когда приедет мастер?");
  assert.match(answer.reply, /250 ₽/u);
  assert.match(answer.reply, /согласовать/u);
  assert.equal(answer.state.selectedTariffId, choice.state.selectedTariffId);
  assert.equal(answer.state.selectedPeriodDays, choice.state.selectedPeriodDays);
  assert.equal(answer.state.lastApplicationId, null);
});

test("A sequence of enquiries cannot consume multiple external model calls", async () => {
  const env = { DB: createApiTestDb(), DEMO_DATE_OVERRIDE: "2026-11-29" };
  let calls = 0;
  const turn = await runChatTurn({
    env, state: createInitialSessionState(), history: [],
    userMessage: "Как связаны стоимость и Wi-Fi? Какая связь между роутером и ценой?",
    llmCaller: async () => { calls++; return { provider: "test", model: "test", content: "equipment", toolCalls: [] }; },
  });
  assert.equal(calls, 1);
  assert.equal(turn.state.selectedTariffId, null);
  assert.equal(turn.state.selectedEquipmentIds.length, 0);
});

test("Suitability describes the cheaper confirmed option and the price of upgrading without choosing it", async () => {
  const say = conversation();
  await say("Санкт-Петербург, улица Липовых Аллей, дом 10");
  const answer = await say("Я один, в основном читаю новости и проверяю почту. Есть ли смысл переплачивать за Т-800?");
  assert.match(answer.reply, /T-100.*850 ₽/u);
  assert.match(answer.reply, /T-800.*1150 ₽/u);
  assert.match(answer.reply, /почт|новост/u);
  assert.equal(answer.state.selectedTariffId, null);
  assert.ok(answer.cards.filter(c => c.type === "tariff").length <= 2);
});

test("A download estimate states its units; the downstream specification cannot predict an upload", async () => {
  const say = conversation();
  const down = await say("За сколько времени скачаю архив 15 ГБ при 100 Мбит/с?");
  assert.match(down.reply, /15 ГБ.*100 Мбит\/с.*20 мин/u);
  assert.match(down.reply, /дольше/u);
  const up = await say("Сколько времени займёт выгрузка архива 15 ГБ на сервер при тарифе 100 Мбит/с?");
  assert.match(up.reply, /скорость отдачи/u);
  assert.doesNotMatch(up.reply, /20 мин/u);
  assert.equal(up.state.selectedTariffId, null);
});
