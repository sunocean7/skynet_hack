import assert from "node:assert/strict";
import test from "node:test";
import { handleApiRequest } from "../src/routes/api.ts";
import type { Env, SessionState } from "../src/types.ts";
import { createApiTestDb } from "./sqlite-d1.ts";

async function session() {
  const env: Env = { DB: createApiTestDb() };
  async function request(route: string, body: unknown, token = "") {
    const response = await handleApiRequest(new Request("https://fixture.test/api/" + route, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Session-Token": token },
      body: JSON.stringify(body),
    }), env);
    assert.ok(response.ok, "Unexpected HTTP status " + response.status);
    return response;
  }
  const { sessionId, sessionToken } = await (await request("session", {})).json() as {
    sessionId: string; sessionToken: string;
  };
  return {
    async say(message: string) {
      const res = await request("chat", { sessionId, message }, sessionToken);
      return (await res.json() as {state: SessionState}).state;
    },
    async resume() {
      const res = await request("session", { sessionId }, sessionToken);
      return (await res.json() as {state: SessionState}).state;
    },
    async persisted() {
      return env.DB.prepare("SELECT state_json FROM sessions WHERE id=?").bind(sessionId).first<string>("state_json");
    },
    async installLegacy(state: SessionState) {
      await env.DB.prepare("UPDATE sessions SET state_json=? WHERE id=?").bind(JSON.stringify(state), sessionId).run();
    },
  };
}

test("Возобновление диалога не заменяет неизвестный город одноимённой петербургской улицей", async () => {
  const person = await session();
  const first = await person.say("Город Тихореченск, Демо-улица, дом 10. Проверяю квартиру.");
  assert.notEqual(first.resolvedAddress?.coverageStatus, "demo_confirmed");
  const stored = await person.persisted();
  assert.ok(stored);
  assert.doesNotMatch(stored, /тихореченск/iu);
  const resumed = await person.resume();
  assert.notEqual(resumed.addressInput?.locality, "Санкт-Петербург");
  const corrected = await person.say("Уточнение: всё тот же дом 10, там квартира.");
  assert.notEqual(corrected.resolvedAddress?.coverageStatus, "demo_confirmed");
  assert.equal(corrected.resolvedAddress?.address, null);
  const newAddress = await person.say("Меняю адрес. Санкт-Петербург, Демо-улица, дом 10, квартира.");
  assert.equal(newAddress.resolvedAddress?.address?.id, "address-01");
});

test("Строение дома переживает возобновление и уточнение типа жилья", async () => {
  const person = await session();
  const first = await person.say("Санкт-Петербург, Демо-улица, дом 10, строение 6, квартира.");
  assert.notEqual(first.resolvedAddress?.coverageStatus, "demo_confirmed");
  const resumed = await person.resume();
  assert.match(resumed.addressInput?.building ?? "", /(?:стр|строение).*6/i);
  const updated = await person.say("Это точно квартира, живём вдвоём.");
  assert.notEqual(updated.resolvedAddress?.coverageStatus, "demo_confirmed");
  assert.equal(updated.resolvedAddress?.address, null);
});

test("К существующему названию улицы после возобновления можно добавить только номер дома", async () => {
  const person = await session();
  await person.say("Санкт-Петербург, улица Липовых Аллей, квартира.");
  const state = await person.resume();
  assert.equal(state.addressInput?.locality, "Санкт-Петербург");
  assert.equal(state.addressInput?.street, "улица Липовых Аллей");
  assert.notEqual(state.resolvedAddress?.coverageStatus, "demo_confirmed");
  const completed = await person.say("Дом 10.");
  assert.equal(completed.resolvedAddress?.address?.id, "address-film-10");
  assert.equal((await person.resume()).resolvedAddress?.coverageStatus, "demo_confirmed");
});

test("Для разных корпусов одного дома сохраняется необходимость уточнения корпуса", async () => {
  const person = await session();
  await person.say("Санкт-Петербург, Демо-улица, дом 20, квартира.");
  const state = await person.resume();
  assert.equal(state.resolvedAddress?.status, "ambiguous_building");
  assert.equal(state.addressInput?.building, null);
  const completed = await person.say("Нашёл в договоре: корпус 1.");
  assert.equal(completed.resolvedAddress?.address?.id, "address-02");
});

test("По неизвестному городу и улице сохраняется только безопасное состояние", async () => {
  const person = await session();
  await person.say("Город Студеногорск, улица Марципановая, дом 74, квартира.");
  await person.resume();
  const stored = await person.persisted();
  assert.ok(stored);
  assert.doesNotMatch(stored, /студеногорск|марципанов/iu);
});

test("Старую неподтверждённую запись с потерянной географией нельзя автоматически превратить в подтверждение", async () => {
  const person = await session();
  const state = await person.say("Город Белопрудск, Демо-улица, дом 10, квартира.");
  assert.notEqual(state.resolvedAddress?.coverageStatus, "demo_confirmed");
  // Previous deployments could store this apparent catalogue address even though coverage was unknown.
  state.addressInput = { locality: "Санкт-Петербург", street: "Демо-улица", house: "10", property_type: "apartment" };
  await person.installLegacy(state);
  const resumed = await person.resume();
  assert.notEqual(resumed.addressInput?.locality, "Санкт-Петербург");
  const next = await person.say("Там квартира, номер дома 10.");
  assert.notEqual(next.resolvedAddress?.coverageStatus, "demo_confirmed");
  const verified = await person.say("Новый адрес: город Санкт-Петербург, Демо-улица, дом 10, квартира.");
  assert.equal(verified.resolvedAddress?.address?.id, "address-01");
});
