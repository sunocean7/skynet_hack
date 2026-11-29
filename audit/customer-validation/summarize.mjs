// node audit/customer-validation/summarize.mjs <commit>
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const revision = process.argv[2];
if (!/^[0-9a-f]{40}$/.test(revision ?? "")) throw Error("Supply a full Git commit");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const dir = path.join(root, ".wrangler/audit/customer-validation", revision);
const transcript = fs.readFileSync(path.join(dir, "transcripts.json"));
const verdicts = fs.readFileSync(path.join(dir, "verdicts.tsv"));
const run = JSON.parse(transcript);
const rows = verdicts.toString("utf8").trim().split(/\r?\n/).slice(1).map(line => line.split("\t"));
if (rows.length !== 100 || run.customers.length !== 100 || revision !== run.revision) throw Error("Invalid number of customers or revision");
const index = new Map(rows.map(([id, verdict, impact, basis]) => [id, { verdict, impact, basis }]));
const counts = () => ({ PASS: 0, PARTIAL: 0, FAIL: 0, BLOCKED: 0 });
const total = counts();
const groups = {};
const impacts = {};
const statuses = {};
let chatMessages = 0;
let clicks = 0;
let multiTurn = 0;
const seen = new Set();
for (const c of run.customers) {
  const row = index.get(c.id);
  if (seen.has(c.id) || !row?.basis || !Object.hasOwn(total, row.verdict)) throw Error("Invalid row " + c.id);
  seen.add(c.id);
  total[row.verdict]++;
  (groups[c.group] ??= counts())[row.verdict]++;
  if (row.impact !== "—") (impacts[row.impact] ??= []).push(c.id);
  if (c.turns.length > 1) multiTurn++;
  for (const turn of c.responses) {
    statuses[turn.status] = (statuses[turn.status] ?? 0) + 1;
    if (turn.clientInput.clientAction) clicks++;
    else chatMessages++;
  }
}
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
console.log(JSON.stringify({ revision, total, groups, multiTurn, chatMessages, clicks, statuses, impacts,
  externalAttempts: run.externalAttempts, changedPublicSources: run.changedPublicSources,
  transcriptSha256: sha256(transcript), verdictsSha256: sha256(verdicts) }, null, 2));
