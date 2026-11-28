"use strict";
importScripts("/runtime/pyodide.js");
let queue = Promise.resolve();
let runtime;

async function boot(saved) {
  const py = await loadPyodide({indexURL: "/runtime/", packages: ["sqlite3"]});
  const source = await fetch("/runtime/rules.zip");
  if (!source.ok) throw new Error("Не удалось загрузить правила Ская.");
  py.unpackArchive(await source.arrayBuffer(), "zip", {extractDir: "/app"});
  py.runPython("import sys; sys.path.insert(0, '/app'); from browser_runtime import open_session, respond");
  py.globals.get("open_session")(saved);
  return py;
}

self.onmessage = ({data}) => {
  queue = queue.then(async () => {
    try {
      runtime ??= boot(data.saved);
      const py = await runtime;
      const answer = py.globals.get("respond")(data.method, data.path, data.payload);
      self.postMessage({id: data.id, ...JSON.parse(answer)});
    } catch (error) {
      console.error("Скай: ошибка подготовки браузерной версии", error);
      self.postMessage({id: data.id, status: 503, value: {error: "Не удалось запустить консультанта в этом браузере. Обновите страницу в свежем Chrome, Edge, Firefox или Safari."}});
    }
  });
};
