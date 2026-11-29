import assert from "node:assert/strict";
import test from "node:test";
import { resolveAddress } from "../src/domain/address.ts";
import { evaluateTariffForAddress, getTariffById } from "../src/domain/tariffs.ts";
import { createApiTestDb } from "./sqlite-d1.ts";

test("a private-house offer needs a published installation price for the chosen period", async () => {
  const db = createApiTestDb();
  await db.prepare("UPDATE addresses SET coverage_status='demo_confirmed' WHERE id='address-05'").run();
  const resolution = await resolveAddress(db, {
    region:"Ленинградская область", locality:"Учебный посёлок", street:"Демо-улица",
    house:"1", property_type:"private_house",
  });
  assert.equal(resolution.coverageStatus, "demo_confirmed");
  const tariff = await getTariffById(db, "lo-country-250");
  assert.ok(tariff && resolution.zone);
  const plan = { tariff, resolution, periodDays: 90 as const, currentDateIso: "2026-11-29" };
  assert.equal(evaluateTariffForAddress({ ...plan, zone: resolution.zone }).canOrderDirectly, true);
  for (const fee of [{ days_30: 3000 }, null, -1]) {
    const offer = evaluateTariffForAddress({ ...plan, zone: { ...resolution.zone, connection_fee_rub: fee } });
    assert.equal(offer.canOrderDirectly, false);
  }
});
