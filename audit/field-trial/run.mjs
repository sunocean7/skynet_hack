import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const revision = process.argv[2];
const sealedHash = "7287616e4f3dd35c30a0d9afe636d9e231dbad2e7d30d96447176d2ecf877fab";
const hash = value => createHash("sha256").update(value).digest("hex");
const bytes = file => readFileSync(path.join(here, file));
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { maxBuffer: 64 * 1024 * 1024 });
const resumeReason = process.argv[3];
if (![3, 4].includes(process.argv.length) || !/^[0-9a-f]{40}$/.test(revision ?? "")) throw Error("Provide the approved 40-character Git commit and optionally a technical retry reason");
if (git("rev-parse", revision + "^{commit}").toString().trim() !== revision) throw Error("Commit mismatch");
if (hash(bytes("seal.json")) !== sealedHash) throw Error("Seal hash mismatch");
const seal = JSON.parse(bytes("seal.json"));
for (const [name, digest] of Object.entries(seal.freeze)) {
  if (hash(bytes(name)) !== digest) throw Error("Sealed file changed: " + name);
}
const cases = bytes("cases.jsonl").toString("utf8").trimEnd().split(/\r?\n/).map(JSON.parse);
if (cases.length !== seal.scenarios || cases.reduce((n, c) => n + c.turns.length, 0) !== seal.turns) throw Error("Corpus mismatch");
const sourceDifferences = [];
for (const [name, digest] of Object.entries(seal.sources)) {
  const productText = git("show", revision + ":" + name).toString("utf8").replaceAll("\r\n", "\n");
  if (![hash(productText), hash(productText.replaceAll("\n", "\r\n"))].includes(digest)) sourceDifferences.push(name);
}
const runDir = path.join(repo, ".wrangler", "audit", "field-trial", revision);
mkdirSync(path.dirname(runDir), { recursive: true });
if (existsSync(path.join(runDir, "run.json"))) throw Error("An evaluation for this revision has already finished");
if (existsSync(runDir) && !resumeReason) throw Error("Incomplete prior run: a documented technical retry reason is required");
mkdirSync(runDir, { recursive: true });
const snapshot = mkdtempSync(path.join(runDir, "product-"));
const packaged = ["package.json", "shared", "worker/src", "worker/migrations", "worker/tests/sqlite-d1.ts", "wrangler.jsonc"];
const archive = git("archive", "--format=tar", revision, ...packaged);
execFileSync("tar", ["-xf", "-", "-C", snapshot], { input: archive });
process.chdir(snapshot);
const local = JSON.parse(readFileSync(path.join(snapshot, "wrangler.jsonc"), "utf8")).env.local;
if (local.vars.LLM_PROVIDER !== "offline") throw Error("Offline provider required");
let externalAttempts = 0;
function denyNetwork() {
  externalAttempts++;
  throw Error("External networking is disabled in the field trial");
}
globalThis.fetch = denyNetwork;
http.request = http.get = https.request = https.get = denyNetwork;
net.connect = net.createConnection = net.Socket.prototype.connect = tls.connect = denyNetwork;
syncBuiltinESMExports();
const fromProduct = relative => import(pathToFileURL(path.join(snapshot, relative)).href);
const { default: worker } = await fromProduct("worker/src/index.ts");
const { createApiTestDb } = await fromProduct("worker/tests/sqlite-d1.ts");
const { checkoutKey } = await fromProduct("shared/checkout-key.ts");
const db = createApiTestDb();
const env = { ...local.vars, DB: db, ADMIN_TOKEN: "isolated-field-trial-test-token" };
const realDate = Date;
const started = realDate.now();
const scenarioTime = realDate.parse(seal.date + "T12:00:00+03:00");
const scenarioNow = () => scenarioTime + realDate.now() - started;
globalThis.Date = new Proxy(realDate, {
  apply: () => new realDate(scenarioNow()).toString(),
  construct: (target, args, receiver) => Reflect.construct(target, args.length ? args : [scenarioNow()], receiver),
  get: (target, key) => key === "now" ? scenarioNow : Reflect.get(target, key)
});
const adapterSha256 = hash(bytes("run.mjs"));
const attemptInfo = { revision, seal: sealedHash, adapterSha256, started: new realDate(started).toISOString(), resumeReason: resumeReason ?? null };
writeFileSync(path.join(snapshot, "attempt.json"), JSON.stringify(attemptInfo, null, 2));

