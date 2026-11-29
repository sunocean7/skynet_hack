import test from "node:test";
import assert from "node:assert/strict";
import { createApiTestDb } from "./sqlite-d1.ts";
import { resolveAddress } from "../src/domain/address.ts";
import { applyAddressToSessionState, applyTariffToSessionState, createInitialSessionState, prepareApplication, QuoteConflictError, submitApplication } from "../src/domain/applications.ts";
import type { SessionState } from "../src/types.ts";

const today = "2026-11-29";
const tomorrow = "2026-11-30";
const customer = { customerName: "Тестовый абонент", customerPhone: "+70000000222" };
async function fixture(db: D1Database) {
  const address = { locality: "Санкт-Петербург", street: "Демо-улица", house: "10" };
  const resolution = await resolveAddress(db, address);
  return applyTariffToSessionState(applyAddressToSessionState(createInitialSessionState(), address, resolution), "spb-t100", 30);
}
async function quote(db: D1Database, state: SessionState, day = today) {
  const p = await prepareApplication(db, state, day);
  assert.ok(p.quoteVersion && p.snapshot);
  return { version: p.quoteVersion, total: p.snapshot.totalDueNowRub };
}
async function submit(db: D1Database, state: SessionState, version: string, key: string, date = today, sessionId = "consumer-a") {
  return submitApplication(db, { ...customer, state, expectedQuoteVersion: version, idempotencyKey: key, sessionId }, date);
}
const conflict = (e: unknown) => e instanceof QuoteConflictError && e.code === "quote_changed";
async function count(db: D1Database) {
  return db.prepare("SELECT COUNT(*) AS n FROM applications").first<number>("n");
}

test("withdrawing an included service at the same price needs fresh consent", async () => {
  const db = createApiTestDb(), state = await fixture(db);
  const first = await quote(db, state);
  await db.prepare("UPDATE tariffs SET raw_json=json_set(raw_json, '$.tv', json('false')) WHERE id='spb-t100'").run();
  const second = await quote(db, state);
  assert.equal(first.total, second.total);
  await assert.rejects(submit(db, state, first.version, "first"), conflict);
  assert.equal(await count(db), 0);
  const saved = await submit(db, state, second.version, "second");
  assert.equal(saved.created, true);
});

test("a lost receipt and a reopened checkout after midnight produce one order", async () => {
  const db = createApiTestDb(), state = await fixture(db);
  const first = await quote(db, state);
  const { application } = await submit(db, state, first.version, "yesterday");
  const refreshed = await quote(db, state, tomorrow);
  const replay = await submit(db, state, refreshed.version, "refreshed-form", tomorrow);
  assert.equal(replay.application.id, application.id);
  assert.equal(replay.application.snapshot.snapshotDate, today);
  assert.equal(replay.created, false);
  assert.equal(await count(db), 1);
});

test("concurrent independent sessions, repeat delivery and a changed payment term", async () => {
  const db = createApiTestDb(), state = await fixture(db);
  const monthly = await quote(db, state);
  const sessions = ["consumer-a", "consumer-b", "consumer-c"];
  const orders = await Promise.all(sessions.flatMap(id => [
    submit(db, state, monthly.version, "same-device-key", today, id),
    submit(db, state, monthly.version, "same-device-key", today, id),
    submit(db, state, monthly.version, "reopened", today, id),
  ]));
  assert.equal(orders.filter(row => row.created).length, sessions.length);
  assert.equal(new Set(orders.map(row => row.application.id)).size, sessions.length);
  const longer = applyTariffToSessionState(state, state.selectedTariffId!, 180);
  const prepaid = await quote(db, longer);
  assert.equal(prepaid.total, 4500);
  assert.equal(monthly.total, 850);
  await assert.rejects(submit(db, longer, monthly.version, "stale-after-edit"), conflict);
  assert.equal(await count(db), 3);
});

