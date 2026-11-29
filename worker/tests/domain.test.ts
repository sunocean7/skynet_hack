import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { executeToolCall } from "../src/agent/tools.ts";
import { resolveAddress } from "../src/domain/address.ts";
import {
  applyAddressToSessionState,
  applyTariffToSessionState,
  createInitialSessionState,
  prepareApplication,
  QuoteConflictError,
  requestCoverageCheck,
  submitApplication,
} from "../src/domain/applications.ts";
import { getCurrentDateIso, isPromoExpired } from "../src/domain/date.ts";
import { checkRouterCompatibility, getRouterSpecs } from "../src/domain/routers.ts";
import { getAvailableOffers } from "../src/domain/tariffs.ts";
import { searchKnowledge } from "../src/rag/search.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..", "..");

// Exercise the actual SQLite migrations, uniqueness rules and bound parameters used by D1.
function createTestDb(): D1Database {
  const storage = new DatabaseSync(":memory:");
  const migrations = path.join(rootDir, "worker", "migrations");
  for (const file of fs.readdirSync(migrations).filter((name) => name.endsWith(".sql")).sort()) {
    storage.exec(fs.readFileSync(path.join(migrations, file), "utf8"));
  }
  return {
    prepare(sql: string) {
      const statement = storage.prepare(sql);
      let values: SQLInputValue[] = [];
      const query = {
        bind(...args: SQLInputValue[]) { values = args; return query; },
        async first() { return statement.get(...values) ?? null; },
        async all() { return { results: statement.all(...values), success: true }; },
        async run() { return { success: true, meta: statement.run(...values) }; },
      };
      return query;
    },
  } as unknown as D1Database;
}

test("DEMO-01: Демо-улица 10 СПб, студент с сериалами и недоступной акцией -> T-100", async () => {
  const db = createTestDb();
  const res = await resolveAddress(db, {
    locality: "Санкт-Петербург",
    street: "Демо-улица",
    house: "10",
    property_type: "apartment",
  });

  assert.equal(res.status, "resolved");
  assert.equal(res.zoneId, "spb-apartment");
  assert.equal(res.technology, "Ethernet");
  assert.equal(res.promoEligibility, "demo_ineligible");

  const offers = await getAvailableOffers({
    db,
    zoneId: res.zoneId!,
    resolution: res,
    needs: {
      usersCount: 1,
      simultaneousCalls: false,
      highResVideo: true,
      largeDownloads: false,
      gaming: false,
      wantsPromo: true,
    },
    periodDays: 30,
    currentDateIso: "2026-11-28",
  });

  assert.equal(offers.recommendedPrimary?.tariff.id, "spb-t100");
  assert.equal(offers.recommendedPrimary?.selectedPaymentRub, 850);
  assert.equal(offers.recommendedPrimary?.tariff.payments_rub.days_365, 8400);
  assert.equal(offers.recommendedPrimary?.tariff.advertised_from_monthly_rub, 700);
  assert.equal(offers.recommendedShortlist.length, 1);
  assert.ok(
    offers.unavailableTariffs.some(
      (u) => u.tariff.type === "promo" && u.promoStatus === "ineligible_address"
    )
  );
  // PON tariffs must not be directly available on Ethernet house
  assert.ok(offers.unavailableTariffs.some((u) => u.tariff.id === "spb-t1000"));
});