// A shopper can click a visible plan only after explicitly saying to proceed.
// These authored choices transcribe the buyer's own words in the sealed turns.
const checkout = new Map([
  ["F021", ["spb-t100", "own"]], ["F031", ["spb-t1000", "purchase"]],
  ["F036", ["spb-t100", "own"]], ["F041", ["spb-t500", "own"]],
  ["F051", ["spb-t100", "own"]], ["F057", ["spb-t400", "own"]],
  ["F061", ["spb-t100", "own"]], ["F063", ["spb-t1000", "purchase"]],
  ["F074", ["spb-t800", "own"]], ["F076", ["spb-t250", "own"]],
  ["F088", ["spb-t100", "own"]], ["F091", ["spb-t400", "none"]],
  ["F095", ["spb-t500", "own", 180, "client_has_ont"]],
  ["F097", ["spb-t100", "own"]], ["F099", ["spb-t500", "own"]]
]);
async function request(route, payload, client, creds) {
  const headers = { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2." + Number(client.slice(1)) };
  if (creds) headers["X-Session-Token"] = creds.sessionToken;
  const req = new Request("http://field-trial.invalid/api/" + route, {
    method: "POST", headers, body: JSON.stringify(creds ? { sessionId: creds.sessionId, ...payload } : payload)
  });
  const response = await worker.fetch(req, env);
  const body = await response.text();
  let data;
  try { data = JSON.parse(body); } catch { data = { raw: body }; }
  return { status: response.status, data };
}
function nextCheckout(id, history, used) {
  const choice = checkout.get(id);
  if (!choice) return;
  const [tariffId, router, periodDays, ontMode] = choice;
  const latest = history.at(-1)?.data;
  if (!latest?.state || latest.actionRequired === "open_application_form") return;
  const state = latest.state;
  const address = state.resolvedAddress?.address?.id;
  if (!address || state.resolvedAddress.coverageStatus !== "demo_confirmed") return;
  const relevant = [];
  for (const event of history.toReversed()) {
    if (event.data?.state?.resolvedAddress?.address?.id !== address) break;
    relevant.push(...event.data.cards);
  }
  const card = relevant.find(c => c.type === "tariff" && c.tariffId === tariffId && c.isAvailableForAddress && c.status === "published");
  if (state.selectedTariffId !== tariffId) {
    if (card && !used.has("select_tariff")) return { type: "select_tariff", tariffId, periodDays: periodDays ?? card.periodDays };
    return;
  }
  if (periodDays && state.selectedPeriodDays !== periodDays && card?.paymentsRub?.["days_" + periodDays] != null && !used.has("select_period")) {
    return { type: "select_period", periodDays };
  }
  const offeredRouter = relevant.find(c => c.type === "router_offer" && c.routerId === "cudy-wr3000");
  const selected = state.selectedEquipmentIds.includes("cudy-wr3000");
  if (offeredRouter && selected !== (router === "purchase") && !used.has("toggle_equipment")) {
    return { type: "toggle_equipment", equipmentId: offeredRouter.routerId, selected: router === "purchase" };
  }
  if (router === "own" && !state.keepCurrentRouter && !state.clientRouter?.no_router && !used.has("keep_current_router") &&
      relevant.some(c => c.type === "router_check")) return { type: "keep_current_router" };
  if (ontMode && state.ontMode !== ontMode && !used.has("set_ont_mode") && relevant.some(c => c.type === "router_check" && c.requiresOnt)) {
    return { type: "set_ont_mode", ontMode };
  }
  if (!state.lastApplicationId && !used.has("prepare_application")) return { type: "prepare_application" };
}
async function submitForm(turn, previous, client, creds) {
  const isLead = turn.kind === "submit_application";
  const action = isLead ? "open_application_form" : "open_coverage_form";
  if (previous?.data.actionRequired !== action) return { note: "Requested form was not open" };
  const name = turn.text.match(/«(Покупатель [А-Яа-яЁё]+)»/)?.[1];
  const phone = turn.text.match(/\+7 000 000-\d\d-\d\d/)?.[0]?.replace(/[^\d+]/g, "");
  if (!name || !phone) throw Error("Synthetic form contact missing in sealed case " + client);
  let route, body, quoteOrAddress;
  if (isLead) {
    const summary = previous.data.cards.find(c => c.type === "application_summary" && c.ready && c.snapshot);
    if (!summary?.quoteVersion) return { note: "Open form had no valid quote" };
    route = "applications";
    quoteOrAddress = summary.quoteVersion;
    body = { quoteVersion: summary.quoteVersion };
  } else {
    const resolved = previous.data.state?.resolvedAddress;
    const formatted = resolved?.formattedAddress || previous.data.addressDraft?.formattedAddress;
    if (!formatted) return { note: "Open coverage form had no address" };
    route = "coverage-requests";
    quoteOrAddress = formatted;
    body = { addressId: resolved?.address?.id ?? null, addressText: formatted,
      reason: resolved?.address ? "unknown_coverage" : "address_not_in_db" };
  }
  const idempotencyKey = await checkoutKey(creds.sessionToken, isLead ? "application" : "coverage", quoteOrAddress, name, phone);
  const payload = { ...body, idempotencyKey, customerName: name, customerPhone: phone, consent: true };
  return { route, input: payload, ...await request(route, payload, client, creds) };
}
async function receipts(table, sessionId) {
  const result = await db.prepare("SELECT * FROM " + table + " WHERE session_id = ?").bind(sessionId).all();
  return result.results;
}
const summaries = [];
for (const buyer of cases) {
  const itemFile = path.join(runDir, buyer.id + ".json");
  if (existsSync(itemFile)) {
    const item = JSON.parse(readFileSync(itemFile, "utf8"));
    if (!resumeReason || item.id !== buyer.id || item.revision !== revision || item.seal !== sealedHash) throw Error("Cannot reuse incomplete or unrelated evidence");
    summaries.push({ id: buyer.id, events: item.events.length, applications: item.applications.length, coverage: item.coverage.length, adapterSha256: item.adapterSha256 });
    continue;
  }
  const session = await request("session", {}, buyer.id);
  if (session.status !== 201 || !session.data.sessionToken) throw Error("Session failed for " + buyer.id + " (" + session.status + ")");
  const creds = { sessionId: session.data.sessionId, sessionToken: session.data.sessionToken };
  const events = [];
  const submitChat = async (turn, input, kind) => {
    const response = await request("chat", input, buyer.id, creds);
    events.push({ turn: turn + 1, kind, input, ...response });
    return response.status === 200;
  };
  const lastChat = buyer.turns.findLastIndex(t => t.kind === "chat");
  for (const [turn, entry] of buyer.turns.entries()) {
    if (entry.kind !== "chat") {
      events.push({ turn: turn + 1, kind: entry.kind, ...await submitForm(entry, events.at(-1), buyer.id, creds) });
      continue;
    }
    if (!await submitChat(turn, { message: entry.text }, "buyer")) break;
    if (turn !== lastChat || !checkout.has(buyer.id)) continue;
    const used = new Set();
    for (let action; (action = nextCheckout(buyer.id, events, used));) {
      used.add(action.type);
      if (!await submitChat(turn, { clientAction: action }, "visible_control")) break;
    }
  }
  const applications = await receipts("applications", creds.sessionId);
  const coverage = await receipts("coverage_requests", creds.sessionId);
  if (externalAttempts) throw Error("Blocked outbound network attempts: " + externalAttempts);
  const item = { id: buyer.id, revision, seal: sealedHash, adapterSha256, events, applications, coverage };
  const pending = path.join(snapshot, buyer.id + ".pending");
  writeFileSync(pending, JSON.stringify(item, null, 2) + "\n", { flag: "wx" });
  renameSync(pending, itemFile);
  summaries.push({ id: buyer.id, events: events.length, applications: applications.length, coverage: coverage.length, adapterSha256 });
}
if (externalAttempts) throw Error("Blocked outbound network attempts: " + externalAttempts);
const run = { revision, sealSha256: sealedHash, adapterSha256, archiveSha256: hash(archive),
  sourceDifferences, runtime: process.version, date: new realDate().toISOString(), scenarioTime: new realDate(scenarioTime).toISOString(),
  provider: "offline", externalAttempts, sessions: summaries };
writeFileSync(path.join(runDir, "run.json"), JSON.stringify(run, null, 2) + "\n", { flag: "wx" });
console.log(JSON.stringify({ revision, sessions: summaries.length, output: runDir }));
