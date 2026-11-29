// Run offline against only files extracted from an explicitly named Git commit.
// Usage: node audit/customer-validation/run.mjs <40-character-commit>
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const revision = process.argv[2];
if (!/^[0-9a-f]{40}$/.test(revision ?? "")) throw Error("Specify a full Git commit");
const git = (...args) => execFileSync("git", ["-C", root, ...args], { maxBuffer: 64 * 1024 * 1024 });
if (git("rev-parse", revision + "^{commit}").toString().trim() !== revision) throw Error("Invalid commit");
const auditRoot = path.join(root, ".wrangler", "audit", "customer-validation", revision);
const digest = (value) => createHash("sha256").update(value).digest("hex");
const manifest = readFileSync(path.join(here, "frozen.sha256"), "utf8").trim().split(/\r?\n/);
const lfHash = bytes => digest(bytes.toString("utf8").replaceAll("\r\n", "\n"));
const lfManifest = readFileSync(path.join(here, "frozen-lf.sha256"), "utf8").trim().split(/\r?\n/);
const frozenLf = new Map(lfManifest.map(line => { const [hash, name] = line.split("  "); return [name, hash] }));
const changedPublicSources = [];
for (const entry of manifest) {
  const [hash, name] = entry.split("  ");
  if (name.startsWith("audit/customer-validation/")) {
    const bytes = readFileSync(path.join(root, name));
    if (digest(bytes) !== hash && lfHash(bytes) !== frozenLf.get(name)) throw Error("Frozen material changed: " + name);
  } else if (lfHash(git("show", revision + ":" + name)) !== frozenLf.get(name)) {
    changedPublicSources.push(name);
  }
}
mkdirSync(auditRoot, { recursive: true });
const transcriptPath = path.join(auditRoot, "transcripts.json");
if (existsSync(transcriptPath)) throw Error("An evaluation for this revision already exists");
const snapshot = mkdtempSync(path.join(auditRoot, "snapshot-"));
const productPaths = [
  "package.json", "shared", "worker/src", "worker/migrations", "worker/tests/sqlite-d1.ts", "wrangler.jsonc",
  "skynet-site/src/components/assistant/assistant-widget.tsx", "skynet-site/src/components/assistant/cards.tsx"
];
for (const name of productPaths) if (!git("ls-tree", revision, name).length) throw Error("Missing shipped source: " + name);
const archive = git("archive", "--format=tar", revision, ...productPaths);
execFileSync("tar", ["-xf", "-", "-C", snapshot], { input: archive });
const { default: worker } = await import(pathToFileURL(path.join(snapshot, "worker/src/index.ts")));
const { createApiTestDb } = await import(pathToFileURL(path.join(snapshot, "worker/tests/sqlite-d1.ts")));
const { env: { local } } = JSON.parse(readFileSync(path.join(snapshot, "wrangler.jsonc"), "utf8"));
if (local.vars.LLM_PROVIDER !== "offline") throw Error("Local configuration must be offline");
const env = { ...local.vars, DB: createApiTestDb(), ADMIN_TOKEN: "synthetic-isolated-local-run" };
let externalAttempts = 0;
globalThis.fetch = () => { externalAttempts++; throw Error("External network disabled"); };
const rows = readFileSync(path.join(here, "customers.tsv"), "utf8").trimEnd().split(/\r?\n/).slice(1)
  .map(line => { const [id, group, turns, rubric] = line.split("\t"); return { id, group, turns: turns.split("||"), rubric }; });
if (rows.length !== 100 || new Set(rows.map(r => r.id)).size !== 100) throw Error("Invalid corpus");

// Only apply actions that the real widget exposes and the individual explicitly requested.
// Customers have not specified an ONT purchase, rental, or ownership. Never infer one.
const explicitOrders = {
  "077": { tariff: "spb-t100", keep: true }, "078": { tariff: "spb-t1000", buy: "cudy-wr3000" },
  "082": { tariff: "spb-t100", keep: true }, "083": { tariff: "spb-t250" }
};
function nextVisibleClick(responses, order, used) {
  const successful = responses.filter(item => item.status === 200);
  if (!successful.length) return;
  const state = successful.at(-1).data.state;
  const cards = successful.flatMap(item => item.data.cards ?? []);
  const latestSummary = successful.at(-1).data.cards.find(c => c.type === "application_summary");
  const tariffCard = cards.find(c => c.type === "tariff" && c.tariffId === order.tariff && c.isAvailableForAddress && c.status === "published");
  if (state.selectedTariffId !== order.tariff && tariffCard && !used.has("select_tariff")) {
    return { type: "select_tariff", tariffId: order.tariff, periodDays: tariffCard.periodDays };
  }
  if (state.selectedTariffId !== order.tariff) return;
  if (order.buy && !state.selectedEquipmentIds.includes(order.buy) && cards.some(c => c.type === "router_offer" && c.routerId === order.buy) && !used.has("toggle_equipment")) {
    return { type: "toggle_equipment", equipmentId: order.buy, selected: true };
  }
  if (order.keep && !state.keepCurrentRouter && !state.clientRouter?.no_router && cards.some(c => c.type === "router_check") && !used.has("keep_current_router")) {
    return { type: "keep_current_router" };
  }
  const headerHasOrderButton = state.resolvedAddress?.coverageStatus === "demo_confirmed" && !state.lastApplicationId;
  if ((latestSummary?.ready || headerHasOrderButton) && !used.has("prepare_application")) return { type: "prepare_application" };
}
async function call(route, body, id, token) {
  const headers = { "content-type": "application/json", "CF-Connecting-IP": "192.0.2." + Number(id) };
  if (token) headers["X-Session-Token"] = token;
  const req = new Request("http://customer-validation.invalid/api/" + route, { method: "POST", headers, body: JSON.stringify(body) });
  const response = await worker.fetch(req, env);
  return { status: response.status, data: await response.json() };
}
const transcript = [];
for (const customer of rows) {
  const result = { ...customer, responses: [] };
  const session = await call("session", {}, customer.id);
  if (session.status !== 201 || !session.data.sessionToken) throw Error("Session setup failed, customer " + customer.id + ": " + session.status);
  const send = async (clientInput) => {
    const response = await call("chat", { sessionId: session.data.sessionId, ...clientInput }, customer.id, session.data.sessionToken);
    result.responses.push({ clientInput, ...response });
    return response.status === 200;
  };
  for (const message of customer.turns) if (!await send({ message })) break;
  const order = explicitOrders[customer.id];
  if (order && result.responses.at(-1).status === 200) {
    const used = new Set();
    for (let action; (action = nextVisibleClick(result.responses, order, used));) {
      used.add(action.type);
      if (!await send({ clientAction: action })) break;
    }
  }
  transcript.push(result);
}
const run = { revision, archiveSha256: digest(archive), node: process.version, date: new Date().toISOString(), localVars: local.vars,
  externalAttempts, frozenManifest: manifest, frozenLfManifest: lfManifest, changedPublicSources,
  adapterSha256: digest(readFileSync(fileURLToPath(import.meta.url))), customers: transcript };
if (externalAttempts !== 0) throw Error("Unexpected outbound requests attempted");
writeFileSync(transcriptPath, JSON.stringify(run, null, 2), { flag: "wx" });
console.log(`Saved ${transcript.length} conversations under ${auditRoot}`);