test("DEMO-02: Демо-улица 20 к.1 (PON), семья, T-1000, сравнение старого роутера (100 Мбит) vs Cudy WR3000 + Eltex NTU-1L", async () => {
  const db = createTestDb();
  const res = await resolveAddress(db, {
    locality: "Санкт-Петербург",
    street: "Демо-улица",
    house: "20",
    building: "1",
    property_type: "apartment",
  });

  assert.equal(res.status, "resolved");
  assert.equal(res.technology, "PON");

  const offers = await getAvailableOffers({
    db,
    zoneId: res.zoneId!,
    resolution: res,
    needs: {
      usersCount: 4,
      simultaneousCalls: true,
      highResVideo: true,
      largeDownloads: true,
      gaming: true,
    },
    periodDays: 30,
    currentDateIso: "2026-11-28",
  });

  assert.equal(offers.recommendedPrimary?.tariff.id, "spb-t1000");
  assert.equal(offers.recommendedPrimary?.selectedPaymentRub, 2000);
  assert.equal(offers.recommendedShortlist.length, 2);

  const oldRouterCheck = await checkRouterCompatibility(db, {
    modelQuery: "Старый домашний роутер",
    reportedWanMbps: 100,
    reportedLanMbps: 100,
    reportedWifi: "Wi-Fi 4 (2.4 ГГц)",
    tariffSpeedMbps: 1000,
    technology: "PON",
  });

  assert.equal(oldRouterCheck.status, "limited");
  assert.equal(oldRouterCheck.cableStatus, "limited");
  assert.equal(oldRouterCheck.cableLimitMbps, 100);
  assert.equal(oldRouterCheck.wifiStatus, "limited_by_wan");
  assert.equal(oldRouterCheck.requiredSpecs.minWanMbps, 1000);
  assert.equal(oldRouterCheck.comparisonRows.length, 4);
  assert.equal(oldRouterCheck.requiresOnt, true);
  assert.equal(oldRouterCheck.recommendedOnt?.id, "eltex-ntu-1l");
  assert.ok(oldRouterCheck.recommendedRouters.some((r) => r.id === "cudy-wr3000"));

  const wr3000Check = await checkRouterCompatibility(db, {
    modelQuery: "Cudy WR3000",
    hardwareRevision: "2.0",
    tariffSpeedMbps: 1000,
    technology: "PON",
  });

  assert.equal(wr3000Check.status, "compatible");
  assert.equal(wr3000Check.cableStatus, "ok");
  assert.equal(wr3000Check.hardwareRevision, "2.0");
  assert.equal(wr3000Check.requiresOnt, true);
  assert.equal(wr3000Check.recommendedOnt?.id, "eltex-ntu-1l");
});

test("Неизвестные условия акции и истекшая акция после 2026-11-30", async () => {
  const db = createTestDb();
  const res = await resolveAddress(db, {
    locality: "Санкт-Петербург",
    street: "Демо-улица",
    house: "20",
    building: "1",
    property_type: "apartment",
  });

  const activeDate = getCurrentDateIso({ DEMO_DATE_OVERRIDE: "2026-11-28" });
  assert.equal(activeDate, "2026-11-28");
  assert.equal(isPromoExpired("2026-11-30", activeDate), false);

  const activeOffers = await getAvailableOffers({
    db,
    zoneId: res.zoneId!,
    resolution: res,
    needs: { usersCount: 2, simultaneousCalls: true, highResVideo: null, largeDownloads: null, gaming: null, wantsPromo: true },
    currentDateIso: activeDate,
  });

  const promo1000 = activeOffers.availableTariffs.find((t) => t.tariff.id === "spb-promo-1000");
  assert.ok(promo1000);
  assert.equal(promo1000.promoStatus, "requires_check");
  assert.equal(promo1000.tariff.promotion?.monthly_price_rub, 540);
  assert.equal(promo1000.tariff.promotion?.activation_topup_rub, 1800);
  assert.equal(promo1000.tariff.promotion?.duration_months, null);
  assert.equal(promo1000.tariff.promotion?.after_promo_price_rub, null);
  assert.ok(promo1000.unknownConditions.some((u) => u.includes("Длительность промопериода")));

  const expiredDate = getCurrentDateIso({ DEMO_DATE_OVERRIDE: "2026-12-01" });
  assert.equal(isPromoExpired("2026-11-30", expiredDate), true);

  const expiredOffers = await getAvailableOffers({
    db,
    zoneId: res.zoneId!,
    resolution: res,
    needs: { usersCount: 1, simultaneousCalls: null, highResVideo: null, largeDownloads: null, gaming: null, wantsPromo: true },
    currentDateIso: expiredDate,
  });
  assert.equal(
    expiredOffers.availableTariffs.some((t) => t.tariff.type === "promo"),
    false
  );
  assert.ok(expiredOffers.unavailableTariffs.some((t) => t.promoStatus === "expired"));
});

