const { test, before } = require("node:test");
const assert = require("node:assert/strict");

const model = "qwen/qwen3.8-max:free";
const path = "https://gateway.example/api/demo-ai/";
const env = { XKIRO_API_KEY: "example-test-secret" };
const state = { home: null, router: null, usage: null, offer: null, equipment: "keep" };
let handleConsultation, words, encodeTerms;
before(async () => {
  ({ handleConsultation } = await import("../delivery/cloud/gateway.mjs"));
  ({ words, encodeTerms } = await import("../delivery/cloud/lexicon.mjs"));
});

function post(value, headers = {}) {
  return new Request(path + "interpret", {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(value),
  });
}

function completion(value, overrides = {}) {
  return Response.json({ model, choices: [{ finish_reason: "stop", message: { content: JSON.stringify(value) }, ...overrides }] });
}

test("status describes configuration without an upstream call or exposing credentials", async () => {
  for (const [configuration, enabled] of [[{}, false], [{ XKIRO_API_KEY: "  " }, false], [env, true]]) {
    const res = await handleConsultation(new Request(path + "status"), configuration, () => assert.fail());
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await res.json(), { enabled, model });
  }
});

test("fixed free text endpoint receives a server-built message with context and no visitor headers", async () => {
  const message = "не смотрю кино , провожу занятия онлайн";
  const request = post({
    terms: encodeTerms(message), state: { ...state, home: "known", router: "C64", offer: "H1000" }, focus: "usage",
  }, { Cookie: "session=private", "X-Forwarded-For": "192.0.2.1" });
  let calls = 0;
  let observed;
  const res = await handleConsultation(request, env, async (url, opts) => {
    calls++;
    observed = { url, opts, payload: JSON.parse(opts.body) };
    return completion({ label: "WORK", clarification: null });
  });
  assert.equal(calls, 1);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { label: "WORK", clarification: null, model });
  const { url, opts, payload } = observed;
  assert.equal(url, "https://api.xkiro.com/v1/chat/completions");
  assert.equal(opts.redirect, "error");
  assert.ok(opts.signal instanceof AbortSignal);
  assert.deepEqual(Object.keys(opts.headers).sort(), ["Authorization", "Content-Type"]);
  assert.equal(opts.headers.Authorization, "Bearer " + env.XKIRO_API_KEY);
  assert.equal(payload.model, model);
  assert.equal(payload.reasoning_effort, "none");
  assert.deepEqual(payload.response_format, { type: "json_object" });
  assert.ok(payload.max_tokens <= 256);
  for (const key of ["tools", "models", "plugins", "web_search_options"]) assert.equal(Object.hasOwn(payload, key), false);
  assert.deepEqual(payload.messages.map(m => m.role), ["system", "user"]);
  assert.deepEqual(JSON.parse(payload.messages[1].content), {
    message, context: { ...state, home: "known", router: "C64", offer: "H1000", previousTopic: "USAGE" },
  });
});

test("accepts 96 indices including index zero and all public product states", async () => {
  const catalog = require("../catalog.json");
  for (const [router, offer, usage] of Object.keys(catalog.routers).map((id, index) => [
    id, Object.keys(catalog.offers)[index % Object.keys(catalog.offers).length],
    Object.keys(catalog.usages)[index % Object.keys(catalog.usages).length],
  ])) {
    const terms = Array(96).fill(words.indexOf("роутер"));
    terms[0] = 0;
    const res = await handleConsultation(post({ terms, state: { ...state, router, offer, usage } }), env,
      () => completion({ label: "ROUTER", clarification: null }));
    assert.equal(res.status, 200);
  }
});

test("invalid terms, fixture addresses, unknown fields and visitor text stop before inference", async () => {
  const terms = encodeTerms("подскажите роутер");
  const valid = { state, terms };
  const invalid = [
    null, [], "message", { terms }, { ...valid, text: "контакт посетителя" },
    ...[[], [words.length], [-1], [0.1], [true], ["123"], Array(97).fill(5), [0, 1, 2]].map(list => ({ state, terms: list })),
    ...[null, [], { ...state, modem: null }, { ...state, home: "H2" }, { ...state, home: "улица Тестовая" },
      { ...state, router: "мой серийный номер" }, { ...state, usage: 1 }, { ...state, equipment: false },
      { ...state, offer: "__proto__" }].map(item => ({ terms, state: item })),
    { ...valid, focus: "любой текст" }, { ...valid, focus: "toString" }, { ...valid, focus: null },
  ];
  let requests = 0;
  for (const value of invalid) {
    const res = await handleConsultation(post(value), env, () => { requests++; });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: "invalid_input" });
  }
  assert.equal(requests, 0);
});

test("rejects an oversized or malformed payload and unsupported methods or routes", async () => {
  const never = () => assert.fail("unexpected upstream request");
  const valid = { state, terms: encodeTerms("цена") };
  const cases = [
    [post({ ...valid, padded: "x".repeat(4096) }), 400],
    [new Request(path + "interpret", { method: "POST", headers: { "Content-Type": "application/json" }, body: "[" }), 400],
    [post(valid, { "Content-Type": "text/plain" }), 415],
    [new Request(path + "interpret"), 405],
    [new Request(path + "status", { method: "POST" }), 405],
    [new Request(path + "else"), 404],
  ];
  for (const [request, expected] of cases) {
    assert.equal((await handleConsultation(request, env, never)).status, expected);
  }
  assert.equal((await handleConsultation(post(valid), {}, never)).status, 503);
});

test("ignores private provider details, truncated/malformed responses and unsupported labels", async () => {
  const routes = [
    [() => Promise.reject(new Error("sensitive detail")), 503],
    [() => new Response("sensitive detail", {status: 429}), 429],
    [() => new Response("sensitive detail", {status: 401}), 503],
    [() => new Response("x".repeat(17000)), 503],
    [() => Response.json({ model: "another-model", choices: [{ finish_reason: "stop",
      message: {content: '{"label":"WORK","clarification":null}'} }] }), 503],
    [() => completion({ label: "toString", clarification: null }), 503],
    [() => completion({ label: "PRICE", clarification: "router" }), 503],
    [() => completion({ label: "PRICE", clarification: null, text: "sensitive detail" }), 503],
    [() => completion({ label: "PRICE", clarification: null }, { finish_reason: "length" }), 503],
    [() => completion(null, { message: { reasoning: '{"label":"PRICE","clarification":null}' } }), 503],
  ];
  for (const [upstream, expected] of routes) {
    let calls = 0;
    const res = await handleConsultation(post({ state, terms: encodeTerms("цена") }), env, () => { calls++; return upstream(); });
    assert.equal(calls, 1);
    assert.equal(res.status, expected);
    assert.deepEqual(await res.json(), { error: "unavailable" });
  }
});

test("only the router or coverage label can return its matching clarification", async () => {
  for (const [label, clarification] of [["COVERAGE", "home"], ["ROUTER", "router"], ["UNKNOWN", null]]) {
    const res = await handleConsultation(post({ state, terms: encodeTerms("подскажите пожалуйста") }), env,
      () => completion({ label, clarification }));
    assert.deepEqual(await res.json(), { label, clarification, model });
  }
});
