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