test("Неизвестная модель роутера (только год покупки) не дает ложного подтверждения", async () => {
  const db = createTestDb();
  const check = await checkRouterCompatibility(db, {
    modelQuery: null,
    purchaseYear: 2017,
    tariffSpeedMbps: 800,
    technology: "Ethernet",
  });

  assert.equal(check.status, "unknown");
  assert.equal(check.cableStatus, "unknown");
  assert.equal(check.cableLimitMbps, null);
  assert.equal(check.wifiStatus, "unknown");
  assert.ok(check.explanation.includes("не подтверждена"));
  assert.ok(check.recommendedRouters.some((r) => r.id === "cudy-wr3000"));
});

test("Неуказанный корпус (дом 20) и адрес вне базы (дом 99) + запрос проверки покрытия", async () => {
  const db = createTestDb();

  const ambiguous = await resolveAddress(db, {
    locality: "Санкт-Петербург",
    street: "Демо-улица",
    house: "20",
  });
  assert.equal(ambiguous.status, "ambiguous_building");
  assert.equal(ambiguous.zoneId, "spb-apartment");
  assert.deepEqual(ambiguous.missingFields, ["building"]);

  const corp2 = await resolveAddress(db, {
    locality: "Санкт-Петербург",
    street: "Демо-улица",
    house: "20",
    building: "2",
    property_type: "apartment",
  });
  assert.equal(corp2.status, "resolved");
  assert.equal(corp2.coverageStatus, "unknown");
  assert.equal(corp2.zoneId, "spb-apartment");

  const unknownHouse = await resolveAddress(db, {
    locality: "Санкт-Петербург",
    street: "Демо-улица",
    house: "99",
    property_type: "apartment",
  });
  assert.equal(unknownHouse.status, "zone_only_unknown_house");
  assert.equal(unknownHouse.zoneId, "spb-apartment");
  assert.equal(unknownHouse.coverageStatus, "unknown");

  const cov1 = await requestCoverageCheck(db, {
    idempotencyKey: "cov-key-1",
    sessionId: "coverage-session",
    addressText: unknownHouse.formattedAddress,
    reason: "address_not_in_db",
    customerName: "Иван",
    customerPhone: "8 (921) 123-45-67",
  });
  const cov2 = await requestCoverageCheck(db, {
    idempotencyKey: "cov-key-1",
    sessionId: "coverage-session",
    addressText: unknownHouse.formattedAddress,
    reason: "address_not_in_db",
    customerName: "Иван",
    customerPhone: "8 (921) 123-45-67",
  });
  assert.equal(cov1.created, true);
  assert.equal(cov2.created, false);
  assert.equal(cov1.coverageRequest.id, cov2.coverageRequest.id);
  assert.equal(cov1.coverageRequest.customer_phone, "+79211234567");
});

