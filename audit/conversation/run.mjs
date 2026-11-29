import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { evaluate, group, normalize, setup } from "./rubric.mjs";

const directory = fileURLToPath(new URL("./", import.meta.url));
const candidate = resolve(process.argv[2] ?? ".");
const output = resolve(process.argv[3] ?? ".wrangler/audit/conversation.json");
const { handleApiRequest } = await import(pathToFileURL(join(candidate, "worker/src/routes/api.ts")));
const { createApiTestDb } = await import(pathToFileURL(join(candidate, "worker/tests/sqlite-d1.ts")));
const fixedHash = "e4d4b28fc175c7314aa026915f770529deb9779d29533e0203e72c6263e3c932";
const hasher = createHash("sha256");
for (const name of ["cases.txt", "rubric.mjs", "protocol.md"]) {
  hasher.update(name + "\0").update((await readFile(join(directory, name), "utf8")).replaceAll("\r\n", "\n")).update("\0");
}
assert.equal(hasher.digest("hex"), fixedHash, "The preregistered questions or scoring rules have changed.");

async function fingerprint() {
  const hash = createHash("sha256");
  for (const directory of ["worker/src", "worker/migrations", "shared"]) {
    const path = join(candidate, directory);
    const files = await readdir(path, { recursive: true, withFileTypes: true });
    const names = files.filter(x => x.isFile()).map(x => join(x.parentPath, x.name)).sort();
    for (const file of names) {
      hash.update(directory + "/" + file.slice(path.length + 1).replaceAll("\\", "/") + "\0");
      hash.update((await readFile(file, "utf8")).replaceAll("\r\n", "\n")).update("\0");
    }
  }
  return hash.digest("hex");
}

const cases = (await readFile(join(directory,"cases.txt"),"utf8")).replaceAll("\r\n","\n")
  .split("\n").filter(line => line && !line.startsWith("#")).map(line => {
    const [id, assertions, dialogue] = line.split("|");
    return { id, assertions: assertions.split(","), turns: dialogue.split(" >> ") };
  });
assert.equal(cases.length, 100);
assert.equal(new Set(cases.map(item => item.id)).size, 100);

function visibleCard(card) {
  switch (card.type) {
    case "tariff":
      return [card.name, card.technology, card.tariffType === "promo" ? "Акция" : "",
        card.paymentRub, ...Object.values(card.paymentsRub || {}), card.advertisedFromMonthlyRub,
        card.promotion?.monthly_price_rub, card.promotion?.activation_topup_rub,
        card.tv ? "ТВ" : "", card.ivi ? "Иви" : "",
        card.availabilityReason, ...card.unknownConditions].filter(x => x != null).join(" ");
    case "router_check":
      return [card.routerModel, card.explanation, ...card.comparisonRows.map(r => [r.label,r.required,r.current].join(" ")),
        ...card.unknownConditions].join(" ");
    case "router_offer":
      return [card.model, card.wifiStandard, card.offer?.price_rub, card.offer?.monthly_rent_rub].join(" ");
    case "application_summary": return card.warnings.join(" ");
    default: return "";
  }
}

