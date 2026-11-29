import assert from "node:assert/strict";
import test from "node:test";
import { runChatTurn } from "../src/agent/orchestrator.ts";
import { createInitialSessionState, prepareApplication, submitApplication } from "../src/domain/applications.ts";
import { withCatalogRequirements } from "../src/agent/catalog-dialog.ts";
import { normalizePhrase, readTariffBudget } from "../src/agent/language.ts";
import { createApiTestDb } from "./sqlite-d1.ts";
import type { TariffRecord } from "../src/types.ts";

function dialog(date = "2026-11-29") {
  const env = { DB: createApiTestDb(), DEMO_DATE_OVERRIDE: date };
  let state = createInitialSessionState();
  return async (userMessage: string) => {
    const result = await runChatTurn({ env, state, userMessage, history: [] });
    state = result.state;
    return result;
  };
}

test("Общий прайс для названной территории доступен до проверки конкретного дома", async () => {
  const say = dialog();
  const flat = await say("Квартира в Выборге. Сколько стоит самый недорогой домашний интернет по прайсу?");
  assert.match(flat.reply, /600 ₽ за 30 дней/);
  assert.equal(flat.state.selectedTariffId, null);
  const cottage = await say("На дачу в Ленобласти, вне Выборгского района. Интересуют 250 Мбит: какая цена за месяц и за год?");
  assert.match(cottage.reply, /2800 ₽ за 30 дней/);
  assert.match(cottage.reply, /16800 ₽ за 365 дней/);
  assert.match(cottage.reply, /подключение дома|Подключение дома/);
  assert.equal(cottage.state.selectedTariffId, null);
  const capped = await dialog()("Самый недорогой домашний интернет для квартиры в Выборге, бюджет до 300 рублей. Какая цена по прайсу?");
  assert.match(capped.reply, /в пределах 300 ₽ в месяц нет/u);
  assert.match(capped.reply, /600 ₽ за 30 дней/u);
});

test("Проверка дома и вопрос о визите техников не создают запись на монтаж", async () => {
  const say = dialog();
  const result = await say("Санкт-Петербург, улица Липовых Аллей, дом 10. Гарантируете монтаж завтра?");
  assert.equal(result.state.resolvedAddress?.coverageStatus, "demo_confirmed");
  assert.match(result.reply, /время подключения.*согласовать|Расписание мастеров мне недоступно/u);
  assert.equal(result.state.lastApplicationId, null);
});

test("Вопрос про ТВ и уточнение «для них» открывают тарифы ТВ до ввода адреса", async () => {
  const say = dialog();
  const first = await say("Есть ли ТВ и Иви?");
  assert.match(first.reply, /Медиа.*250 ₽ за 30 дней/u);
  assert.match(first.reply, /70 каналов.*26 HD.*Иви/u);
  const second = await say("А какие тарифы для них есть?");
  assert.match(second.reply, /Медиа.*250 ₽ за 30 дней/u);
  assert.match(second.reply, /С домашним интернетом ТВ и Иви также есть в тарифах.*Хочу СкайНэт/u);
  assert.match(second.reply, /только ТВ с Иви или один тариф вместе с домашним интернетом/u);
  assert.doesNotMatch(second.reply, /ХочуТВ HD/u);
  assert.notEqual(first.reply, second.reply);
  const others = await say("А какие ещё?");
  assert.match(others.reply, /подтверждено только для этого варианта/u);
  assert.doesNotMatch(others.reply, /ХочуТВ HD|Вы ищете/u);
  const prices = await say("А первый за 90 дней сколько стоит?");
  assert.match(prices.reply, /Медиа.*690 ₽ за 90 дней/u);
  assert.doesNotMatch(prices.reply, /ХочуТВ HD/u);
  assert.deepEqual(prices.sources.map(s => s.id), ["TARIFS_RAG.md::service_id:tv-media"]);
  assert.equal(prices.state.selectedTariffId, null);
});

test("После окончания акции вопрос про тарифы с Иви показывает только действующие варианты", async () => {
  const say = dialog("2027-03-01");
  await say("Есть ли у вас ТВ и Иви?");
  const reply = await say("А какие тарифы для них есть?");
  assert.match(reply.reply, /Медиа.*250 ₽/u);
  assert.match(reply.reply, /Среди подходящих интернет-тарифов включение Иви сейчас не подтверждено/u);
  assert.doesNotMatch(reply.reply, /Хочу СкайНэт/u);
});

