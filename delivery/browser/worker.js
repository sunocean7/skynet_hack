"use strict";
importScripts("/runtime/pyodide.js");
let queue = Promise.resolve();
let runtime;
let semanticWorker, semanticReady = false;
let pendingHint;
let firstHelpQuery = true;
const firstHelpTimeoutMs = 3200;
const warmHelpTimeoutMs = 650;

async function warmHelpSearch() {
  if (semanticWorker !== undefined) return;
  semanticWorker = null;
  try {
    const connection = self.navigator.connection;
    if (connection?.saveData || ["slow-2g", "2g", "3g"].includes(connection?.effectiveType)) {
      if (!self.caches || !await caches.match("/runtime/semantic/model-0.bin")) return;
    }
    semanticWorker = new Worker("/runtime/semantic/encoder-worker.js");
    semanticWorker.onmessage = ({data}) => {
      if ("ready" in data) {
        semanticReady = data.ready;
        if (!semanticReady) {
          if (pendingHint) pendingHint.finish(null);
          semanticWorker.terminate();
          semanticWorker = null;
        }
        return;
      }
      if (pendingHint && data.id === pendingHint.id) pendingHint.finish(data.paper);
    };
    semanticWorker.onerror = () => {
      semanticReady = false;
      if (pendingHint) pendingHint.finish(null);
      semanticWorker.terminate();
      semanticWorker = null;
    };
  } catch { semanticWorker = null; }
}

function paperFor(data, desk) {
  if (!semanticWorker || data.method !== "POST" || data.path !== "/api/message") return null;
  const {text} = JSON.parse(data.payload);
  if (typeof text !== "string" || !text || text.length > 350) return null;
  if (!desk.needsHelpSearch(text)) return null;
  // One eligible question may wait for startup; later turns keep using the
  // baseline immediately if the optional model is still downloading.
  if (!semanticReady && !firstHelpQuery) return null;
  const timeoutMs = firstHelpQuery ? firstHelpTimeoutMs : warmHelpTimeoutMs;
  firstHelpQuery = false;
  return new Promise(resolve => {
    const finish = paper => { clearTimeout(timer); pendingHint = null; resolve(paper); };
    const timer = setTimeout(() => finish(null), timeoutMs);
    pendingHint = {id: data.id, finish};
    try { semanticWorker.postMessage({id: data.id, text}); } catch { finish(null); }
  });
}

async function boot(saved) {
  const py = await loadPyodide({indexURL: "/runtime/", packages: ["sqlite3"]});
  const source = await fetch("/runtime/rules.zip");
  if (!source.ok) throw new Error("Не удалось загрузить справочник помощника.");
  py.unpackArchive(await source.arrayBuffer(), "zip", {extractDir: "/app"});
  py.runPython("import sys; sys.path.insert(0, '/app'); from browser_runtime import needs_help_search, open_session, respond");
  py.globals.get("open_session")(saved);
  return {respond: py.globals.get("respond"), needsHelpSearch: py.globals.get("needs_help_search")};
}

self.onmessage = ({data}) => {
  queue = queue.then(async () => {
    let desk;
    try {
      runtime ??= boot(data.saved);
      desk = await runtime;
      const hint = await paperFor(data, desk);
      const answer = desk.respond(data.method, data.path, data.payload, hint);
      self.postMessage({id: data.id, ...JSON.parse(answer)});
      if (data.path === "/api/session") warmHelpSearch();
    } catch (error) {
      console.error("Скай: ошибка подготовки браузерной версии", error);
      self.postMessage({id: data.id, bootFailed: !desk, status: 503,
        value: {error: "Не удалось запустить консультанта в этом браузере. Можно повторить загрузку."}});
    }
  });
};
