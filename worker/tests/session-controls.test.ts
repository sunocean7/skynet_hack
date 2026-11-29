import assert from "node:assert/strict";
import test from "node:test";
import { handleApiRequest } from "../src/routes/api.ts";
import {
  createInitialSessionState,
  applyAddressToSessionState,
  applyTariffToSessionState,
  prepareApplication,
} from "../src/domain/applications.ts";
import { resolveAddress } from "../src/domain/address.ts";
import type { Env, SessionState } from "../src/types.ts";
import { createApiTestDb } from "./sqlite-d1.ts";
import { takeQuota } from "../src/routes/quota.ts";

const envForTest = (): Env => ({
  DB: createApiTestDb(),
  ADMIN_TOKEN: "fixture-staff",
  DEMO_DATE_OVERRIDE: "2026-11-28",
});
const staffHeaders = { Authorization: "Bearer fixture-staff" };
async function post(env: Env, route: string, data: unknown, token = "") {
  return handleApiRequest(
    new Request("https://example.test/api/" + route, {
      method: "POST",
      headers: { "X-Session-Token": token, "Content-Type": "application/json" },
      body: JSON.stringify(data),
    }),
    env,
  );
}
async function open(env: Env) {
  const res = await post(env, "session", {});
  assert.equal(res.status, 201);
  return (await res.json()) as { sessionId: string; sessionToken: string };
}
async function installAddress(env: Env, id: string, house: string) {
  const input = {
    locality: "Санкт-Петербург",
    street: "Демо-улица",
    house,
    property_type: "apartment" as const,
  };
  const resolution = await resolveAddress(env.DB, input);
  const state = applyAddressToSessionState(
    createInitialSessionState(),
    input,
    resolution,
  );
  await setState(env, id, state);
  return state;
}
async function setState(env: Env, id: string, state: SessionState) {
  await env.DB.prepare("UPDATE sessions SET state_json=? WHERE id=?")
    .bind(JSON.stringify(state), id)
    .run();
}

test("Readiness requires the zones used by tariffs and covered addresses", async () => {
  for (const sql of [
    "DELETE FROM zones",
    "DELETE FROM zones WHERE id='spb-apartment'",
    "UPDATE addresses SET zone_id=NULL WHERE coverage_status='demo_confirmed'",
  ]) {
    const env = envForTest();
    const health = () => handleApiRequest(new Request("https://example.test/api/health"), env);
    assert.equal((await health()).status, 200);
    await env.DB.prepare(sql).run();
    const response = await health();
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { ok: false });
  }
});

test("Health and operator access hide internals, receipts exclude contacts, repeated handoff creates one job", async () => {
  const env = envForTest();
  const get = (route: string, headers: Record<string, string> = {}) =>
    handleApiRequest(
      new Request("https://example.test/api/" + route, { headers }),
      env,
    );
  const health = await get("health");
  assert.deepEqual(await health.json(), { ok: true });
  assert.equal((await get("operator/tickets")).status, 401);
  assert.equal((await get("metrics")).status, 401);
  const { sessionId, sessionToken } = await open(env);
  const state = await installAddress(env, sessionId, "99");
  assert.equal(state.resolvedAddress?.coverageStatus, "unknown");
  const body = {
    sessionId,
    idempotencyKey: "coverage-1",
    consent: true,
    addressText: "Санкт-Петербург, Демо-улица, дом 99",
    customerName: "Тестовый Абонент",
    customerPhone: "+70000000000",
  };
  assert.equal(
    (await post(env, "coverage-requests", body, "another-token")).status,
    403,
  );
  assert.equal(
    (
      await post(
        env,
        "coverage-requests",
        { ...body, consent: false },
        sessionToken,
      )
    ).status,
    400,
  );
  const c1 = await post(env, "coverage-requests", body, sessionToken);
  assert.equal(c1.status, 201);
  const c = (await c1.json()) as {
    coverageRequest: { id: string; status: string };
  };
  assert.deepEqual(Object.keys(c.coverageRequest).sort(), ["id", "status"]);
  assert.equal(
    (await post(env, "coverage-requests", body, sessionToken)).status,
    200,
  );
  const live = await env.DB.prepare(
    "SELECT state_json FROM sessions WHERE id=?",
  )
    .bind(sessionId)
    .first<{ state_json: string }>();
  const working = JSON.parse(live!.state_json) as SessionState;
  working.needs.monthlyBudgetRub = 1000;
  working.needs.largeDownloads = true;
  working.needs.simultaneousCallsCount = 3;
  await setState(env, sessionId, working);
  const h = await post(env, "handoff", { sessionId }, sessionToken);
  const h2 = await post(env, "handoff", { sessionId }, sessionToken);
  const first = (await h.json()) as { ticket: { id: string } };
  const second = (await h2.json()) as { ticket: { id: string } };
  assert.equal(first.ticket.id, second.ticket.id);
  const summary = (
    first as typeof first & { summary: { needs: Record<string, unknown> } }
  ).summary;
  assert.equal(summary.needs.monthlyBudgetRub, 1000);
  assert.equal(summary.needs.largeDownloads, true);
  assert.equal(summary.needs.simultaneousCallsCount, 3);
  const list = await get("operator/tickets", staffHeaders);
  const value = (await list.json()) as {
    tickets: Array<{ id: string; kind: string; summary: { address: string } }>;
  };
  assert.equal(value.tickets.length, 2);
  assert.equal(
    value.tickets.find((t) => t.kind === "coverage")?.id,
    c.coverageRequest.id,
  );
  assert.equal(
    value.tickets.find((t) => t.kind === "coverage")?.summary.address,
    body.addressText,
  );
  assert.ok(!JSON.stringify(value).includes(body.customerName));
  assert.ok(!JSON.stringify(value).includes(body.customerPhone));
  assert.ok(!JSON.stringify(value).includes(sessionToken));
});