test("Интернет и подписка на Иви фильтруются по каталогу, подтверждение покрытия отдельно", async () => {
  const say = dialog();
  const before = await say("Какие есть тарифы с Иви и домашним интернетом в СПб?");
  assert.match(before.reply, /Хочу СкайНэт 100.*325 ₽\/мес.*1300 ₽/u);
  assert.match(before.reply, /проверки по вашему дому/u);
  assert.ok(before.sources.length > 0 && before.sources.every(s => s.path === "TARIFS_RAG.md"));
  assert.ok(before.state.catalogDiscussion?.shownIds.every(id => id.startsWith("spb-promo-")));
  assert.equal(before.state.resolvedAddress, null);
  assert.equal(before.cards.length, 0);
  const next = await say("Какой из них дешевле?");
  assert.deepEqual(next.state.catalogDiscussion?.shownIds, ["spb-promo-100"]);
  assert.equal(next.state.selectedTariffId, null);
});

test("Переход из списка ТВ к общему тарифу сохраняет обе услуги, без покупки или смены адреса", async () => {
  const say = dialog();
  await say("Есть ли ТВ и Иви?");
  await say("А какие тарифы для них есть?");
  const bundle = await say("Вместе с интернетом");
  assert.match(bundle.reply, /ТВ и Иви/u);
  assert.match(bundle.reply, /Хочу СкайНэт 100.*1300 ₽/u);
  assert.deepEqual(bundle.state.catalogDiscussion?.features, ["tv", "ivi"]);
  assert.deepEqual(bundle.state.catalogDiscussion?.shownIds.filter(id => id.includes("-t100")), []);
});

test("По аренде, гарантии и характеристикам источник относится к точному устройству", async () => {
  const say = dialog();
  const rental = await say("Сколько стоит аренда терминала Eltex NTU-1L?");
  assert.match(rental.reply, /Eltex NTU-1L.*100 ₽\/мес.*1800 ₽/u);
  assert.ok(rental.sources.length === 1 && rental.sources[0].id.includes("eltex-ntu-1l"));
  const warranty = await say("Сколько лет гарантии у Cudy M3000?");
  assert.match(warranty.reply, /M3000.*нет подтверждённых сведений.*гарантии/u);
  assert.deepEqual(warranty.sources, []);
  const spec = await say("Какие у него антенны?");
  assert.match(spec.reply, /M3000.*5 внутренних/u);
  assert.ok(spec.sources.length === 1 && spec.sources[0].id.includes("cudy-m3000"));
  const other = await say("У Cudy WR3000 какие антенны?");
  assert.match(other.reply, /WR3000.*4 внешние несъёмные/u);
  const anchor = other.sources[0];
  assert.equal(anchor.path, "PRODUCT_RAG.md");
  assert.equal(anchor.line_start, 29);
  const unknown = await say("Можно ли взять Cudy WR3000 в рассрочку?");
  assert.match(unknown.reply, /нет подтверждённых сведений/u);
  assert.doesNotMatch(unknown.reply, /100 ₽|1800 ₽/u);
});

test("Дополнительные услуги различают состав, оборудование, отдельную Иви и платежи за подключение", async () => {
  const say = dialog();
  const kids = await say("Сколько каналов в детском ТВ-пакете?");
  assert.match(kids.reply, /Детский.*100 ₽.*городе — 7.*Ленобласти — 6/u);
  const ivi = await say("Сколько стоит Иви отдельно?");
  assert.match(ivi.reply, /отдельной подписки на Иви.*не указана/u);
  const call = await say("Какие тарифы на домашнюю телефонию?");
  assert.match(call.reply, /Повременный.*250 ₽\/мес.*0,54 ₽\/мин.*2,56 ₽\/мин/u);
  assert.match(call.reply, /3000 ₽ за номер и монтаж.*не менее 500 ₽/u);
  assert.ok(call.sources.every(s => s.headings.includes("Домашняя телефония")));
  const annual = await say("Сколько стоит Safe Kids на год?");
  assert.match(annual.reply, /Safe Kids.*1399 ₽ за 365 дней/u);
  assert.equal(annual.sources.length, 1);
  const mobile = await say("А Kaspersky Standard Mobile на одно устройство на год?");
  assert.match(mobile.reply, /Standard Mobile.*за 365 дней не опубликован/u);
  assert.doesNotMatch(mobile.reply, /1399/u);
});

test("Запрос справки об интернет-пакете не прибавляет Иви к T-100 и не оформляет тариф", async () => {
  const say = dialog();
  const answer = await say("А в Т-100 входит Иви?");
  assert.match(answer.reply, /Иви.*T-100.*не подтверждено/u);
  assert.equal(answer.state.selectedTariffId, null);
});

test("Акции с истекшим сроком не предлагаются по справочному запросу", async () => {
  const say = dialog("2026-12-01");
  const expired = await say("Хочу узнать какие тарифы с интернетом и Иви есть в Санкт-Петербурге");
  assert.doesNotMatch(expired.reply, /325 ₽|Хочу СкайНэт/u);
  assert.deepEqual(expired.state.catalogDiscussion?.shownIds, []);
});

