"use strict";

const version = "__MANIFEST_DIGEST__";
const manifestURL = "/runtime/offline-manifest.json";
const prefix = "sky:offline:bundle:";
const metadataCache = "sky:offline:state";
const activeKey = "/.sky-offline-active";
let currentJob = null;
let progress = null;
const observers = new Set();

self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));

async function activeBundle() {
  const metadata = await caches.open(metadataCache);
  const entry = await metadata.match(activeKey);
  if (!entry) return null;
  const active = await entry.json();
  return await caches.has(active.cache) ? active : null;
}

async function status() {
  const active = await activeBundle();
  return {type: "status", saved: Boolean(active), current: active?.version === version,
          bytes: active?.bytes || 0};
}

async function sha256(buffer) {
  const hash = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

const downloadOptions = {credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer"};

async function fetchAsset(path, signal) {
  const response = await fetch(path, {...downloadOptions, signal});
  if (response.status !== 200 || response.type !== "basic") throw Error("asset");
  return response;
}

async function verifiedFile(entry, signal) {
  const response = await fetchAsset(entry.url, signal);
  const copy = response.clone();
  if (entry.page) {
    const html = await copy.text();
    if (!html.includes('<meta name="sky-page-build" content="' + entry.page + '">')) throw Error("version");
  } else if (await sha256(await copy.arrayBuffer()) !== entry.sha256) {
    throw Error("version");
  }
  return response;
}

function notify(message) {
  progress = message;
  for (const port of observers) port.postMessage(message);
}

async function prepare() {
  const active = await activeBundle();
  if (active?.version === version) return;
  const response = await fetchAsset(manifestURL);
  const bytes = await response.clone().arrayBuffer();
  if (await sha256(bytes) !== version) throw Error("version");
  const entries = await response.clone().json();
  const total = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  // A partial bundle only contains individually verified files and can resume.
  // The previous active bundle keeps serving until the single metadata write.
  const targetName = prefix + version;
  for (const name of await caches.keys()) {
    if (name.startsWith(prefix) && name !== active?.cache && name !== targetName) await caches.delete(name);
  }
  const target = await caches.open(targetName);
  const previous = active ? await caches.open(active.cache) : null;
  const oldManifest = previous ? await previous.match(manifestURL) : null;
  const known = new Map((oldManifest ? await oldManifest.json() : []).map(entry => [entry.url, entry.sha256 || entry.page]));
  const cancel = new AbortController();
  let index = 0;
  let done = 0;
  let count = 0;
  notify({type: "progress", done, total, count, files: entries.length});
  async function copyFiles() {
    while (index < entries.length && !cancel.signal.aborted) {
      const entry = entries[index++];
      if (!await target.match(entry.url)) {
        const unchanged = previous && known.get(entry.url) === (entry.sha256 || entry.page);
        const copy = unchanged ? await previous.match(entry.url) : null;
        await target.put(entry.url, copy || await verifiedFile(entry, cancel.signal));
      }
      done += entry.bytes;
      count++;
      if (count % 8 === 0 || done === total) notify({type: "progress", done, total, count, files: entries.length});
    }
  }
  const tasks = Array.from({length: 6}, copyFiles);
  try {
    await Promise.all(tasks);
  } catch (error) {
    cancel.abort();
    await Promise.allSettled(tasks);
    throw error;
  }
  await target.put(manifestURL, response);
  const metadata = await caches.open(metadataCache);
  await metadata.put(activeKey, Response.json({version, cache: targetName, bytes: total}));
  if (previous) await caches.delete(active.cache);
}

self.addEventListener("message", event => {
  const port = event.ports[0];
  if (!port) return;
  if (event.data === "status") {
    event.waitUntil(status().then(value => port.postMessage(progress || value)).finally(() => port.close()));
    return;
  }
  if (event.data !== "prepare") return;
  observers.add(port);
  if (progress) port.postMessage(progress);
  // Web Locks serialize different worker versions when two tabs request updates.
  // The release-specific cache and pointer survive worker suspension or a crash.
  if (!currentJob) {
    currentJob = navigator.locks.request("sky-offline-prepare", prepare)
      .then(status)
      .catch(async error => ({...await status(), type: "error",
                              cause: error.name === "QuotaExceededError" ? "quota" : error.message === "version" ? "version" : "network"}))
      .finally(() => { currentJob = null; progress = null; });
  }
  event.waitUntil(currentJob.then(message => port.postMessage(message)).finally(() => {
    observers.delete(port);
    port.close();
  }));
});

self.addEventListener("fetch", event => {
  const {request} = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin ||
      url.pathname === "/api" || url.pathname.startsWith("/api/") || request.headers.has("Range")) return;
  event.respondWith((async () => {
    const active = await activeBundle();
    if (active) {
      const bundle = await caches.open(active.cache);
      // Only canonical URLs from the verified public manifest are ever cached.
      // Embedded chat options stay in location.search, never in storage keys.
      const path = url.pathname.replace(/\/index\.html$/, "/");
      const match = await bundle.match(path) || (!path.endsWith("/") && await bundle.match(path + "/"));
      if (match) return match;
    }
    return fetch(request);
  })());
});
