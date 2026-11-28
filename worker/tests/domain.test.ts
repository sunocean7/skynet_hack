import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { resolveAddress } from "../src/domain/address.ts";
import {
  applyAddressToSessionState,
  applyTariffToSessionState,
  createInitialSessionState,
  prepareApplication,
  requestCoverageCheck,
  submitApplication,
} from "../src/domain/applications.ts";
import { getCurrentDateIso, isPromoExpired } from "../src/domain/date.ts";
import { checkRouterCompatibility, getRouterSpecs } from "../src/domain/routers.ts";
import { getAvailableOffers } from "../src/domain/tariffs.ts";
import { searchKnowledge } from "../src/rag/search.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..", "..");

function loadJson<T>(relPath: string): T {
  const full = path.join(rootDir, relPath);
  return JSON.parse(fs.readFileSync(full, "utf8").replace(/^\uFEFF/, "")) as T;
}

function resolveDemoZoneId(a: {
  region: string;
  locality: string;
  municipal_area: string | null;
  property_type: string;
}): string | null {
  if (a.region === "Санкт-Петербург" && a.property_type === "apartment") {
    return "spb-apartment";
  }
  const isVyborg =
    a.locality === "Выборг" || a.municipal_area === "Выборгский район Ленинградской области";
  if (a.region === "Ленинградская область" && isVyborg && a.property_type === "apartment") {
    return "vyborg-apartment";
  }
  if (a.region === "Ленинградская область" && isVyborg && a.property_type === "private_house") {
    return "vyborg-private";
  }
  if (a.region === "Ленинградская область" && a.property_type === "private_house") {
    return "lo-private";
  }
  return null;
}

/**
 * Lightweight in-memory D1 test double backed by demo-data/*.json and rag-data/catalog.json.
 */