test("Вопрос о пакетах для подтверждённого дома сохраняет тариф и исключает недоступную акцию", async () => {
  const say = dialog();
  await say("Санкт-Петербург, улица Липовых Аллей, дом 10. Работаю из дома.");
  const selection = await say("Беру Т-100");
  assert.equal(selection.state.selectedTariffId, "spb-t100");
  const lookup = await say("Есть ли тариф с Иви и интернетом по моему адресу?");
  assert.equal(lookup.state.selectedTariffId, "spb-t100");
  assert.equal(lookup.state.resolvedAddress?.coverageStatus, "demo_confirmed");
  assert.deepEqual(lookup.state.catalogDiscussion?.shownIds, []);
});

test("Роутеры, которые продаёт SkyNet, отделены от клиентского оборудования и терминалов", async () => {
  const say = dialog();
  const list = await say("Какие роутеры у вас есть в продаже?");
  assert.match(list.reply, /Cudy WR3000.*3500 ₽/u);
  assert.match(list.reply, /Cudy M3000.*4500 ₽/u);
  assert.match(list.reply, /TP-Link Deco M4.*16000 ₽/u);
  assert.doesNotMatch(list.reply, /Eltex|Archer/u);
  const cheap = await say("А какой из них дешевле?");
  assert.deepEqual(cheap.state.catalogDiscussion?.shownIds, ["cudy-wr3000"]);
  assert.equal(cheap.state.clientRouter, null);
});

test("Публичная цена относится к точной модели и сроку, цену неизвестного варианта не подменяют", async () => {
  const say = dialog();
  const router = await say("Сколько стоит Cudy M3000?");
  assert.match(router.reply, /M3000.*4500 ₽/u);
  assert.doesNotMatch(router.reply, /3500 ₽|WR3000/u);
  assert.equal(router.state.clientRouter, null);
  const unknown = await say("Сколько стоит Cudy WR3000 Ultra?");
  assert.doesNotMatch(unknown.reply, /3500 ₽/u);
  const smaller = await say("Сколько стоит Deco M4 2-Pack?");
  assert.doesNotMatch(smaller.reply, /16000 ₽/u);
  const larger = await say("Сколько стоит Deco M4 3-Pack?");
  assert.match(larger.reply, /16000 ₽/u);
  const tariff = await say("Сколько стоит Т-400 за 90 дней?");
  assert.match(tariff.reply, /T-400.*2850 ₽ за 90 дней/u);
  assert.equal(tariff.state.selectedTariffId, null);
});

test("Пожелание по Иви сохраняется до явного отказа, а вопрос или гипотеза его не устанавливают", () => {
  const initial = createInitialSessionState();
  const update = (text: string, state = initial) => withCatalogRequirements(state, normalizePhrase(text));
  assert.equal(update("Нужен ли мне интернет с Иви?"), initial);
  assert.equal(update("А если понадобится внешний IP, что делать?"), initial);
  const required = update("Нужен тариф с Иви и ТВ");
  assert.deepEqual(required.needs.requiredFeatures, ["tv", "ivi"]);
  assert.deepEqual(update("Обойдусь без Иви", required).needs.requiredFeatures, ["tv"]);
  assert.deepEqual(update("Тариф без Иви не подходит", initial).needs.requiredFeatures, ["ivi"]);
});

test("Форма повторно проверяет обязательную услугу по выбранному тарифу", async () => {
  const env = { DB: createApiTestDb(), DEMO_DATE_OVERRIDE: "2026-11-29" };
  let state = createInitialSessionState();
  for (const text of ["Липовых Аллей, 10. Работаю из дома.", "Беру T-100", "Пропущу проверку роутера"]) {
    state = (await runChatTurn({ env, state, userMessage: text, history: [] })).state;
  }
  assert.equal(state.selectedTariffId, "spb-t100");
  const valid = await prepareApplication(env.DB, state, "2026-11-29");
  assert.ok(valid.quoteVersion);
  state = (await runChatTurn({ env, state, userMessage: "Теперь обязательно нужен тариф с Иви", history: [] })).state;
  const form = await prepareApplication(env.DB, state, "2026-11-29");
  assert.equal(form.ready, false);
  assert.ok(form.missingFields.includes("valid_tariff"));
  assert.match(form.warnings.join(" "), /Иви/u);
  await assert.rejects(submitApplication(env.DB, { state, idempotencyKey: "old-offer", expectedQuoteVersion: valid.quoteVersion,
    sessionId: "catalog-test", customerName: "Тест", customerPhone: "+70000000000" }, "2026-11-29"), /не готова|не подтверждены/u);
  const rows = await env.DB.prepare("SELECT count(*) AS n FROM applications").first<{ n: number }>();
  assert.equal(rows?.n, 0);
  const release = await runChatTurn({ env, state, userMessage: "Иви больше не обязательна", history: [] });
  assert.match(release.reply, /не является обязательным/u);
  assert.deepEqual(release.state.needs.requiredFeatures, []);
  assert.equal((await prepareApplication(env.DB, release.state, "2026-11-29")).ready, true);
});