test("Все 4 территориальные зоны и правило Ленобласть-квартира", async () => {
  const db = createTestDb();

  // 1. Выборгский район СПб -> spb-apartment
  const spbVyborg = await resolveAddress(db, {
    region: "Санкт-Петербург",
    locality: "Санкт-Петербург",
    municipal_area: "Выборгский район Санкт-Петербурга",
    street: "пр. Энгельса",
    house: "100",
    property_type: "apartment",
  });
  assert.equal(spbVyborg.zoneId, "spb-apartment");

  // 2. Выборг, квартира -> vyborg-apartment (5 тарифов М-серии)
  const vyborgApt = await resolveAddress(db, {
    locality: "Выборг",
    street: "Демо-улица",
    house: "1",
    property_type: "apartment",
  });
  assert.equal(vyborgApt.zoneId, "vyborg-apartment");
  const vyOffers = await getAvailableOffers({
    db,
    zoneId: vyborgApt.zoneId!,
    resolution: vyborgApt,
    currentDateIso: "2026-11-28",
  });
  assert.equal(vyOffers.availableTariffs.length, 0);
  assert.equal(vyOffers.unavailableTariffs.length, 5);

  // 3. ЛО частный дом (не Выборгский р-н) -> lo-private (3 тарифа, подключение 3000/1000)
  const loPrivate = await resolveAddress(db, {
    region: "Ленинградская область",
    locality: "Учебный посёлок",
    municipal_area: "Учебный район",
    street: "Демо-улица",
    house: "1",
    property_type: "private_house",
  });
  assert.equal(loPrivate.zoneId, "lo-private");
  const loOffers30 = await getAvailableOffers({
    db,
    zoneId: "lo-private",
    resolution: loPrivate,
    periodDays: 30,
    currentDateIso: "2026-11-28",
  });
  assert.equal(loOffers30.availableTariffs.length, 0);
  assert.equal(loOffers30.unavailableTariffs.length, 3);
  assert.equal(loOffers30.unavailableTariffs[0].connectionFeeRub, 3000);
  const loOffers90 = await getAvailableOffers({
    db,
    zoneId: "lo-private",
    resolution: loPrivate,
    periodDays: 90,
    currentDateIso: "2026-11-28",
  });
  assert.equal(loOffers90.unavailableTariffs[0].connectionFeeRub, 1000);

  // 4. Выборгский район ЛО частный дом -> vyborg-private (2 тарифа, подключение 5000)
  const vyPrivate = await resolveAddress(db, {
    region: "Ленинградская область",
    locality: "Выборг",
    municipal_area: "Выборгский район Ленинградской области",
    street: "Демо-улица",
    house: "2",
    property_type: "private_house",
  });
  assert.equal(vyPrivate.zoneId, "vyborg-private");
  const vyPrivateOffers = await getAvailableOffers({
    db,
    zoneId: "vyborg-private",
    resolution: vyPrivate,
    currentDateIso: "2026-11-28",
  });
  assert.equal(vyPrivateOffers.availableTariffs.length, 0);
  assert.equal(vyPrivateOffers.unavailableTariffs.length, 2);
  assert.equal(vyPrivateOffers.unavailableTariffs[0].connectionFeeRub, 5000);

  // 5. Квартира в остальной ЛО -> требуется подтверждение городской витрины
  const loAptUncertain = await resolveAddress(db, {
    region: "Ленинградская область",
    locality: "Мурино",
    municipal_area: "Всеволожский район",
    street: "Шувалова",
    house: "5",
    property_type: "apartment",
  });
  assert.equal(loAptUncertain.status, "zone_uncertain");
  assert.equal(loAptUncertain.needsUrbanShowcaseConfirmation, true);

  const loAptConfirmed = await resolveAddress(db, {
    region: "Ленинградская область",
    locality: "Мурино",
    municipal_area: "Всеволожский район",
    street: "Шувалова",
    house: "5",
    property_type: "apartment",
    urban_showcase_confirmed: true,
  });
  assert.equal(loAptConfirmed.zoneId, "spb-apartment");
});

