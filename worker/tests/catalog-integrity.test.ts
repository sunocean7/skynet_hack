import assert from "node:assert/strict";
import test from "node:test";
import { createInitialSessionState, prepareApplication } from "../src/domain/applications.ts";
import { resolveAddress } from "../src/domain/address.ts";
import { isPromoExpired, validCatalogDate } from "../src/domain/date.ts";
import { publishedRubles } from "../src/domain/money.ts";
import { createApiTestDb } from "./sqlite-d1.ts";

test("An invalid catalogue update blocks checkout while a published zero is accepted", async () => {
  const db = createApiTestDb();
  const state = createInitialSessionState();
  state.addressInput = { locality: "Санкт-Петербург", street: "Липовых Аллей", house: "10" };
  state.resolvedAddress = await resolveAddress(db, state.addressInput);
  state.selectedTariffId = "spb-t100";
  state.selectedPeriodDays = 30;
  state.selectedEquipmentIds = ["cudy-wr3000"];
  for (const [item, field, id] of [["routers", "$.offer.price_rub", "cudy-wr3000"], ["tariffs", "$.payments_rub.days_30", "spb-t100"]] as const) {
    for (const value of [null, -1, 1.234, 0]) {
      await db.prepare("UPDATE " + item + " SET raw_json=json_set(raw_json, ?, ?) WHERE id=?").bind(field, value, id).run();
      const quote = await prepareApplication(db, state, "2026-11-29");
      assert.equal(quote.ready, value === 0, item + "/" + value);
      if (value !== 0) assert.equal(quote.quoteVersion, null);
    }
  }
  const free = await prepareApplication(db, state, "2026-11-29");
  assert.equal(free.snapshot?.totalDueNowRub, 0);
  assert.equal(free.snapshot?.tariff.connectionFeeRub, null);
});

test("Catalogue dates and prices preserve meaningful boundaries", () => {
  assert.equal(publishedRubles(0), 0);
  assert.equal(publishedRubles(199.99), 199.99);
  for (const bad of [NaN, Infinity, -2, 99.999, "850", undefined]) assert.equal(publishedRubles(bad), null);
  assert.equal(validCatalogDate("2026-02-30"), false);
  assert.equal(validCatalogDate("2028-02-29"), true);
  assert.equal(isPromoExpired("2026-11-30", "2026-11-30"), false);
  assert.equal(isPromoExpired("2026-11-30", "2026-12-01"), true);
});
