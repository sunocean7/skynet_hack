/* Optional local help routing. All assets use the same origin as the guest's tab. */
"use strict";

importScripts("ort.wasm.min.js");
const assetBase = new URL("./", self.location.href);
ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
ort.env.wasm.wasmPaths = assetBase.href;

async function asset(name) {
  const response = await fetch(new URL(name, assetBase));
  if (!response.ok) throw new Error("Missing semantic search asset");
  return response;
}

async function load() {
  const [first, second, dictionary, head] = await Promise.all([
    asset("model-0.bin").then(r => r.arrayBuffer()), asset("model-1.bin").then(r => r.arrayBuffer()),
    asset("vocab.json").then(r => r.json()), asset("head.json").then(r => r.json())
  ]);
  const model = new Uint8Array(first.byteLength + second.byteLength);
  model.set(new Uint8Array(first));
  model.set(new Uint8Array(second), first.byteLength);
  const session = await ort.InferenceSession.create(model, {executionProviders: ["wasm"]});
  const resources = {session, dictionary, head};
  // The first run initializes WASM kernels. Creating the session alone does not.
  await classify("Проверка готовности поиска.", resources);
  return resources;
}

// This model uses case-sensitive BERT WordPiece. Separating punctuation keeps C54, 2.4 and Wi-Fi readable.
function tokenIds(text, dictionary) {
  const cleaned = text.replace(/[\t\n\r]/g, " ").replace(/[\p{Cc}\p{Cf}\uFFFD]/gu, "");
  const split = cleaned.split(/(\[(?:PAD|UNK|CLS|SEP|MASK)\])/g).flatMap((part, i) =>
    i % 2 ? [part] : part.replace(/([!-/:-@\[-`{-~\p{P}\p{Script=Han}])/gu, " $1 ").trim().split(/\s+/u));
  const ids = [dictionary["[CLS]"]];
  for (const word of split) {
    if (!word) continue;
    const chars = Array.from(word);
    const wordIds = [];
    let start = 0;
    while (start < chars.length && chars.length <= 100) {
      let end = chars.length, found;
      for (; end > start; end--) {
        const piece = (start ? "##" : "") + chars.slice(start, end).join("");
        if (Object.hasOwn(dictionary, piece)) { found = dictionary[piece]; break; }
      }
      if (found === undefined) break;
      wordIds.push(found);
      start = end;
    }
    ids.push(...(start === chars.length ? wordIds : [dictionary["[UNK]"]]));
    if (ids.length >= 63) break;
  }
  return [...ids.slice(0,63), dictionary["[SEP]"]];
}

async function classify(text, {session, dictionary, head}) {
  const ids = tokenIds(text, dictionary);
  const shape = [1, ids.length];
  const tensor = values => new ort.Tensor("int64", BigInt64Array.from(values, BigInt), shape);
  const outputs = await session.run({
    input_ids: tensor(ids), attention_mask: tensor(ids.map(() => 1)), token_type_ids: tensor(ids.map(() => 0))
  });
  const vector = outputs.last_hidden_state.data.subarray(0, head.coef[0].length);
  const length = Math.hypot(...vector);
  const scores = head.coef.map((weights, i) =>
    [head.intercept[i] + weights.reduce((sum, weight, j) => sum + weight * vector[j], 0) / length, head.classes[i]]);
  scores.sort((a, b) => b[0] - a[0]);
  const [score, paper] = scores[0];
  return paper !== "NONE" && score >= head.minimum && score - scores[1][0] >= head.margin ? paper : null;
}

const ready = load();
ready.then(() => self.postMessage({ready: true}), () => self.postMessage({ready: false}));
self.onmessage = async ({data}) => {
  try { self.postMessage({id: data.id, paper: await classify(data.text, await ready)}); }
  catch { self.postMessage({id: data.id, paper: null}); }
};
