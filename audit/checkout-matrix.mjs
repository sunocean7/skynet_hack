import { readFile } from "node:fs/promises";
import { createApiTestDb } from "../worker/tests/sqlite-d1.ts";
import { createInitialSessionState, prepareApplication } from "../worker/src/domain/applications.ts";
import { resolveAddress } from "../worker/src/domain/address.ts";

// The expected bill comes directly from the published fixtures, independently of the quote engine.
async function records(file) {
  const json = await readFile(new URL("../demo-data/" + file + ".json", import.meta.url), "utf8");
  return JSON.parse(json.replace(/^\uFEFF/u, ""))[file];
}
const [plans, zones, devices] = await Promise.all(["tariffs", "zones", "routers"].map(records));
const byZone = new Map(zones.map(zone => [zone.id, zone]));
const device = devices.find(row => row.id === "cudy-wr3000");
const db = createApiTestDb();
const { results: homes } = await db.prepare("SELECT * FROM addresses ORDER BY id").all();
const groups = {};
const failures = [];
const previousConfirmations = new Map();

async function verify(group, house, plan, period, withDevice, day) {
  const state = createInitialSessionState();
  state.addressInput = { region: house.region, locality: house.locality, municipal_area: house.municipal_area,
    street: house.street, house: house.house, building: house.building, property_type: house.property_type };
  if (group === "disconnected_after_selection") state.resolvedAddress = previousConfirmations.get(house.id);
  else {
    state.resolvedAddress = await resolveAddress(db, state.addressInput);
    if (group === "confirmed_zones") previousConfirmations.set(house.id, state.resolvedAddress);
  }
  state.selectedTariffId = plan.id;
  state.selectedPeriodDays = period;
  state.ontMode = "client_has_ont";
  state.selectedEquipmentIds = withDevice ? [device.id] : [];
  const quote = await prepareApplication(db, state, day);
  const zone = byZone.get(house.zone_id);
  const fees = zone.connection_fee_rub;
  const setup = (typeof fees === "number" ? fees : fees?.["days_" + period]) ?? null;
  const charge = plan.payments_rub["days_" + period];
  // All promotions in this published snapshot omit duration or the subsequent price.
  // No confirmable outlay can therefore be obtained from an advertised teaser.
  if (plan.type === "promo" && plan.promotion.duration_months != null && plan.promotion.after_promo_price_rub != null) {
    throw new Error("Promotional source changed: review the independent checkout specification.");
  }
  const bookable = house.coverage_status === "demo_confirmed" && house.zone_id === plan.zone_id
    && plan.status === "published" && plan.type === "standard" && charge != null
    && (!plan.technology || house.technology === plan.technology)
    && (zone.property_type !== "private_house" || setup != null);
  const extra = withDevice ? device.offer.price_rub : 0;
  const snap = quote.snapshot;
  const correct = quote.ready === bookable && Boolean(quote.quoteVersion) === bookable && (!bookable ||
    snap?.address.id === house.id && snap.tariff.id === plan.id && snap.tariff.periodDays === period &&
    snap.tariff.connectionFeeRub === setup && snap.tariff.paymentRub === charge &&
    snap.totalEquipmentPurchaseRub === extra && snap.totalEquipmentMonthlyRub === 0 &&
    snap.totalDueNowRub === charge + (setup ?? 0) + extra);
  const counts = groups[group] ??= { total: 0, matched: 0, bookable: 0 };
  counts.total++;
  if (bookable) counts.bookable++;
  if (correct) counts.matched++;
  else failures.push({ group, home: house.id, plan: plan.id, period, withDevice, day, expectedReady: bookable,
    actualReady: quote.ready, missing: quote.missingFields, expectedCharge: charge, actualCharge: snap?.tariff.paymentRub });
}

async function matrix(group, rows, day) {
  for (const house of rows) for (const plan of plans) for (const period of [30, 90, 180, 365]) {
    for (const withDevice of [false, true]) await verify(group, house, plan, period, withDevice, day);
  }
}

await matrix("published_houses", homes, "2026-11-29");
// In this disposable database, make a house in each territory connectable to exercise
// the regional fees even where the organizer supplies only unconfirmed example houses.
await db.prepare("UPDATE addresses SET coverage_status = 'demo_confirmed', promo_eligibility = 'demo_eligible'").run();
const confirmed = (await db.prepare("SELECT * FROM addresses ORDER BY id").all()).results;
await matrix("confirmed_zones", confirmed, "2026-11-29");
await db.prepare("UPDATE addresses SET coverage_status = 'unavailable'").run();
const disconnected = (await db.prepare("SELECT * FROM addresses ORDER BY id").all()).results;
await matrix("disconnected_after_selection", disconnected, "2026-12-01");
console.log(JSON.stringify({ groups, failures }, null, 2));
if (failures.length) process.exitCode = 1;
