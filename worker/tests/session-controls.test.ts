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
