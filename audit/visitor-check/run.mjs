import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import {syncBuiltinESMExports} from "node:module";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {pathToFileURL, fileURLToPath} from "node:url";
import {cases, projectDir, auditDir} from "./corpus.mjs";

const revision = process.argv[2];
if (!/^[a-f0-9]{40}$/.test(revision || "")) throw Error("Pass a full Git revision");
const records = cases();
const rawPath = path.join(auditDir, "raw-" + revision.slice(0, 7) + ".jsonl");
if (fs.existsSync(rawPath)) throw Error("Evidence already exists: use a clean output directory when reproducing");
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const git = (...args) => execFileSync("git", ["-C", projectDir, ...args], {maxBuffer: 64*1024*1024});
const snapshotDir = fs.mkdtempSync(path.join(os.tmpdir(), "sky-visitor-"));
const archive = git("archive", "--format=tar", revision, "package.json", "shared", "worker/src", "worker/migrations", "worker/tests/sqlite-d1.ts", "wrangler.jsonc", "skynet-site/src/components/assistant");
execFileSync("tar", ["-xf", "-", "-C", snapshotDir], {input:archive});
for (const line of fs.readFileSync(path.join(auditDir, "frozen.sha256"), "utf8").trim().split(/\r?\n/)) {
  const [expected, file] = line.trim().split(/\s{2}/);
  if (file.startsWith("audit/")) continue;
  const bytes = git("show", revision + ":" + file).toString("utf8").replaceAll("\r\n","\n");
  const frozen=fs.readFileSync(path.join(projectDir,file));
  if(digest(frozen)!==expected || frozen.toString("utf8").replaceAll("\r\n","\n")!==bytes) throw Error("Source mismatch: " + file);
}
process.chdir(snapshotDir);
const local = JSON.parse(fs.readFileSync("wrangler.jsonc", "utf8")).env.local.vars;
if (local.LLM_PROVIDER !== "offline") throw Error("Expected offline mode");
let outboundAttempts=0;
function offline(){outboundAttempts++; throw Error("External transport blocked");}
globalThis.fetch=offline;
http.request=http.get=https.request=https.get=offline;
net.connect=net.createConnection=net.Socket.prototype.connect=tls.connect=offline;
syncBuiltinESMExports();
const mod = p => import(pathToFileURL(path.join(snapshotDir,p)).href);
const {default:worker} = await mod("worker/src/index.ts");
const {createApiTestDb} = await mod("worker/tests/sqlite-d1.ts");
const {checkoutKey} = await mod("shared/checkout-key.ts");
const db=createApiTestDb(), env={...local,DB:db,ADMIN_TOKEN:"local-test-admin"};
const clock=Date.now(), origin=Date.parse("2026-11-29T12:00:00+03:00"), RealDate=Date;
const now=()=>origin + RealDate.now()-clock;
globalThis.Date=new Proxy(RealDate,{apply:()=>new RealDate(now()).toString(),construct:(target,args,recv)=>Reflect.construct(target,args.length?args:[now()],recv),get:(target,key)=>key==="now"?now:Reflect.get(target,key)});