test("Session-scoped quote, explicit consent, stale price and receipt isolation use real SQLite constraints", async () => {
  const env = envForTest();
  const sessions = [await open(env), await open(env)];
  const form = {
    idempotencyKey: "same-browser-id",
    customerName: "Демо Абонент",
    customerPhone: "+70000000000",
    consent: true,
  };
  const ids = new Set<string>();
  for (const { sessionId, sessionToken } of sessions) {
    const withAddress = await installAddress(env, sessionId, "10");
    const state = applyTariffToSessionState(withAddress, "spb-t100", 30);
    await setState(env, sessionId, state);
    const quote = await prepareApplication(env.DB, state, "2026-11-28");
    assert.ok(quote.ready && quote.quoteVersion);
    const body = { ...form, sessionId, quoteVersion: quote.quoteVersion };
    assert.equal(
      (
        await post(
          env,
          "applications",
          { ...body, consent: false },
          sessionToken,
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await post(
          env,
          "applications",
          { ...body, quoteVersion: "previous" },
          sessionToken,
        )
      ).status,
      409,
    );
    const first = await post(env, "applications", body, sessionToken);
    assert.equal(first.status, 201);
    const receipt = (await first.json()) as { application: { id: string } };
    assert.deepEqual(Object.keys(receipt.application).sort(), ["id", "status"]);
    const repeat = await post(env, "applications", body, sessionToken);
    assert.equal(repeat.status, 200);
    const repeated = (await repeat.json()) as { application: { id: string } };
    assert.equal(receipt.application.id, repeated.application.id);
    ids.add(receipt.application.id);
  }
  assert.equal(ids.size, 2);
});

test("Session write lease fences concurrent changes, requests are bounded and private transcripts remain empty", async () => {
  const env = envForTest();
  const { sessionId, sessionToken } = await open(env);
  await env.DB.prepare(
    "INSERT INTO session_write_leases VALUES(?, 'another-turn',unixepoch()+90)",
  )
    .bind(sessionId)
    .run();
  assert.equal(
    (await post(env, "handoff", { sessionId }, sessionToken)).status,
    409,
  );
  await env.DB.prepare("DELETE FROM session_write_leases WHERE session_id=?")
    .bind(sessionId)
    .run();
  const message = "Нужен тариф. Телефон из учебного примера +70000000000";
  assert.equal(
    (await post(env, "chat", { sessionId, message }, sessionToken)).status,
    200,
  );
  const transcript = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM messages",
  ).first<{ count: number }>();
  assert.equal(transcript?.count, 0);
  const s = await post(env, "session", { sessionId }, sessionToken);
  const resumed = (await s.json()) as {
    state: SessionState;
    messages: unknown[];
  };
  assert.deepEqual(resumed.messages, []);
  assert.ok(!JSON.stringify(resumed.state).includes("70000000000"));
  assert.equal(
    (
      await post(
        env,
        "chat",
        { sessionId, message: "а".repeat(33000) },
        sessionToken,
      )
    ).status,
    413,
  );
  assert.ok(await takeQuota(env.DB, "fixture", 60, 1));
  assert.equal(await takeQuota(env.DB, "fixture", 60, 1), false);
});

