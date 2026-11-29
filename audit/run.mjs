import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { evaluate } from "./evaluate.mjs";

const root = fileURLToPath(new URL("./",import.meta.url));
const implementation = process.env.SKY_AUDIT_SOURCE || resolve(root,"..");
const { handleApiRequest } = await import(pathToFileURL(join(implementation,"worker/src/routes/api.ts")).href);
const { createApiTestDb } = await import(pathToFileURL(join(implementation,"worker/tests/sqlite-d1.ts")).href);
const revision = execFileSync("git", ["-C", implementation, "rev-parse", "HEAD:worker"], { encoding:"utf8" }).trim();
const dirty = Boolean(execFileSync("git", ["-C", implementation, "status", "--porcelain", "--", "worker"], { encoding:"utf8" }).trim());
const manifest = JSON.parse(await readFile(join(root,"manifest.json"),"utf8"));
const mode = process.argv[2] || "catalog";
if (!["catalog","outage"].includes(mode)) throw new Error("Model simulator must be catalog or outage");
const output = resolve(process.argv[3] || ".wrangler/audit/" + mode);
const all = [];
const transfer = process.argv[4] === "transfer";
for (const group of transfer ? [manifest.transfer] : manifest.groups) {
  const content = (await readFile(join(root,transfer ? "." : "holdout",group.file),"utf8")).replaceAll("\r\n","\n");
  assert.equal(createHash("sha256").update(content).digest("hex"),group.sha256,group.file);
  const cases = JSON.parse(content);
  assert.equal(cases.length,group.cases);
  for (const c of cases) assert.ok(c.steps.some(s=>Object.keys(s.expect||{}).length),c.id);
  all.push(...cases);
}
assert.equal(new Set(all.map(c=>c.id)).size,transfer ? 12 : 100);

