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
const corpusDir = process.env.SKY_AUDIT_CORPUS ? path.resolve(process.env.SKY_AUDIT_CORPUS) : here;
const sealedHash = corpusDir === here ? "696243e4d4b59eb2f64e5e2d0196ccada45250df02ffe981aac826f3e1c6ef83" : process.env.SKY_AUDIT_SEAL;
if (!/^[0-9a-f]{64}$/.test(sealedHash ?? "")) throw Error("Provide the independently registered corpus SHA-256");
const hash = value => createHash("sha256").update(value).digest("hex");
const bytes = file => readFileSync(path.join(corpusDir, file));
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
const runDir = path.join(repo, ".wrangler", "audit", path.basename(corpusDir), revision + (resumeReason ? "-" + hash(resumeReason).slice(0, 8) : ""));
mkdirSync(path.dirname(runDir), { recursive: true });
if (existsSync(path.join(runDir, "run.json"))) throw Error("An evaluation for this revision has already finished");
if (existsSync(runDir) && !resumeReason) throw Error("Incomplete prior run: a documented technical retry reason is required");
mkdirSync(runDir, { recursive: true });
const snapshot = mkdtempSync(path.join(runDir, "product-"));
const packaged = ["package.json", "shared", "worker/src", "worker/migrations", "worker/tests/sqlite-d1.ts", "wrangler.jsonc", "skynet-site/src/components/assistant"];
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
const adapterSha256 = hash(readFileSync(fileURLToPath(import.meta.url)));
const attemptInfo = { revision, seal: sealedHash, adapterSha256, started: new realDate(started).toISOString(), resumeReason: resumeReason ?? null };
writeFileSync(path.join(snapshot, "attempt.json"), JSON.stringify(attemptInfo, null, 2));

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
async function receipts(table, sessionId) {
  const result = await db.prepare("SELECT * FROM " + table + " WHERE session_id = ?").bind(sessionId).all();
  return result.results;
}
// These are the enabled controls in the last widget message and navbar. Old messages
// remain visible but their controls are disabled once the next message is rendered.
function nextSelection(choice, latest) {
  const state = latest?.state;
  if (state?.resolvedAddress?.coverageStatus !== "demo_confirmed") return;
  const { tariffId, periodDays, router, ontMode } = choice;
  const cards = latest.cards;
  const tariff = cards.find(c => c.type === "tariff" && c.isAvailableForAddress &&
    c.status === "published" && c.tariffId === tariffId);
  if (state.selectedTariffId !== tariffId || state.selectedPeriodDays !== periodDays) {
    if (tariff?.paymentsRub?.["days_" + periodDays] != null) return { type: "select_tariff", tariffId, periodDays };
    return;
  }
  const offered = cards.find(c => c.type === "router_offer" && c.routerId === "cudy-wr3000");
  const added = state.selectedEquipmentIds.includes("cudy-wr3000");
  if (offered && added !== (router === "buy")) {
    return { type: "toggle_equipment", equipmentId: offered.routerId, selected: !added };
  }
  const check = cards.find(c => c.type === "router_check");
  // Even a highlighted choice can be pressed again when chat asks to add a replacement.
  const asksToReplace = /модель из каталога добавить|покупка не согласована/i.test(latest.reply ?? "");
  if (router === "own" && (!state.keepCurrentRouter || asksToReplace) && !state.clientRouter?.no_router && check) return { type: "keep_current_router" };
  if (ontMode && state.ontMode !== ontMode && cards.some(c => (c.type === "router_check" && c.requiresOnt) ||
    (c.type === "application_summary" && c.missingFields.includes("ont_mode")))) return { type: "set_ont_mode", ontMode };
}
function coverageControl(latest) {
  if (latest?.actionRequired === "open_coverage_form") return "inline";
  const s = latest?.state;
  const a = s?.resolvedAddress;
  if (a && !s.lastCoverageRequestId && ["unknown", "unavailable"].includes(a.coverageStatus) &&
    !["needs_clarification", "ambiguous_building", "multiple_matches"].includes(a.status)) return "navbar";
  return null;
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
  let latest, form, lastSubmission;
  const chat = async (turn, input, kind) => {
    const payload = { ...input, addressDraft: latest?.addressDraft ?? null };
    const response = await request("chat", payload, buyer.id, creds);
    events.push({ turn, kind, input: payload, ...response, coverageControl: coverageControl(response.data) });
    if (response.status !== 200) return false;
    latest = response.data;
    return true;
  };
  const select = async (turn, choice, kind) => {
    if (!choice) return;
    const seen = new Set();
    for (let action; (action = nextSelection(choice, latest));) {
      if (seen.has(action.type)) break;
      seen.add(action.type);
      if (!await chat(turn, { clientAction: action }, kind)) break;
    }
  };
  const name = "Покупатель Тестовый";
  const phone = "+70000000" + buyer.id.slice(1).padStart(3, "0");
  for (const [index, entry] of buyer.turns.entries()) {
    const turn = index + 1;
    if (entry.kind === "chat") {
      await select(turn, entry.choice, "visible_control_before_message");
      if (!await chat(turn, { message: entry.text }, "buyer")) break;
      await select(turn, entry.choice, "visible_control");
      if (!entry.choice?.form) continue;
      if (latest.state.resolvedAddress?.coverageStatus !== "demo_confirmed" || !latest.state.selectedTariffId ||
          latest.state.lastApplicationId) continue;
      if (!await chat(turn, { clientAction: { type: "prepare_application" } }, "open_application_control")) continue;
      form = latest.cards.find(c => c.type === "application_summary" && c.ready && c.snapshot && c.quoteVersion);
      events.at(-1).formOpened = !!form;
      if (!form && entry.choice.ontMode && latest.cards.some(c => c.type === "application_summary" && c.missingFields.includes("ont_mode"))) {
        await select(turn, entry.choice, "visible_missing_ont_control");
        if (await chat(turn, { clientAction: { type: "prepare_application" } }, "reopen_application_control")) {
          form = latest.cards.find(c => c.type === "application_summary" && c.ready && c.snapshot && c.quoteVersion);
          events.at(-1).formOpened = !!form;
        }
      }
      continue;
    }
    let route, input;
    if (entry.kind === "repeat") {
      if (lastSubmission) ({ route, input } = lastSubmission);
    } else if (entry.kind === "lead" && form) {
      route = "applications";
      input = { quoteVersion: form.quoteVersion, idempotencyKey: await checkoutKey(creds.sessionToken, "application", form.quoteVersion, name, phone) };
    } else if (entry.kind === "coverage" && coverageControl(latest)) {
      const resolved = latest.state.resolvedAddress;
      route = "coverage-requests";
      input = { addressId: resolved?.address?.id ?? null, addressText: entry.address,
        originalAddressText: latest.addressDraft?.formattedAddress ?? resolved?.formattedAddress,
        reason: resolved?.status === "zone_only_unknown_house" ? "address_not_in_db" : "unknown_coverage",
        idempotencyKey: await checkoutKey(creds.sessionToken, "coverage", entry.address, name, phone) };
    }
    if (!route) {
      events.push({ turn, kind: entry.kind, note: "Form or previous submission unavailable to this buyer" });
      continue;
    }
    input = { ...input, customerName: name, customerPhone: phone, consent: true };
    lastSubmission = { route, input };
    events.push({ turn, kind: entry.kind, route, input, control: entry.kind === "coverage" ? coverageControl(latest) : undefined,
      ...await request(route, input, buyer.id, creds) });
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