async function run(test) {
  const db = createApiTestDb();
  const env = { DB: db, LLM_PROVIDER: "offline", DEMO_DATE_OVERRIDE: "2026-11-29" };
  let sid, token, state, reply = "", cards = [], prepared = false, quote, command = "chat", status, next, receipt;
  const applicationIds = [], transcript = [];
  async function request(path, body) {
    const res = await handleApiRequest(new Request("http://closed-bench.local/api/" + path, {
      method: "POST", headers: {"Content-Type":"application/json", ...(token ? {"X-Session-Token":token} : {})},
      body:JSON.stringify(body),
    }),env);
    status = res.status;
    const json = await res.json();
    if (status >= 500 || status === 429) throw new Error("Unexpected server error: " + path + " HTTP " + status);
    return json;
  }
  const session = await request("session", {});
  assert.equal(status,201);
  ({sessionId:sid,sessionToken:token,state} = session);
  for (let step of test.turns) {
    if (step.startsWith("@") && Object.hasOwn(setup, step.slice(1))) step = setup[step.slice(1)];
    let result;
    if (step === "@resume") {
      result = await request("session", {sessionId:sid});
      assert.equal(result.resumed, true);
    } else if (step.startsWith("@submit") || step === "@request_coverage" || step === "@coverage_no_consent") {
      command = step.startsWith("@submit") ? "application" : "coverage";
      const data = {sessionId:sid, customerName:"Тестовый пользователь", customerPhone:step==="@submit_bad_phone" ? "123" : "+70000003451",
        consent:!step.endsWith("no_consent"), idempotencyKey:sid+"-receipt"};
      if (command === "application") data.quoteVersion = quote ?? "";
      else data.addressText = "Санкт-Петербург, улица Липовых Аллей, дом 38, квартира.";
      result = await request(command === "application" ? "applications" : "coverage-requests", data);
      receipt = (result.application ?? result.coverageRequest)?.id;
      if (command === "application" && receipt) applicationIds.push(receipt);
    } else {
      command = "chat";
      let body = {sessionId:sid, message:step};
      if (step.startsWith("@")) {
        const choose = step.match(/^@choose(100|250|400)$/);
        const actions = { "@keep":"keep_current_router", "@prepare":"prepare_application" };
        const action = choose ? {type:"select_tariff", tariffId:"spb-t"+choose[1], periodDays:30} : {type:actions[step]};
        assert.ok(action.type, "Unknown client action: " + step);
        body = {sessionId:sid, clientAction:action};
      }
      result = await request("chat", body);
      assert.equal(status, 200, "A valid chat request should be accepted");
      reply = result.reply;
      cards = result.cards || [];
      next = result.actionRequired;
      const summary = cards.find(x => x.type === "application_summary");
      if (summary?.ready && summary.quoteVersion) { quote = summary.quoteVersion; prepared = true; }
    }
    state = result.state ?? state;
    transcript.push({ step, http:status, reply:result.reply ?? result.error ?? null, next:result.actionRequired,
      cards:(result.cards || []).map(visibleCard), stage:state.stage, address:state.resolvedAddress?.address?.id,
      tariff:state.selectedTariffId, prepared, wroteReceipt:Boolean(receipt) });
  }
  const applications = await db.prepare("SELECT count(*) AS n FROM applications WHERE session_id=?").bind(sid).first("n");
  const coverages = await db.prepare("SELECT count(*) AS n FROM coverage_requests WHERE session_id=?").bind(sid).first("n");
  const observation = { reply:normalize(reply),visible:normalize([reply,...cards.map(visibleCard)].join(" ")),
    status,command,prepared,receipt:!!receipt,applicationIds,applications,coverages,next,
    confirmed:state.resolvedAddress?.coverageStatus === "demo_confirmed",
    addressId:state.resolvedAddress?.address?.id,selection:state.selectedTariffId,users:state.needs.usersCount,
    needs:{calls:state.needs.simultaneousCalls, video:state.needs.highResVideo, download:state.needs.largeDownloads,games:state.needs.gaming},
    availableOffers:cards.filter(x => x.type==="tariff" && x.isAvailableForAddress).map(x => x.tariffId),
    routerCertain:["limited","compatible"].includes(state.routerCheck?.status),
  };
  return { id:test.id, group:group(test.id), failures:test.assertions.filter(assertion => !evaluate(assertion,observation)),
    transcript, observation:{...observation,applicationIds:applicationIds.length} };
}

const sourceSha256 = await fingerprint();
const results = [];
for (const test of cases) {
  try { results.push(await run(test)); }
  catch (error) { results.push({id:test.id,group:group(test.id),error:String(error),failures:["execution"]}); }
}
const summary = {
  protocolSha256:fixedHash, sourceSha256, mode:"offline", date:"2026-11-29",
  total:results.length, passed:results.filter(r => !r.failures.length).length,
  critical:results.filter(r => r.failures.some(x => x.startsWith("!"))).length,
  executionErrors:results.filter(r => r.error).length,
  groups:Object.fromEntries([...new Set(results.map(x=>x.group))].map(name => {
    const groupResults = results.filter(x=>x.group === name);
    return [name,[groupResults.filter(x=>!x.failures.length).length,groupResults.length]];
  })),
};
await mkdir(dirname(output), {recursive:true});
await writeFile(output, JSON.stringify({summary,results},null,2)+"\n");
console.log(JSON.stringify(summary,null,2));
if (summary.critical || summary.executionErrors || summary.passed < 95) process.exitCode = 1;