test("Цены всех опубликованных интернет-тарифов и все четыре периода сверяются с исходными строками каталога", async () => {
  const db = createApiTestDb();
  const { results } = await db.prepare("SELECT raw_json FROM tariffs").all<{raw_json: string}>();
  const territories: Record<string, string> = { "spb-apartment": "в квартире Санкт-Петербурга", "vyborg-apartment": "в квартире в Выборге",
    "lo-private": "в частном доме Ленобласти", "vyborg-private": "в частном доме Выборгского района Ленобласти" };
  for (const { raw_json } of results) {
    const tariff = JSON.parse(raw_json) as TariffRecord;
    for (const days of [30, 90, 180, 365] as const) {
      const userMessage = tariff.promotion ? "Входит ли Иви в «" + tariff.name + "» " + territories[tariff.zone_id] + "?" :
        "Сколько стоит «" + tariff.name + "» за " + days + " дней " + territories[tariff.zone_id] + "?";
      const answer = await runChatTurn({ env: { DB: db, DEMO_DATE_OVERRIDE: "2026-11-29" }, state: createInitialSessionState(), userMessage, history: [] });
      const byPeriod = tariff.payments_rub[("days_" + days) as keyof TariffRecord["payments_rub"]];
      if (tariff.status === "announced") {
        assert.doesNotMatch(answer.reply, /\d+[\s₽]*₽/u, userMessage + " " + answer.reply);
      } else if (tariff.promotion) {
        assert.ok(answer.reply.includes(tariff.promotion.monthly_price_rub + " ₽/мес.") && answer.reply.includes(tariff.promotion.activation_topup_rub + " ₽"), userMessage + " " + answer.reply);
        break;
      } else if (byPeriod != null) {
        assert.ok(answer.reply.includes(byPeriod + " ₽ за " + days + " дней"), userMessage + " " + answer.reply);
      } else {
        assert.ok(answer.reply.includes("не опубликован"), userMessage + " " + answer.reply);
      }
      assert.equal(answer.state.selectedTariffId, null);
    }
  }
});

test("Разовые расходы на роутер и монтаж не меняют месячный бюджет; бюджет учитывается в поиске и выборе", async () => {
  const say = dialog();
  const options = await say("Какие тарифы до 900 рублей в месяц в Петербурге?");
  assert.ok(options.state.catalogDiscussion?.shownIds.includes("spb-t100"));
  assert.doesNotMatch(options.reply, /T-400|T-800/u);
  assert.equal(readTariffBudget("на роутер могу потратить до 6000 рублей"), undefined);
  assert.equal(readTariffBudget("за подключение готов платить до 5000 рублей"), undefined);
  assert.equal(readTariffBudget("бюджет до 1 200 рублей в месяц"), 1200);
  await say("Липовых Аллей, 10. Работаю из дома. Бюджет до 900 рублей.");
  const higher = await say("Беру Т-400");
  assert.equal(higher.state.selectedTariffId, null);
  assert.match(higher.reply, /бюджет/u);
  const allowed = await say("Бюджет до 1800 рублей. Беру Т-400");
  assert.equal(allowed.state.selectedTariffId, "spb-t400");
});

test("Выборгский район и подключение частного дома показывают точные территорию и разовые расходы", async () => {
  const say = dialog();
  const ambiguous = await say("Какие тарифы в Выборгском районе?");
  assert.match(ambiguous.reply, /Петербурга или Ленинградской области/u);
  const vy = await say("Сколько стоит Кантри Pro за 90 дней в частном доме в Выборге?");
  assert.match(vy.reply, /500 Мбит\/с, 6300 ₽ за 90 дней/u);
  assert.match(vy.reply, /5000 ₽ сверх тарифа/u);
  assert.doesNotMatch(vy.reply, /600 Мбит|1000 ₽ сверх/u);
  const privateHome = await say("Какие есть тарифы в частном доме в Петербурге?");
  assert.match(privateHome.reply, /нет подтверждённой тарифной зоны/u);
});

test("Разовый платёж и месячная промоцена различаются, неизвестный постоянный IP не обещается", async () => {
  const say = dialog();
  const one = await say("Входит ли Иви в Хочу СкайНэт 400?");
  assert.match(one.reply, /575 ₽\/мес.*2300 ₽/u);
  assert.doesNotMatch(one.reply, /325 ₽|540 ₽/u);
  const ip = await say("В каких тарифах есть статический IP?");
  assert.match(ip.reply, /статический IP.*не подтверждено/u);
  assert.ok(!ip.cards.length);
});