test("Receipt, chat marker and funnel roll back together if a write fails, then a retry creates one order", async () => {
  for (const kind of ["applications", "coverage-requests"] as const) {
    const env = envForTest();
    const { sessionId, sessionToken } = await open(env);
    const application = kind === "applications";
    const table = application ? "applications" : "coverage_requests";
    const marker = application ? "$.lastApplicationId" : "$.lastCoverageRequestId";
    const stage = application ? "application_submitted" : "coverage_requested";
    const address = await installAddress(env, sessionId, application ? "10" : "99");
    const state = application ? applyTariffToSessionState(address, "spb-t100", 30) : address;
    await setState(env, sessionId, state);
    const body = {
      sessionId, consent: true, idempotencyKey: "retry-after-interruption",
      customerName: "Тестовый Абонент", customerPhone: "+70000000000",
      quoteVersion: (await prepareApplication(env.DB, state, "2026-11-28")).quoteVersion,
      addressText: "Санкт-Петербург, Демо-улица, дом 99",
    };
    const progress = () => env.DB.prepare(`SELECT
      (SELECT count(*) FROM ${table} WHERE session_id=?) AS receipts,
      json_extract(state_json,?) AS marker,
      (SELECT count(*) FROM funnel_stages WHERE session_id=? AND stage=?) AS metrics
      FROM sessions WHERE id=?`).bind(sessionId, marker, sessionId, stage, sessionId)
      .first<{ receipts: number; marker: string | null; metrics: number }>();

    // Inject a failure in the last statement of the transaction.
    await env.DB.prepare("CREATE TRIGGER disk_failure BEFORE INSERT ON funnel_stages BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END").run();
    assert.equal((await post(env, kind, body, sessionToken)).status, 500);
    assert.deepEqual({ ...(await progress()) }, { receipts: 0, marker: null, metrics: 0 });
    await env.DB.prepare("DROP TRIGGER disk_failure").run();

    const attempts = await Promise.all([
      post(env, kind, body, sessionToken), post(env, kind, body, sessionToken),
    ]);
    const accepted = attempts.find(response => response.status === 201);
    assert.ok(accepted, "one submission must succeed");
    assert.ok(attempts.every(response => [200, 201, 409].includes(response.status)));
    const receipt = await accepted.json() as { application?: { id: string }; coverageRequest?: { id: string } };
    const id = (receipt.application ?? receipt.coverageRequest)!.id;
    assert.equal((await post(env, kind, body, sessionToken)).status, 200);
    assert.deepEqual({ ...(await progress()) }, { receipts: 1, marker: id, metrics: 1 });
  }
});

test("A request that loses its write lease cannot create an order or replace an operator summary", async () => {
  const env = envForTest();
  const { sessionId, sessionToken } = await open(env);
  await installAddress(env, sessionId, "10");
  assert.equal((await post(env, "handoff", { sessionId }, sessionToken)).status, 200);
  const savedSummary = () => env.DB.prepare("SELECT summary_json FROM operator_tickets WHERE session_id=?")
    .bind(sessionId).first("summary_json");
  const initialSummary = await savedSummary();
  await env.DB.prepare(`CREATE TRIGGER lose_lease AFTER INSERT ON session_write_leases BEGIN
    UPDATE session_write_leases SET expires_at=unixepoch()-1 WHERE session_id=NEW.session_id; END`).run();
  for (const route of ["applications", "coverage-requests", "handoff"]) {
    const address = await installAddress(env, sessionId, route === "applications" ? "10" : "99");
    const state = applyTariffToSessionState(address, "spb-t100", 30);
    await setState(env, sessionId, state);
    const response = await post(env, route, {
      sessionId, consent: true, idempotencyKey: "obsolete-session-lock",
      customerName: "Тестовый Абонент", customerPhone: "+70000000000",
      quoteVersion: (await prepareApplication(env.DB, state, "2026-11-28")).quoteVersion,
      addressText: "Санкт-Петербург, Демо-улица, дом 99",
    }, sessionToken);
    assert.equal(response.status, 409, route);
  }
  assert.equal(await env.DB.prepare(`SELECT (SELECT count(*) FROM applications) +
    (SELECT count(*) FROM coverage_requests) AS total`).first("total"), 0);
  assert.equal(await savedSummary(), initialSummary);
});

