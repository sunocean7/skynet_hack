"use strict";
(() => {
  const sessionKey = "skynet-jury-session-v1";
  let worker;
  let nextId = 0;
  const pending = new Map();

  function request(path, method, payload) {
    try {
      if (window.parent !== window && window.parent.location.origin === location.origin && window.parent.skyJury) {
        return window.parent.skyJury(path, method, payload);
      }
    } catch {} // A hosting preview can have a cross-origin outer frame.
    let saved = null;
    if (!worker) {
      try { saved = sessionStorage.getItem(sessionKey); } catch {}
      const current = new Worker("/runtime/worker.js");
      worker = current;
      const discard = () => {
        if (worker !== current) return;
        clearTimeout(deadline);
        current.terminate();
        worker = null;
        for (const task of pending.values()) task.reject(new Error("Не удалось загрузить браузерный движок."));
        pending.clear();
      };
      const deadline = setTimeout(discard, 60000);
      current.onmessage = ({data}) => {
        if (worker !== current) return;
        clearTimeout(deadline);
        // A failed WebAssembly bootstrap can leave module globals unusable until the worker is replaced.
        if (data.bootFailed) { discard(); return; }
        if (data.save) {
          try { sessionStorage.setItem(sessionKey, JSON.stringify(data.save)); } catch {}
        }
        pending.get(data.id)?.resolve(data);
        pending.delete(data.id);
      };
      current.onerror = discard;
    }
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      pending.set(id, {resolve, reject});
      worker.postMessage({id, path, method, payload, saved});
    });
  }

  window.skyJury = request;
  const networkFetch = window.fetch.bind(window);
  window.fetch = async (input, options = {}) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (url.origin === location.origin && url.pathname.startsWith("/api/")) {
      const data = await request(url.pathname + url.search, options.method || "GET", options.body || "");
      return new Response(JSON.stringify(data.value), {status: data.status, headers: {"Content-Type": "application/json"}});
    }
    return networkFetch(input, options);
  };
})();