async function scenario(test) {
  const DB = createApiTestDb();
  const outbound = [];
  function choose(messages) {
    const {topics} = JSON.parse(messages[1].content);
    return topics[0];
  }
  const env = {
    DB, ADMIN_TOKEN:"audit-only-key", DEMO_DATE_OVERRIDE:manifest.date,
    LLM_PROVIDER:"openai-compatible", LLM_BASE_URL:"https://classifier.invalid", LLM_API_KEY:"audit-stub", LLM_MODEL:"audit",
    AI: { async run(model,input) {
      outbound.push({target:"fallback",input});
      if (mode === "outage") throw Error("unavailable");
      return {response:choose(input.messages)};
    }},
  };
  // The Worker calls its real provider adapters. Both transports terminate inside this process.
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url,init) => {
    assert.equal(String(url),"https://classifier.invalid/chat/completions","unexpected external transport");
    const input = JSON.parse(init.body);
    outbound.push({target:"primary",input});
    return mode === "outage" ? new Response(null,{status:503}) :
      Response.json({choices:[{message:{content:choose(input.messages)}}]});
  };
  let session, state = {}, quote = null, previousReceipt = null, lastSubmittedId = null;
  const steps = [];
  const api = async (path,body,admin=false) => {
    const req = new Request("https://unit.invalid/api/"+path,{
      method:body===undefined ? "GET" : "POST",
      headers:{"Content-Type":"application/json",...(session ? {"X-Session-Token":session.sessionToken} : {}),
        ...(admin ? {Authorization:"Bearer "+env.ADMIN_TOKEN}: {})},
      ...(body===undefined ? {} : {body:JSON.stringify(body)}),
    });
    const r = await handleApiRequest(req,env);
    return {status:r.status, body:await r.json()};
  };
  async function start() {
    const res=await api("session",{});assert.equal(res.status,201);
    session=res.body;state=res.body.state;quote=null;return res;
  }
  const form = (s) => ({
    sessionId:session.sessionId, idempotencyKey:s.key || test.id+"-form", customerName:s.name ?? "Тестовый Гость",
    customerPhone:s.phone ?? "+70005552211", consent:s.consent ?? true,
  });
  try {
    await start();
    for (const [index,s] of test.steps.entries()) {
      const before = state;
      const lastReceiptBefore = lastSubmittedId;
      let res, batchStatuses = [];
      if (s.say || s.action || s.op==="prepare") {
        res=await api("chat",{sessionId:session.sessionId,...(s.say?{message:s.say}:{clientAction:s.action || {type:"prepare_application"}})});
      } else if (s.op==="newSession") res=await start();
      else if (s.op==="resume") res=await api("session",{sessionId:session.sessionId});
      else if(s.op==="submit" || s.op==="doubleSubmit") {
        const data={...form(s),quoteVersion:s.quote ?? quote};
        if(s.op==="submit") res=await api("applications",data);
        else {
          const pair=await Promise.all([api("applications",data),api("applications",data)]);
          batchStatuses=pair.map(r=>r.status);res=pair.find(r=>r.status<300)||pair[0];
        }
      } else if(s.op==="coverageRequest") res=await api("coverage-requests",{...form(s),addressText:s.address,reason:"address_not_in_db"});
      else if(s.op==="handoff") res=await api("handoff",{sessionId:session.sessionId});
      else if(s.op==="metrics") res=await api("metrics",undefined,true);
      else if(s.op==="privacy") res={status:200,body:{}};
      else throw Error("Unknown operation "+JSON.stringify(s));
      const body = res.body, cards = body.cards || [];
      const summary = cards.find(c=>c.type==="application_summary") || null;
      if (summary?.quoteVersion) quote=summary.quoteVersion;
      if (body.state) state=body.state;
      const receipt=body.application || body.coverageRequest || body.ticket || null;
      const counts={};
      for(const table of ["applications","coverage_requests"]) counts[table]=await DB.prepare("SELECT COUNT(*) AS n FROM "+table).first("n");
      const dbApplication=await DB.prepare("SELECT * FROM applications ORDER BY rowid DESC LIMIT 1").first();
      const tickets=(await api("operator/tickets",undefined,true)).body.tickets||[];
      const obs={httpStatus:res.status,body,state,before,cards,reply:body.reply||"",actionRequired:body.actionRequired||"none",
        summary,receipt,previousReceipt,lastSubmittedId:lastReceiptBefore,dbCounts:counts,dbApplication,tickets,
        metrics:s.op==="metrics"?body:{},outbound,storedChat:JSON.stringify((await DB.prepare("SELECT * FROM messages").all()).results),batchStatuses};
      const failures=evaluate(s.expect||{},obs);
      if(res.status>=500 || (s.say && res.status!==200)) failures.push({check:"API availability",expected:200,actual:res.status});
      if(receipt){previousReceipt=receipt.id;lastSubmittedId=receipt.id}
      steps.push({index:index+1,http:res.status,reply:obs.reply||body.error||"",actionRequired:obs.actionRequired,
        offers:cards.filter(c=>c.type==="tariff").map(c=>[c.tariffId,c.paymentRub,c.isAvailableForAddress]),
        selected:state.selectedTariffId,coverage:state.resolvedAddress?.coverageStatus??null,addressId:state.resolvedAddress?.address?.id??null,
        router:state.routerCheck?.router?.id??null,ready:summary?.ready??false,quote:summary?.snapshot?.totalDueNowRub??null,
        savedTotal:dbApplication?.total_payment_rub??null,dbCounts:counts,failures});
    }
  } finally {globalThis.fetch=originalFetch}
  return {id:test.id,title:test.title,risk:test.risk,severity:test.severity,pass:steps.every(s=>s.failures.length===0),
    simulations:outbound.length,steps};
}
const results=[];
for (const t of all) results.push(await scenario(t));
await mkdir(output,{recursive:true});
await writeFile(join(output,"results.json"),JSON.stringify({mode,workerTree:revision,workerHasPendingChanges:dirty,date:manifest.date,results},null,2)+"\n");
const failed=results.filter(t=>!t.pass);
console.log(JSON.stringify({mode,passed:results.length-failed.length,total:results.length,steps:results.reduce((n,t)=>n+t.steps.length,0),
  failures:failed.map(t=>t.id),simulatedModelCalls:results.reduce((n,t)=>n+t.simulations,0),output},null,2));
if(failed.length)process.exitCode=1;