test("a catalogue publication between revalidation and persistence cannot save a stale price", async () => {
  const db = createApiTestDb(), state = await fixture(db);
  const first = await quote(db, state);
  const sessionId = "at-publication", owner = "checkout";
  await db.prepare("INSERT INTO sessions VALUES(?,?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)").bind(sessionId, "demo", JSON.stringify(state)).run();
  await db.prepare("INSERT INTO session_write_leases VALUES(?,?,unixepoch()+180)").bind(sessionId, owner).run();
  const race = Object.create(db) as D1Database;
  race.batch = async statements => {
    await db.prepare("UPDATE tariffs SET raw_json=json_set(raw_json, '$.payments_rub.days_30', 900) WHERE id='spb-t100'").run();
    return db.batch(statements);
  };
  await assert.rejects(submitApplication(race, { ...customer, state, sessionId, leaseOwner: owner,
    idempotencyKey: "confirmed", expectedQuoteVersion: first.version }, today), conflict);
  assert.equal(await count(db), 0);
  const refreshed = await quote(db, state);
  assert.equal(refreshed.total, 900);
  const accepted = await submit(db, state, refreshed.version, "new-confirmation", today, sessionId);
  assert.equal(accepted.application.total_payment_rub, 900);
});

test("a promo expires for new submissions, while an accepted receipt remains replayable", async () => {
  const db = createApiTestDb();
  await db.prepare("UPDATE addresses SET promo_eligibility='demo_eligible' WHERE id='address-01'").run();
  await db.prepare(`UPDATE tariffs SET raw_json=json_set(raw_json,
    '$.promotion.duration_months', 4, '$.promotion.after_promo_price_rub', 850,
    '$.promotion.new_subscriber_required', json('false')) WHERE id='spb-promo-100'`).run();
  const promo = applyTariffToSessionState(await fixture(db), "spb-promo-100", 30);
  const q = await quote(db, promo, "2026-11-30");
  assert.equal(q.total, 1300);
  const accepted = await submit(db, promo, q.version, "on-last-day", "2026-11-30");
  const replay = await submit(db, promo, q.version, "on-last-day", "2026-12-01");
  assert.equal(replay.application.id, accepted.application.id);
  await assert.rejects(submit(db, promo, q.version, "another", "2026-12-01", "second-consumer"), conflict);
  assert.equal(await count(db), 1);
  // Even before expiry an absent or invalid minimum commitment cannot be sold.
  await db.prepare("UPDATE tariffs SET raw_json=json_remove(raw_json,'$.promotion.duration_months') WHERE id='spb-promo-100'").run();
  assert.equal((await prepareApplication(db, promo, "2026-11-30")).ready, false);
});

test("a terminal can be bought or rented only while that acquisition mode is offered", async () => {
  const db = createApiTestDb();
  const addr = { locality: "Санкт-Петербург", street: "Демо-улица", house: "20", building: "1" };
  const resolved = await resolveAddress(db, addr);
  const state = applyTariffToSessionState(applyAddressToSessionState(createInitialSessionState(), addr, resolved), "spb-t250");
  state.selectedEquipmentIds = ["eltex-ntu-1l"];
  const rent: SessionState = { ...state, ontMode: "rent" }, buy: SessionState = { ...state, ontMode: "buy" };
  const rented = await quote(db, rent), purchased = await quote(db, buy);
  assert.equal(rented.total, 950);
  assert.equal(purchased.total, 2650);
  await assert.rejects(submit(db, buy, rented.version, "wrong-mode"), conflict);
  await db.prepare("UPDATE routers SET raw_json=json_set(raw_json,'$.offer.type','purchase') WHERE id='eltex-ntu-1l'").run();
  await assert.rejects(submit(db, rent, rented.version, "retired-rental"), conflict);
  assert.equal((await prepareApplication(db, buy, today)).ready, true);
  assert.equal(await count(db), 0);
});

test("an original receipt from the previous contract format can still be replayed by its request key", async () => {
  const db = createApiTestDb(), state = await fixture(db);
  const current = await quote(db, state);
  const { application } = await submit(db, state, current.version, "old-checkout");
  const legacy = structuredClone(application.snapshot);
  delete legacy.tariff.services;
  const originalJson = JSON.stringify(legacy);
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(originalJson));
  const originalVersion = Buffer.from(bytes).toString("hex");
  await db.prepare("UPDATE applications SET snapshot_json=? WHERE id=?").bind(originalJson, application.id).run();
  const result = await submit(db, state, originalVersion, "old-checkout", tomorrow);
  assert.equal(result.application.id, application.id);
  assert.equal(result.created, false);
  assert.equal(await count(db), 1);
});
