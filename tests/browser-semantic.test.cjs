const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = name => readFileSync(path.join(__dirname, "..", "delivery", "browser", name), "utf8");

test("long Russian questions retain both BERT boundary tokens", () => {
  const scope = {
    URL, importScripts() {}, ort: {env: {wasm: {}}},
    fetch: () => new Promise(() => {}), self: {location: {href: "https://local.invalid/"}}
  };
  vm.runInNewContext(source("semantic/encoder-worker.js"), scope);
  const vocab = {"[UNK]": 1, "[CLS]": 2, "[SEP]": 3, "[MASK]": 4, "дом": 20};
  const ids = Array.from(scope.tokenIds("дом ".repeat(100), vocab));
  assert.deepEqual(ids, [2, ...Array(62).fill(20), 3]);
  assert.deepEqual(Array.from(scope.tokenIds("дом [MASK] дом", vocab)), [2, 20, 4, 20, 3]);
});

test("metered connections only warm weights already saved for offline use", async () => {
  for (const [connection, cached, expected] of [
    [{effectiveType: "4g", saveData: false}, false, true],
    [{effectiveType: "3g", saveData: false}, false, false],
    [{effectiveType: "4g", saveData: true}, false, false],
    [{effectiveType: "3g", saveData: true}, true, true]
  ]) {
    const workers = [];
    const caches = {match: async () => cached};
    const scope = {self: {navigator: {connection}, caches}, importScripts() {}, caches,
      Worker: class {constructor(url) {workers.push(url);}}};
    vm.runInNewContext(source("worker.js"), scope);
    await scope.warmHelpSearch();
    await scope.warmHelpSearch();
    assert.deepEqual(workers, expected ? ["/runtime/semantic/encoder-worker.js"] : []);
  }
});

test("encoder signals ready only after its first inference finishes", async () => {
  const events = [];
  let finishInference;
  let started;
  const inferenceStarted = new Promise(resolve => { started = resolve; });
  const session = {run: () => {
    started();
    return new Promise(resolve => { finishInference = resolve; });
  }};
  const head = {classes: ["wifi-placement", "NONE"], coef: [[1], [0]], intercept: [0, 0], minimum: 0, margin: 0.1};
  const dictionary = {"[CLS]": 1, "[SEP]": 2, "[UNK]": 3};
  const scope = {
    URL, importScripts() {},
    self: {location: {href: "https://local.invalid/"}, postMessage: event => events.push(event)},
    fetch: async url => ({ok: true, arrayBuffer: async () => new ArrayBuffer(1),
      json: async () => url.pathname.endsWith("head.json") ? head : dictionary}),
    ort: {env: {wasm: {}}, Tensor: class {}, InferenceSession: {create: async () => session}}
  };
  vm.runInNewContext(source("semantic/encoder-worker.js"), scope);
  await inferenceStarted;
  assert.equal(events.length, 0);
  finishInference({last_hidden_state: {data: Float32Array.of(1)}});
  await vm.runInNewContext("ready", scope);
  assert.equal(events.length, 1);
  assert.equal(events[0].ready, true);
});

test("first eligible query can wait for warmup; warm and failed workers have bounded fallbacks", async () => {
  const timers = new Set();
  let worker;
  const scope = {
    importScripts() {}, self: {navigator: {}},
    setTimeout: (fn, ms) => { const timer = {fn, ms}; timers.add(timer); return timer; },
    clearTimeout: timer => timers.delete(timer),
    Worker: class {
      constructor() { worker = this; this.sent = []; }
      postMessage(msg) { this.sent.push(msg); }
      terminate() {}
    }
  };
  vm.runInNewContext(source("worker.js"), scope);
  await scope.warmHelpSearch();
  const ask = (id, eligible = true) => scope.paperFor(
    {id, method: "POST", path: "/api/message", payload: JSON.stringify({text: "Вопрос"})},
    {needsHelpSearch: () => eligible});
  assert.equal(ask(0, false), null);
  assert.equal(worker.sent.length, 0);
  const cold = ask(1);
  const [coldTimer] = timers;
  assert.ok(coldTimer.ms > 2200 && coldTimer.ms < 5000);
  coldTimer.fn();
  assert.equal(await cold, null);
  assert.equal(ask(2), null);
  worker.onmessage({data: {ready: true}});
  const warm = ask(3);
  const [warmTimer] = timers;
  assert.ok(warmTimer.ms > 0 && warmTimer.ms < 1000);
  worker.onmessage({data: {id: 1, paper: "stale"}});
  assert.equal(timers.size, 1);
  worker.onmessage({data: {id: 3, paper: "wifi-placement"}});
  assert.equal(await warm, "wifi-placement");
  assert.equal(timers.size, 0);
  const pending = ask(4);
  worker.onerror();
  assert.equal(await pending, null);
  assert.equal(ask(5), null);
});