test("Retrying equipment selection preserves the quote; older cards without a target still toggle", async () => {
  const env = envForTest();
  const { sessionId, sessionToken } = await open(env);
  const state = applyTariffToSessionState(await installAddress(env, sessionId, "10"), "spb-t100", 30);
  await setState(env, sessionId, state);
  const equipmentId = "cudy-wr3000";
  const select = async (selected?: boolean) => {
    const response = await post(env, "chat", {
      sessionId, clientAction: { type: "toggle_equipment", equipmentId, selected },
    }, sessionToken);
    assert.equal(response.status, 200);
    const { state: next } = await response.json() as { state: SessionState };
    return { ids: next.selectedEquipmentIds, quote: (await prepareApplication(env.DB, next, "2026-11-28")).quoteVersion };
  };
  const add = await select(true);
  assert.deepEqual(add.ids, [equipmentId]);
  assert.deepEqual(await select(true), add);
  const remove = await select(false);
  assert.deepEqual(remove.ids, []);
  assert.notEqual(remove.quote, add.quote);
  assert.deepEqual(await select(false), remove);
  assert.deepEqual(await select(), add);
  assert.deepEqual(await select(), remove);
  assert.equal((await post(env, "chat", {
    sessionId, clientAction: { type: "toggle_equipment", equipmentId, selected: "false" },
  }, sessionToken)).status, 400);
});

test("A failed chat write leaves its original context and a retry advances it exactly once", async () => {
  const env = envForTest();
  const { sessionId, sessionToken } = await open(env);
  const body = { sessionId, message: "Санкт-Петербург, Демо-улица, дом 10" };
  const saved = () => env.DB.prepare("SELECT state_json FROM sessions WHERE id=?").bind(sessionId).first<string>("state_json");
  const original = await saved();
  await env.DB.prepare("CREATE TRIGGER metric_failure BEFORE INSERT ON funnel_stages BEGIN SELECT RAISE(ABORT, 'test error'); END").run();
  assert.equal((await post(env, "chat", body, sessionToken)).status, 500);
  assert.equal(await saved(), original);
  await env.DB.prepare("DROP TRIGGER metric_failure").run();
  await env.DB.prepare(`CREATE TRIGGER lose_chat_lease AFTER INSERT ON session_write_leases BEGIN
    UPDATE session_write_leases SET expires_at=unixepoch()-1 WHERE session_id=NEW.session_id; END`).run();
  assert.equal((await post(env, "chat", body, sessionToken)).status, 409);
  assert.equal(await saved(), original);
  const engaged = () => env.DB.prepare("SELECT count(*) AS n FROM funnel_stages WHERE session_id=? AND stage='engaged'").bind(sessionId).first("n");
  assert.equal(await engaged(), 0);
  await env.DB.prepare("DROP TRIGGER lose_chat_lease").run();

  const turn = await post(env, "chat", body, sessionToken);
  assert.equal(turn.status, 200);
  const { state } = await turn.json() as { state: SessionState };
  assert.equal(state.resolvedAddress?.coverageStatus, "demo_confirmed");
  assert.equal(await engaged(), 1);
  const resumed = await post(env, "session", { sessionId }, sessionToken);
  assert.ok(!(await resumed.text()).includes("chatWriteId"));
});