test("Смена адреса сбрасывает зависимый выбор, а submitApplication идемпотентен и блокирует announced", async () => {
  const db = createTestDb();
  const addr20 = await resolveAddress(db, {
    locality: "Санкт-Петербург",
    street: "Демо-улица",
    house: "20",
    building: "1",
    property_type: "apartment",
  });

  let state = createInitialSessionState();
  state = applyAddressToSessionState(
    state,
    { locality: "Санкт-Петербург", street: "Демо-улица", house: "20", building: "1" },
    addr20
  );
  state = applyTariffToSessionState(state, "spb-t1000", 30);
  state.selectedEquipmentIds = ["cudy-wr3000", "eltex-ntu-1l"];
  state.ontMode = "buy";
  state.routerCheck = await checkRouterCompatibility(db, {
    modelQuery: "Старый роутер",
    reportedWanMbps: 100,
    tariffSpeedMbps: 1000,
    technology: "PON",
  });

  // Switch address to house 10 -> dependent tariff & router check must reset
  const addr10 = await resolveAddress(db, {
    locality: "Санкт-Петербург",
    street: "Демо-улица",
    house: "10",
    property_type: "apartment",
  });
  state = applyAddressToSessionState(
    state,
    { locality: "Санкт-Петербург", street: "Демо-улица", house: "10" },
    addr10
  );
  assert.equal(state.selectedTariffId, null);
  assert.equal(state.routerCheck, null);
  assert.equal(state.ontMode, null);

  // Announced tariff T-100 Pro must not pass prepareApplication
  const announcedState = applyTariffToSessionState(state, "spb-t100-pro", 30);
  const prepAnnounced = await prepareApplication(db, announcedState, "2026-11-28");
  assert.equal(prepAnnounced.ready, false);

  // Select valid T-100 for house 10 and submit twice with same idempotencyKey
  const validState = applyTariffToSessionState(state, "spb-t100", 365);
  validState.clientRouter = {
    model: "Cudy WR3000",
    hardware_revision: null,
    purchase_year: null,
    skipped: false,
  };
  validState.routerCheck = await checkRouterCompatibility(db, {
    modelQuery: "Cudy WR3000",
    tariffSpeedMbps: 100,
    technology: "Ethernet",
  });

  const quote = await prepareApplication(db, validState, "2026-11-28");
  assert.ok(quote.quoteVersion);
  const sub1 = await submitApplication(
    db,
    {
      idempotencyKey: "app-idem-1",
      expectedQuoteVersion: quote.quoteVersion,
      sessionId: "sess-1",
      state: validState,
      customerName: "Алексей",
      customerPhone: "+7 911 555-44-33",
    },
    "2026-11-28"
  );
  const sub2 = await submitApplication(
    db,
    {
      idempotencyKey: "app-idem-1",
      expectedQuoteVersion: quote.quoteVersion,
      sessionId: "sess-1",
      state: validState,
      customerName: "Алексей",
      customerPhone: "+7 911 555-44-33",
    },
    "2026-11-28"
  );

  assert.equal(sub1.created, true);
  assert.equal(sub2.created, false);
  assert.equal(sub1.application.id, sub2.application.id);
  assert.equal(sub1.application.total_payment_rub, 8400);
  assert.equal(sub1.application.snapshot.tariff.id, "spb-t100");
});

test("RAG searchKnowledge: лексический fallback по D1 и гибридный режим с Vectorize", async () => {
  const db = createTestDb();

  const lexicalRes = await searchKnowledge({ DB: db }, "Eltex NTU-1L GPON терминал цена", 3);
  assert.equal(lexicalRes.mode, "lexical_fallback");
  assert.ok(lexicalRes.hits.length > 0);
  assert.ok(
    lexicalRes.hits.some(
      (h) => h.chunk.id.includes("eltex-ntu-1l") && h.chunk.source.path === "PRODUCT_RAG.md"
    )
  );

  // Verify graceful fallback when AI/Vectorize throw locally
  const brokenVecRes = await searchKnowledge(
    {
      DB: db,
      AI: {
        run: async () => {
          throw new Error("AI not supported locally");
        },
      } as unknown as Ai,
      VECTORIZE: {
        query: async () => ({ matches: [], count: 0 }),
      } as unknown as VectorizeIndex,
    },
    "Промо Кантри 250 промокод",
    3
  );
  assert.equal(brokenVecRes.mode, "lexical_fallback");
  assert.ok(brokenVecRes.hits.some((h) => h.chunk.text.includes("Промо Кантри 250")));

  // Verify hybrid RRF fusion when AI + Vectorize return matches
  const hybridRes = await searchKnowledge(
    {
      DB: db,
      AI: {
        run: async () => ({ data: [[0.1, 0.2, 0.3]] }),
      } as unknown as Ai,
      VECTORIZE: {
        query: async () => ({
          count: 1,
          matches: [{ id: "PRODUCT_RAG.md::product_id:cudy-wr3000", score: 0.92 }],
        }),
      } as unknown as VectorizeIndex,
    },
    "cudy-wr3000 цена 3500",
    3
  );
  assert.equal(hybridRes.mode, "hybrid");
  assert.equal(hybridRes.hits[0].chunk.id, "PRODUCT_RAG.md::product_id:cudy-wr3000");
  assert.equal(hybridRes.hits[0].matchedBy, "hybrid");

  // Silence unused import warning check
  assert.ok(typeof getRouterSpecs === "function");
});