function createTestDb(): D1Database {
  const zonesDoc = loadJson<{ zones: Array<Record<string, unknown>> }>("demo-data/zones.json");
  const addressesDoc = loadJson<{ addresses: Array<Record<string, unknown>> }>(
    "demo-data/addresses.json"
  );
  const tariffsDoc = loadJson<{ tariffs: Array<Record<string, unknown>> }>("demo-data/tariffs.json");
  const routersDoc = loadJson<{ routers: Array<Record<string, unknown>> }>("demo-data/routers.json");
  const catalogDoc = loadJson<{ chunks: Array<Record<string, unknown>> }>("rag-data/catalog.json");

  const applications = new Map<string, Record<string, unknown>>();
  const coverageRequests = new Map<string, Record<string, unknown>>();

  const addresses = addressesDoc.addresses.map((a) => ({
    ...a,
    zone_id: resolveDemoZoneId(a as never),
  }));

  function runStatement(sql: string, args: unknown[]) {
    const normalized = sql.replace(/\s+/g, " ").trim();

    if (normalized.startsWith("SELECT raw_json FROM zones WHERE id = ?")) {
      const z = zonesDoc.zones.find((item) => item.id === args[0]);
      return { first: z ? { raw_json: JSON.stringify(z) } : null, all: [] };
    }
    if (normalized.includes("FROM addresses")) {
      return { first: null, all: addresses };
    }
    if (normalized.startsWith("SELECT raw_json FROM tariffs WHERE zone_id = ?")) {
      const matching = tariffsDoc.tariffs
        .filter((t) => t.zone_id === args[0])
        .sort((a, b) => Number(a.download_mbps) - Number(b.download_mbps))
        .map((t) => ({ raw_json: JSON.stringify(t) }));
      return { first: matching[0] ?? null, all: matching };
    }
    if (normalized.startsWith("SELECT raw_json FROM tariffs WHERE id = ?")) {
      const t = tariffsDoc.tariffs.find((item) => item.id === args[0]);
      return { first: t ? { raw_json: JSON.stringify(t) } : null, all: [] };
    }
    if (normalized.startsWith("SELECT raw_json FROM routers WHERE id = ?")) {
      const r = routersDoc.routers.find((item) => item.id === args[0]);
      return { first: r ? { raw_json: JSON.stringify(r) } : null, all: [] };
    }
    if (normalized.startsWith("SELECT raw_json FROM routers WHERE device_role = 'router'")) {
      const list = routersDoc.routers
        .filter((r) => (r.device_role ?? "router") === "router" && r.offer != null)
        .map((r) => ({ raw_json: JSON.stringify(r) }));
      return { first: list[0] ?? null, all: list };
    }
    if (normalized.startsWith("SELECT raw_json FROM routers WHERE device_role = 'ont'")) {
      const ont = routersDoc.routers.find((r) => r.device_role === "ont");
      return { first: ont ? { raw_json: JSON.stringify(ont) } : null, all: [] };
    }
    if (normalized.startsWith("SELECT raw_json FROM routers")) {
      return {
        first: null,
        all: routersDoc.routers.map((r) => ({ raw_json: JSON.stringify(r) })),
      };
    }
    if (normalized.includes("FROM rag_chunks")) {
      const rows = catalogDoc.chunks.map((c: Record<string, unknown>) => {
        const src = c.source as { path: string; headings: string[]; line_start: number; line_end: number };
        return {
          id: c.id,
          kind: c.kind,
          snapshot_date: c.snapshot_date,
          text: c.text,
          data_json: c.data ? JSON.stringify(c.data) : null,
          source_path: src.path,
          headings_json: JSON.stringify(src.headings),
          line_start: src.line_start,
          line_end: src.line_end,
        };
      });
      return { first: null, all: rows };
    }
    if (normalized.startsWith("SELECT * FROM applications WHERE idempotency_key = ?")) {
      const found = [...applications.values()].find((r) => r.idempotency_key === args[0]) ?? null;
      return { first: found, all: found ? [found] : [] };
    }
    if (normalized.startsWith("SELECT * FROM applications WHERE id = ?")) {
      const found = applications.get(String(args[0])) ?? null;
      return { first: found, all: found ? [found] : [] };
    }
    if (normalized.startsWith("INSERT INTO applications")) {
      const row = {
        id: args[0],
        idempotency_key: args[1],
        session_id: args[2],
        address_id: args[3],
        address_text: args[4],
        tariff_id: args[5],
        period_days: args[6],
        total_payment_rub: args[7],
        router_model: args[8],
        selected_equipment_json: args[9],
        snapshot_json: args[10],
        customer_name: args[11],
        customer_phone: args[12],
        comment: args[13],
        status: args[14],
        created_at: args[15],
      };
      applications.set(String(row.id), row);
      return { first: row, all: [] };
    }
    if (normalized.startsWith("SELECT * FROM coverage_requests WHERE idempotency_key = ?")) {
      const found = [...coverageRequests.values()].find((r) => r.idempotency_key === args[0]) ?? null;
      return { first: found, all: found ? [found] : [] };
    }
    if (normalized.startsWith("SELECT * FROM coverage_requests WHERE id = ?")) {
      const found = coverageRequests.get(String(args[0])) ?? null;
      return { first: found, all: found ? [found] : [] };
    }
    if (normalized.startsWith("INSERT INTO coverage_requests")) {
      const row = {
        id: args[0],
        idempotency_key: args[1],
        session_id: args[2],
        address_id: args[3],
        address_text: args[4],
        reason: args[5],
        customer_name: args[6],
        customer_phone: args[7],
        comment: args[8],
        snapshot_json: args[9],
        status: args[10],
        created_at: args[11],
      };
      coverageRequests.set(String(row.id), row);
      return { first: row, all: [] };
    }

    throw new Error(`Unsupported test SQL: ${normalized}`);
  }

  return {
    prepare(sql: string) {
      let boundArgs: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          boundArgs = args;
          return stmt;
        },
        async first<T = unknown>() {
          return runStatement(sql, boundArgs).first as T | null;
        },
        async all<T = unknown>() {
          return {
            success: true,
            meta: {},
            results: runStatement(sql, boundArgs).all as T[],
          };
        },
        async run() {
          runStatement(sql, boundArgs);
          return { success: true, meta: {} };
        },
      };
      return stmt as unknown as D1PreparedStatement;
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
  assert.ok(offers.recommendedShortlist.length >= 2 && offers.recommendedShortlist.length <= 3);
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
  assert.ok(offers.recommendedShortlist.length >= 2 && offers.recommendedShortlist.length <= 3);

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
    addressText: unknownHouse.formattedAddress,
    reason: "address_not_in_db",
    customerName: "Иван",
    customerPhone: "8 (921) 123-45-67",
  });
  const cov2 = await requestCoverageCheck(db, {
    idempotencyKey: "cov-key-1",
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
  assert.equal(vyOffers.availableTariffs.length, 5);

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
  assert.equal(loOffers30.availableTariffs.length, 3);
  assert.equal(loOffers30.availableTariffs[0].connectionFeeRub, 3000);
  const loOffers90 = await getAvailableOffers({
    db,
    zoneId: "lo-private",
    resolution: loPrivate,
    periodDays: 90,
    currentDateIso: "2026-11-28",
  });
  assert.equal(loOffers90.availableTariffs[0].connectionFeeRub, 1000);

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
  assert.equal(vyPrivateOffers.availableTariffs.length, 2);
  assert.equal(vyPrivateOffers.availableTariffs[0].connectionFeeRub, 5000);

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

  const sub1 = await submitApplication(
    db,
    {
      idempotencyKey: "app-idem-1",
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