test("A lost chat response is acknowledged once; a late retry keeps the other tab's current selection", async () => {
  const env = envForTest();
  const first = await open(env);
  const say = async (body: Record<string, unknown>, session = first) =>
    post(env, "chat", { sessionId: session.sessionId, ...body }, session.sessionToken);
  const address = { clientTurnId: crypto.randomUUID(), previousChatRevision: null,
    message: "Санкт-Петербург, улица Липовых Аллей, дом 10. Живу один, смотрю кино. Мой роутер Cudy WR3000." };
  const original = await (await say(address)).json() as { chatRevision: string };
  const selection = { clientTurnId: crypto.randomUUID(), previousChatRevision: original.chatRevision,
    clientAction: { type: "select_tariff", tariffId: "spb-t100", periodDays: 90 } };
  const chosen = await (await say(selection)).json() as { chatRevision: string };
  const stored = () => env.DB.prepare("SELECT state_json FROM sessions WHERE id=?").bind(first.sessionId).first<string>("state_json");
  const committed = await stored();
  assert.ok(committed && !committed.includes(address.message) && !committed.includes(selection.clientTurnId));
  const repeated = await (await say(selection)).json() as { chatRevision: string; recovery: string; state: SessionState };
  assert.equal(repeated.recovery, "applied");
  assert.equal(repeated.chatRevision, chosen.chatRevision);
  assert.equal(repeated.state.selectedPeriodDays, 90);
  assert.equal(await stored(), committed);
  assert.equal((await say({ ...selection, clientAction: { ...selection.clientAction, periodDays: 365 } })).status, 409);
  const newer = { ...selection, clientTurnId: crypto.randomUUID(), previousChatRevision: chosen.chatRevision,
    clientAction: { ...selection.clientAction, periodDays: 30 } };
  const updated = await (await say(newer)).json() as { chatRevision: string };
  const late = await (await say(selection)).json() as typeof repeated;
  assert.equal(late.recovery, "changed");
  assert.equal(late.chatRevision, updated.chatRevision);
  assert.equal(late.state.selectedPeriodDays, 30);
  const second = await open(env);
  const isolated = await (await say(address, second)).json() as typeof repeated;
  assert.equal(isolated.recovery, undefined);
  assert.notEqual(isolated.chatRevision, original.chatRevision);
});

test("A receipt stays with its house and replaying an earlier order cannot attach it to the new house", async () => {
  for (const route of ["applications", "coverage-requests"] as const) {
    const application = route === "applications";
    const env = envForTest();
    const { sessionId, sessionToken } = await open(env);
    const house = application ? "10" : "99";
    const address = await installAddress(env, sessionId, house);
    const state = application ? applyTariffToSessionState(address, "spb-t100", 30) : address;
    await setState(env, sessionId, state);
    const addressText = "Санкт-Петербург, Демо-улица, дом " + house;
    const body = {
      sessionId, consent: true, idempotencyKey: "first-house", customerName: "Иван Пример",
      customerPhone: "+70000000000", addressText,
      quoteVersion: (await prepareApplication(env.DB, state, "2026-11-28")).quoteVersion,
    };
    const response = await post(env, route, body, sessionToken);
    assert.equal(response.status, 201);
    const receipt = await response.json() as { application?: { id: string }; coverageRequest?: { id: string } };
    const id = (receipt.application ?? receipt.coverageRequest)!.id;
    const say = async (message: string) => {
      const res = await post(env, "chat", { sessionId, message }, sessionToken);
      assert.equal(res.status, 200);
      return (await res.json() as { state: SessionState }).state;
    };
    const same = await say(addressText);
    assert.equal(same.lastApplicationId ?? same.lastCoverageRequestId, id);
    const changed = await say("Новый адрес: Санкт-Петербург, улица Липовых Аллей, дом 10");
    assert.equal(changed.resolvedAddress?.address?.id, "address-film-10");
    assert.equal(changed.lastApplicationId, null);
    assert.equal(changed.lastCoverageRequestId, null);
    assert.equal(changed.previousReceiptId, id);
    assert.equal((await post(env, route, body, sessionToken)).status, 200);
    assert.equal((await post(env, route, { ...body, customerName: "Другой Абонент" }, sessionToken)).status, 409);
    const resumed = await post(env, "session", { sessionId }, sessionToken);
    const savedState = (await resumed.json() as { state: SessionState }).state;
    assert.equal(savedState.lastApplicationId, null);
    assert.equal(savedState.lastCoverageRequestId, null);
    const table = application ? "applications" : "coverage_requests";
    assert.ok(await env.DB.prepare(`SELECT id FROM ${table} WHERE id=? AND session_id=?`).bind(id, sessionId).first());
  }
});