const filmAddress = { locality: "спб", street: "ул. Липовых Аллей", house: "д. 10" };
const date = "2026-11-29";

test("Пара с лёгкой нагрузкой, восемь звонков и предел бюджета", async () => {
  const db = createTestDb();
  const resolution = await resolveAddress(db, filmAddress);
  assert.equal(resolution.address?.id, "address-film-10");
  const needs = { usersCount: 2, simultaneousCalls: false, highResVideo: false, largeDownloads: false, gaming: false };
  const base = { db, zoneId: "spb-apartment", resolution, currentDateIso: date };
  const light = await getAvailableOffers({ ...base, needs });
  assert.deepEqual(light.recommendedShortlist.map((item) => item.tariff.id), ["spb-t100"]);
  const calls = await getAvailableOffers({ ...base, needs: { ...needs, simultaneousCallsCount: 8 } });
  assert.equal(calls.recommendedPrimary?.tariff.id, "spb-t400");
  assert.equal(calls.recommendedShortlist.length, 2);
  const tight = await getAvailableOffers({ ...base, needs: { ...needs, monthlyBudgetRub: 100 } });
  assert.deepEqual(tight.recommendedShortlist, []);
});

test("Неизвестный дом и акция с непроверенными условиями блокируются и в кнопке, и на оформлении", async () => {
  const db = createTestDb();
  for (const [address, tariff] of [
    [{ ...filmAddress, house: "99", property_type: "apartment" as const }, "spb-t100"],
    [{ locality: "СПб", street: "Демо-улица", house: "20", building: "1" }, "spb-promo-1000"],
  ] as const) {
    const resolution = await resolveAddress(db, address);
    const state = applyAddressToSessionState(createInitialSessionState(), address, resolution);
    const selection = await executeToolCall({ DB: db }, state, "select_tariff", { tariffId: tariff }, date);
    assert.equal(selection.state.selectedTariffId, null);
    const prepared = await prepareApplication(db, applyTariffToSessionState(state, tariff), date);
    assert.equal(prepared.ready, false);
    assert.equal(prepared.quoteVersion, null);
  }
});

test("Уточнение Cudy, ревизия с наклейки и разные номиналы Archer C54/C64", async () => {
  const db = createTestDb();
  assert.equal(await getRouterSpecs(db, "Cudy"), null);
  assert.equal(await getRouterSpecs(db, "WR30"), null);
  assert.equal((await getRouterSpecs(db, "wr-3000"))?.id, "cudy-wr3000");
  assert.equal(await getRouterSpecs(db, "wr3000", "3.0"), null);
  assert.equal(await getRouterSpecs(db, "tl-wr740n"), null);
  assert.equal((await getRouterSpecs(db, "TL-WR740N", "V5"))?.hardware_revision, "5");
  assert.equal((await getRouterSpecs(db, "Archer C54"))?.wan_port_mbps, 100);
  assert.equal((await getRouterSpecs(db, "C64"))?.wan_port_mbps, 1000);
  const partial = await checkRouterCompatibility(db, { reportedWanMbps: 1000, tariffSpeedMbps: 400 });
  assert.equal(partial.cableStatus, "unknown");
});