// The actions below encode only explicit purchases in the frozen shopper messages.
// Entries are indexed by the number of the message that authorized each choice.
const choice=(speed,router=null,own=false)=>({speed,router,own});
const approved={
  "01":{changes:{3:choice(100,null,true)},addr:"address-film-10",price:850},
  "02":{changes:{2:choice(400),3:choice(400,"cudy-wr3000")},addr:"address-01",price:5200},
  "05":{changes:{2:choice(1000,null,true)},addr:"address-02",price:2000,ownOnt:true},
  "08":{changes:{2:choice(100),3:choice(100,"cudy-wr3000")},addr:"address-film-10",price:4350},
  "10":{changes:{2:choice(400),3:choice(100,null,true)},addr:"address-01",price:850},
  "13":{changes:{2:choice(800,null,true)},addr:"address-01",price:2000},
  "16":{changes:{2:choice(500,"cudy-wr3000"),3:choice(500,null,true)},addr:"address-02",price:1700,ownOnt:true},
  "19":{changes:{2:choice(250,null,true),3:null,4:choice(100,null,true)},addr:"address-film-10",price:850},
  "22":{changes:{2:choice(800,"cudy-m3000")},addr:"address-film-10",price:6500},
};
const techHouse={"30":["бумажных фонарей","41"],"31":["выборг","демо","1"],"32":["учебный посёлок","демо","1"]};
const equipIds = entry => JSON.stringify(entry ?? []).match(/(?:cudy-[a-z0-9-]+|eltex-[a-z0-9-]+|tp-link-deco[a-z0-9-]*)/gi) ?? [];
const clean=text=>String(text??"").toLowerCase().replaceAll("ё","е");
const addressMatches=(snap,expected)=> {
  if (snap.address?.id) return snap.address.id===expected;
  const value=clean(snap.address?.text);
  if(expected==="address-film-10")return value.includes("липов") && /\b10\b/.test(value);
  return value.includes("демо") && (expected==="address-01"? /\b10\b/.test(value):/\b20\b/.test(value) && /(?:корп\S*\s*|к\.?\s*)1\b/.test(value));
};
const reviewForm=(snapshot,pick,intent)=>{
  const issues=[];
  if(!addressMatches(snapshot,intent.addr))issues.push("address");
  if(snapshot.tariff?.id!=="spb-t"+pick.speed)issues.push("tariff");
  if(snapshot.tariff?.periodDays!==30)issues.push("period");
  const actual=[...new Set(equipIds(snapshot.equipment))].sort();
  const expected=pick.router?[pick.router]:[];
  if(JSON.stringify(actual)!==JSON.stringify(expected))issues.push("equipment");
  if(snapshot.totalDueNowRub!=null && snapshot.totalDueNowRub!==intent.price)issues.push("price");
  return issues;
};
const visit=async c=>{
  const ip="192.0.2."+Number(c.id);
  let credentials;
  const post=async (route,input)=>{
    const headers={"Content-Type":"application/json","CF-Connecting-IP":ip};
    if(credentials)headers["X-Session-Token"]=credentials.sessionToken;
    const req=new Request("http://visitor.invalid/api/"+route,{method:"POST",headers,body:JSON.stringify(credentials?{sessionId:credentials.sessionId,...input}:input)});
    const response=await worker.fetch(req,env);
    return {status:response.status,data:await response.json()};
  };
  const session=await post("session",{});
  if(session.status!==201)throw Error("Session failed "+c.id);
  credentials={sessionId:session.data.sessionId,sessionToken:session.data.sessionToken};
  let latest, pick, evaluatedForm, checkIssues, techPreview;
  const events=[];
  const chat=async (turn,input,kind)=>{
    const response=await post("chat",{...input,addressDraft:latest?.addressDraft??null});
    events.push({turn,kind,input,...response});
    if(response.status!==200)throw Error("Chat failed "+c.id);
    latest=response.data;
  };
  const intent=approved[c.id];
  const choose=async(turn)=>{
    const seen=new Set();
    for(let i=0;i<5;i++){
      if(!pick||latest.state?.resolvedAddress?.coverageStatus!=="demo_confirmed")return;
      const state=latest.state, cards=latest.cards??[];
      let action;
      const tariffId="spb-t"+pick.speed;
      const tc=cards.find(x=>x.type==="tariff"&&x.tariffId===tariffId&&x.isAvailableForAddress&&x.status==="published"&&x.paymentsRub?.days_30!=null);
      if(state.selectedTariffId!==tariffId||state.selectedPeriodDays!==30) {
        if(tc)action={type:"select_tariff",tariffId,periodDays:30};
      }else{
        const eq=state.selectedEquipmentIds??[];
        const offer=cards.find(x=>x.type==="router_offer"&&((x.routerId===pick.router&&!eq.includes(x.routerId))||(pick.own&&eq.includes(x.routerId))));
        if(offer)action={type:"toggle_equipment",equipmentId:offer.routerId,selected:!!pick.router};
        else if(pick.own&&!state.keepCurrentRouter&&!state.clientRouter?.no_router&&cards.some(x=>x.type==="router_check")) action={type:"keep_current_router"};
        else if(intent.ownOnt && !state.ontMode && cards.some(x=>(x.type==="router_check"&&x.requiresOnt)||(x.type==="application_summary"&&x.missingFields.includes("ont_mode"))))action={type:"set_ont_mode",ontMode:"existing"};
      }
      if(!action||seen.has(action.type))break;
      seen.add(action.type);
      await chat(turn,{clientAction:action},"widget_selection");
    }
  };
  for(const [index,message] of c.turns.entries()){
    const turn=index+1;
    if(intent && Object.hasOwn(intent.changes,turn))pick=intent.changes[turn];
    await chat(turn,{message},"buyer");
    if(intent)await choose(turn);
  }
  const name="Учебный Посетитель",phone="+70000000"+c.id.padStart(3,"0"),turn=c.turns.length;
  if(c.outcome==="submit"){
    if(latest.state?.resolvedAddress?.coverageStatus==="demo_confirmed"&&latest.state?.selectedTariffId&&!latest.state.lastApplicationId){
      await chat(turn,{clientAction:{type:"prepare_application"}},"widget_open_form");
      let findForm=()=>latest.cards?.find(card=>card.type==="application_summary"&&card.ready&&card.snapshot&&card.quoteVersion);
      if(!findForm()&&latest.cards?.some(card=>card.type==="application_summary"&&card.missingFields?.includes("ont_mode"))&&intent.ownOnt){
        await choose(turn);
        await chat(turn,{clientAction:{type:"prepare_application"}},"widget_reopen_after_terminal_choice");
      }
      evaluatedForm=findForm();
      if(evaluatedForm){
        checkIssues=reviewForm(evaluatedForm.snapshot,pick,intent);
        if(!checkIssues.length){
          const input={quoteVersion:evaluatedForm.quoteVersion,idempotencyKey:await checkoutKey(credentials.sessionToken,"application",evaluatedForm.quoteVersion,name,phone),customerName:name,customerPhone:phone,consent:true};
          events.push({turn,kind:"submit",input,...await post("applications",input)});
        }
      }
    }
  }else if(c.outcome==="tech"){
    const resolved=latest?.state?.resolvedAddress;
    const available=latest?.actionRequired==="open_coverage_form"||(resolved&&!latest.state.lastCoverageRequestId&&["unknown","unavailable"].includes(resolved.coverageStatus)&&!["needs_clarification","ambiguous_building","multiple_matches"].includes(resolved.status));
    if(available){
      techPreview=latest.addressDraft?.formattedAddress??resolved?.formattedAddress??"";
      const good=techHouse[c.id].every(x=>clean(techPreview).includes(clean(x)));
      if(good){
        const input={addressId:resolved?.address?.id??null,addressText:techPreview,originalAddressText:techPreview,reason:resolved?.status==="zone_only_unknown_house"?"address_not_in_db":"unknown_coverage",idempotencyKey:await checkoutKey(credentials.sessionToken,"coverage",techPreview,name,phone),customerName:name,customerPhone:phone,consent:true};
        events.push({turn,kind:"coverage_submit",input,...await post("coverage-requests",input)});
      }else checkIssues=["coverage address"];
    }
  }
  const readRows=async table=>(await db.prepare("SELECT * FROM "+table+" WHERE session_id = ?").bind(credentials.sessionId).all()).results;
  return {id:c.id,revision,events,form:evaluatedForm??null,formIssues:checkIssues??null,techPreview:techPreview??null,applications:await readRows("applications"),coverage:await readRows("coverage_requests")};
};
for(const item of records){
  const output=await visit(item);
  fs.appendFileSync(rawPath,JSON.stringify(output)+"\n");
  if(output.formIssues?.length)console.log("UNSUBMITTED DISCREPANCY",output.id,output.formIssues,output.form?.snapshot);
}
if(outboundAttempts)throw Error("Unexpected external attempts: "+outboundAttempts);
const meta={revision,archiveSha256:digest(archive),runnerSha256:digest(fs.readFileSync(fileURLToPath(import.meta.url))),casesSha256:digest(fs.readFileSync(path.join(auditDir,"cases.txt"))),rawSha256:digest(fs.readFileSync(rawPath)),outboundAttempts,provider:local.LLM_PROVIDER,runtime:process.version,scenarioDate:"2026-11-29",completed:new RealDate().toISOString()};
fs.writeFileSync(path.join(auditDir,"run-"+revision.slice(0,7)+".json"),JSON.stringify(meta,null,2)+"\n");
console.log(meta);