test("Покупка, аренда и собственный ONT пересчитывают один снимок. Запись атомарна в пределах сессии", async () => {
  const db = createTestDb();
  const address = { locality: "СПб", street: "Демо-улица", house: "20", building: "1" };
  const state = applyTariffToSessionState(applyAddressToSessionState(createInitialSessionState(), address,
    await resolveAddress(db, address)), "spb-t1000");
  assert.ok((await prepareApplication(db, state, date)).missingFields.includes("ont_mode"));
  const rent = (await executeToolCall({ DB: db }, state, "select_equipment",
    { equipmentIds: ["cudy-wr3000"], ontMode: "rent" }, date)).state;
  const rentQuote = await prepareApplication(db, rent, date);
  assert.ok(rentQuote.ready && rentQuote.quoteVersion);
  assert.equal(rentQuote.snapshot?.totalDueNowRub, 2000 + 3500 + 100);
  const buy = (await executeToolCall({ DB: db }, rent, "select_equipment", { ontMode: "buy" }, date)).state;
  const purchase = await prepareApplication(db, buy, date);
  assert.ok(purchase.quoteVersion);
  assert.equal(purchase.snapshot?.totalDueNowRub, 2000 + 3500 + 1800);
  const own = (await executeToolCall({ DB: db }, rent, "select_equipment", { ontMode: "client_has_ont" }, date)).state;
  assert.equal((await prepareApplication(db, own, date)).snapshot?.totalDueNowRub, 2000 + 3500);
  const params = { idempotencyKey: "same", sessionId: "first", state: buy, customerName: "Тест", customerPhone: "80000000000" };
  await assert.rejects(submitApplication(db, { ...params, expectedQuoteVersion: rentQuote.quoteVersion }, date), QuoteConflictError);
  const confirmed = { ...params, expectedQuoteVersion: purchase.quoteVersion };
  const pair = await Promise.all([submitApplication(db, confirmed, date), submitApplication(db, confirmed, date)]);
  assert.deepEqual(pair.map((r) => r.created).sort(), [false, true]);
  assert.equal(pair[0].application.id, pair[1].application.id);
  assert.equal(pair[0].application.total_payment_rub, 7300);
  await assert.rejects(submitApplication(db, { ...confirmed, customerName: "Другой" }, date), QuoteConflictError);
  const other = await submitApplication(db, { ...confirmed, sessionId: "second" }, date);
  assert.equal(other.created, true);
  assert.notEqual(other.application.id, pair[0].application.id);
  // A retry of the original request still returns its receipt even after the catalogue changes.
  await db.prepare("UPDATE addresses SET coverage_status = 'unavailable' WHERE id = ?").bind("address-02").run();
  assert.equal((await submitApplication(db, confirmed, date)).created, false);
  await assert.rejects(submitApplication(db, { ...confirmed, idempotencyKey: "new" }, date), QuoteConflictError);
});

test("Техпроверка не дублируется и не возвращает контакты другой сессии", async () => {
  const db = createTestDb();
  const input = { sessionId: "one", idempotencyKey: "example", reason: "unknown_coverage" as const,
    addressText: "улица Липовых Аллей, 11", customerName: "Тест", customerPhone: "80000000000" };
  const results = await Promise.all([requestCoverageCheck(db, input), requestCoverageCheck(db, input)]);
  assert.equal(results[0].coverageRequest.id, results[1].coverageRequest.id);
  assert.deepEqual(results.map((out) => out.created).sort(), [false, true]);
  await assert.rejects(requestCoverageCheck(db, { ...input, addressText: "Другой дом, 23" }), QuoteConflictError);
  const other = await requestCoverageCheck(db, { ...input, sessionId: "two", customerName: "Иное имя" });
  assert.notEqual(other.coverageRequest.id, results[0].coverageRequest.id);
});

test("Одинаковое название улицы и проспекта не подтверждает покрытие другого дома", async () => {
  const db = createTestDb();
  for (const street of ["ул. Липовых Аллей", "Липовых Аллей", "Липовых Аллей улица"]) {
    assert.equal((await resolveAddress(db, { ...filmAddress, street })).address?.id, "address-film-10");
  }
  for (const street of ["проспект Липовых Аллей", "Липовых Аллей пер."]) {
    const address = await resolveAddress(db, { ...filmAddress, street, property_type: "apartment" });
    assert.equal(address.coverageStatus, "unknown");
    assert.equal(address.address, null);
  }
});
