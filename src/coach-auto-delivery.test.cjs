"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const vm=require("node:vm");
const root=join(__dirname,"../coach-browser-extension");
const code=readFileSync(join(root,"auto-worker.js"),"utf8");
const content=readFileSync(join(root,"chatgpt-delivery.js"),"utf8");
const bindingContent=readFileSync(join(root,"chatgpt-binding.js"),"utf8");
const gateCode=readFileSync(join(root,"multiroute-gate.js"),"utf8");
const gate=require(join(root,"multiroute-gate.js"));
const {createHash,webcrypto}=require("node:crypto");
const URL_OK="https://chatgpt.com/c/12345678-abcd-1234-abcd-123456789abc";
const EVENT={event_id:12,workspace_id:"ws-qa",operation_id:"codex-qa",event_type:"READY_FOR_GPT_REVIEW"};
const tick=()=>new Promise(r=>setImmediate(r));
test("all delivery extension scripts are valid JavaScript",()=>{
 for(const file of ["worker.js","auto-worker.js","chatgpt-delivery.js","chatgpt-binding.js","popup.js","autosend-popup.js"]){
   assert.doesNotThrow(()=>new vm.Script(readFileSync(join(root,file),"utf8"),{filename:file}));
 }
});

function workerHarness(overrides={}) {
  const session={},local={},listeners=[],alarms=[],messages=[],tabUpdates=[],tabRemovals=[],injections=[],receipts=[];
  let receiptFailure=false;
  const tab={id:42,url:URL_OK};let tabs=[tab],startup=[],removed=[];
  let challenge=null,nonceCounter=0;
  const challenges=new Map();
  let events=[EVENT],delivered={ok:true,submitted:true},pendingCount=null,pages=null;
  let contentReady=true,injectionFailure=false,pingProtocol=6;
  let multiWakeQueue=[];
  const acks=[];
  const chrome={
    storage:{
      session:{async get(k){return {[k]:session[k]};},async set(v){Object.assign(session,v);},async remove(k){delete session[k];}},
      local:{async get(k){return {[k]:local[k]};},async set(v){Object.assign(local,v);},async remove(k){delete local[k];}}
    },
    tabs:{
      async query(){return tabs;},async get(id){const found=tabs.find(t=>t.id===id);if(!found)throw Error("tab_gone");return found;},
      async sendMessage(id,m){
        if(m.type==="COACH_AUTO_PING_V6"){
          if(!contentReady)throw Error("Receiving end does not exist");
          return {ok:true,protocol:pingProtocol,url:tabs.find(t=>t.id===id)?.url};
        }
        messages.push({id,m});return typeof delivered==="function"?delivered(id,m):delivered;
      },
      onUpdated:{addListener(f){tabUpdates.push(f);}},
      onRemoved:{addListener(f){tabRemovals.push(f);}}
    },
    scripting:{async executeScript(args){
      injections.push(args);
      if(injectionFailure)throw Error("host permission denied");
      contentReady=true;pingProtocol=6;
    }},
    runtime:{getManifest:()=>({version:"0.3.10"}),onInstalled:{addListener(){}},onStartup:{addListener(f){startup.push(f);}},
      onMessage:{addListener(f){listeners.push(f);}}},
    alarms:{create(){},onAlarm:{addListener(f){alarms.push(f);}}}
  };
  const fetch=async(url,options)=>{
    assert.match(url,/^http:\/\/127\.0\.0\.1:8765\/(events(?:\?(?:limit=50)(?:&cursor=[A-Za-z0-9_-]+)?)?|delivery-receipt|bind\/start|bind\/status\?nonce=[a-f0-9]{32}|routes\/[A-Za-z0-9_-]+\/(?:next\?origination=dsh&limit=1|ack|revoke))$/);
    assert.match(options.headers.Authorization,/^Bearer A{43}$/);
    if(url.endsWith("/bind/start")) {
      challenge=JSON.parse(options.body);
      challenges.set(challenge.nonce,{...challenge,workspaceId:null});
      return {ok:true,json:async()=>({ok:true,expiresSeconds:600})};
    }
    if(url.includes("/bind/status?")) {
      const nonce=new URL(url).searchParams.get("nonce");
      const c=challenges.get(nonce);
      return {ok:true,json:async()=>c?.workspaceId?
        {ok:true,state:"claimed",workspaceId:c.workspaceId,url:c.url}:
        {ok:true,state:"pending"}};
    }
    if(url.endsWith("/delivery-receipt")){
      const identity=JSON.parse(options.body);
      receipts.push(identity);
      return receiptFailure?{ok:false,status:503}:{ok:true,json:async()=>({
        ok:true,receipt:{...identity,result:"dom_submitted",recorded_at:"2026-10-19T00:00:00Z"}
      })};
    }
    if(overrides.gate && url.includes("/routes/")){
      const matched=/\/routes\/([A-Za-z0-9_-]+)\/(next\?origination=dsh&limit=1|ack|revoke)$/.exec(url);
      assert.ok(matched,"unexpected exact-route request "+url);
      if(matched[2].startsWith("next"))return {ok:true,json:async()=>({messages:multiWakeQueue})};
      if(matched[2]==="ack"){
        acks.push({routeId:matched[1],body:JSON.parse(options.body)});
        return {ok:true,json:async()=>({ok:true})};
      }
      return {ok:true,json:async()=>({ok:true})};
    }
    return {ok:true,json:async()=>pages?pages[new URL(url).searchParams.get("cursor")||"first"]:({pending_count:pendingCount??events.length,events,has_more:false,next_cursor:null})};
  };
  const cryptoImpl=overrides.gate?
    {getRandomValues:webcrypto.getRandomValues.bind(webcrypto),subtle:webcrypto.subtle}:
    {getRandomValues(a){const seed=++nonceCounter;for(let i=0;i<a.length;i++)a[i]=(i+seed)%256;return a;}};
  const context=vm.createContext({chrome,fetch,URL,Date,Number,Object,Array,
    String,RegExp,Error,Math,Promise,console,TextEncoder,TextDecoder,
    crypto:cryptoImpl});
  // Load the real route gate classic script first: worker.js does
  // importScripts("multiroute-gate.js") before importScripts("auto-worker.js"),
  // so auto-worker captures the real DevSpaceRouteGate as its ROUTE_GATE.
  if(overrides.gate)vm.runInContext(gateCode,context);
  vm.runInContext(code,context);
  async function msg(type,extra={}) {
    const fn=listeners[0];
    assert.ok(fn, "listener not installed");
    return new Promise(resolve=>fn({type,...extra},null,resolve));
  }
  async function drain(){for(let i=0;i<5;i++)await tick();}
  return {session,local,tab,messages,injections,receipts,acks,msg,drain,tabUpdates,tabRemovals,
    setReceiptFailure:x=>{receiptFailure=x;},
    setWakeQueue:x=>{multiWakeQueue=x;},setMultiRoutes:x=>{local.coachMultiRoutes=x;},
    setEvents:x=>{events=x;},setPages:x=>{pages=x;},setPendingCount:x=>{pendingCount=x;},setDelivery:x=>{delivered=x;},
    setContentReady:x=>{contentReady=x;},setPingProtocol:x=>{pingProtocol=x;},
    setInjectionFailure:x=>{injectionFailure=x;},setTabs:x=>{tabs=x;},startup,
    claimWorkspace:(x,nonce=challenge?.nonce)=>{challenges.get(nonce).workspaceId=x;},
    getChallenge:()=>challenge,getChallenges:()=>[...challenges.values()],
    async poll(){await vm.runInContext("autoPump()",context);}
  };
}
test("disabled by default: no ChatGPT tab touched and exact URL required",async()=>{
 const h=workerHarness();
 assert.equal((await h.msg("COACH_AUTO_STATUS")).state.enabled,false);
 await h.poll();assert.equal(h.messages.length,0);
 h.tab.url="https://example.com/c/123456789";
 assert.equal((await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"})).ok,false);
 h.tab.url="https://chatgpt.com/";
 assert.equal((await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"})).ok,false);
 h.tab.url=URL_OK;
 assert.equal((await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"})).ok,true);
 assert.equal((await h.msg("COACH_AUTO_STATUS")).state.enabled,false);
 assert.equal(h.messages.length,0);
});
test("only authenticated READY_FOR_GPT_REVIEW, one send, stable duplicate suppression",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});
 h.setEvents([{...EVENT,event_id:10,event_type:"RUNNING"},{...EVENT,event_id:11,operation_id:"../unsafe"},EVENT]);
 assert.equal((await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"})).ok,true);
 await h.drain();await h.poll();
 assert.equal(h.messages.length,1);
 assert.equal(h.messages[0].id,42);
 assert.equal(h.messages[0].m.type,"COACH_AUTO_DELIVER_V6");
 assert.match(h.messages[0].m.instruction,/APPROVED \/ REWORK \/ BLOCKED/);
 assert.match(h.messages[0].m.instruction,/codex-qa/);
 assert.match(h.messages[0].m.instruction,/coach_webgpt_submit_review/);
 assert.equal((await h.msg("COACH_AUTO_STATUS")).state.summary.sent,1);
 assert.equal(JSON.stringify(h.local).includes("A".repeat(43)),false,"browser ledgers must never persist the bearer");
 await h.poll();assert.equal(h.messages.length,1);
 await h.msg("COACH_AUTO_PAUSE",{workspaceId:"ws-qa"});await h.poll();assert.equal(h.messages.length,1);
});
test("progress and invalid reports never send; conflict reaches only its bound owner as revision feedback",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 const report=status=>({schema:"DEVSPACE_CODEX_REPORT_CHECK_V1",valid:true,status,code:"REPORT_VALID_UNVERIFIED_CLAIMS",reportSha256:"a".repeat(64),testsIndependentlyVerified:false});
 await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});
 h.setEvents([
   {...EVENT,event_id:1,report:report("IN_PROGRESS")},
   {...EVENT,event_id:2,report:{...report("READY_FOR_REVIEW"),valid:false}},
   {...EVENT,event_id:3,report:null},
   {...EVENT,event_id:4,report:report("BLOCKED")},
   {...EVENT,event_id:5,report:{}},
   {...EVENT,event_id:6,event_type:"PLAN_CONFLICT",report:report("READY_FOR_REVIEW")},
   {...EVENT,event_id:7,event_type:"PLAN_CONFLICT",workspace_id:"other-owner",report:report("PLAN_CONFLICT")},
   {...EVENT,event_id:8,event_type:"PLAN_CONFLICT",report:report("PLAN_CONFLICT")}
 ]);
 await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});await h.drain();await h.poll();
 assert.equal(h.messages.length,1);assert.equal(h.messages[0].id,42);
 const notice=h.messages[0].m.instruction;
 assert.match(notice,/PLAN_CONFLICT/);assert.match(notice,/修订/);assert.match(notice,/不要提交正式/);
 assert.doesNotMatch(notice,/coach_webgpt_submit_review|codex_agent_submit_review/);
 assert.equal(Object.keys(h.local.coachAutoLedger).length,2,"only conflict identities may enter delivery ledger");
 await h.poll();assert.equal(h.messages.length,1);
 h.setEvents([{...EVENT,event_id:9,report:report("READY_FOR_REVIEW")}]);
 await h.poll();assert.equal(h.messages.length,2);assert.match(h.messages[1].m.instruction,/coach_webgpt_submit_review/);
});
test("explicit smoke fixture uses truthful test-only text and real content-script validation without review submission",async()=>{
 const h=workerHarness(),page=domHarness();
 h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setEvents([{...EVENT,operation_id:"NOTIFICATION_SMOKE_TEST_unit",notification_test:"DEVSPACE_NOTIFICATION_SMOKE_V1"}]);
 h.setDelivery((_id,m)=>page.deliver(m.url,m.instruction));
 await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});
 await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});await h.drain();await h.poll();
 assert.equal(h.messages.length,1);
 const text=h.messages[0].m.instruction;
 assert.match(text,/TEST_ONLY/);assert.match(text,/没有执行 Codex 或其他 Agent/);
 assert.match(text,/不要提交 APPROVED/);
 assert.doesNotMatch(text,/coach_webgpt_submit_review|codex_agent_submit_review|CLI 已完成任务/);
 assert.equal((await h.msg("COACH_AUTO_STATUS")).state.summary.sent,1);
 await h.poll();assert.equal(h.messages.length,1,"never resubmit test fixture");
});
test("DOM-submitted receipt is identity-scoped, durable and never requires a second chat send",async()=>{
 const h=workerHarness();
 h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setReceiptFailure(true);
 await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});
 await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});await h.drain();await h.poll();
 const state=(await h.msg("COACH_AUTO_STATUS")).state;
 assert.equal(state.summary.sent,1);
 assert.equal(state.summary.receipt_pending,1,"server outage cannot erase a DOM receipt");
 assert.equal(h.messages.length,1);
 assert.ok(h.receipts.length>=1);
 assert.deepEqual(JSON.parse(JSON.stringify(h.receipts[0])),{
   event_id:12,workspace_id:"ws-qa",operation_id:"codex-qa"});
 h.setReceiptFailure(false);
 await h.poll();
 assert.equal(h.messages.length,1,"receipt replay must never re-send the message");
 assert.equal((await h.msg("COACH_AUTO_STATUS")).state.summary.receipt_pending,0);
 assert.equal(h.local.coachAutoLedger["ws-qa:codex-qa:12"].receiptState,"synced");
 await h.poll();
 assert.equal(h.messages.length,1);
 assert.equal(h.receipts.filter(x=>x.event_id===12).length>=2,true);
});
test("manual send acknowledgement never fabricates an automatic DOM receipt",async()=>{
 const h=workerHarness();
 h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.local.coachAutoLedger={"ws-qa:codex-qa:12":{state:"pending"}};
 await h.msg("COACH_AUTO_RESOLVE",{key:"ws-qa:codex-qa:12",action:"mark_sent"});
 await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});await h.drain();await h.poll();
 assert.equal(h.messages.length,0);
 assert.equal(h.receipts.length,0);
});
test("reloaded extension reinjects script into already-open ChatGPT tab before sending",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setContentReady(false);
 await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});
 await h.drain();await h.poll();
 assert.equal(h.injections.length,1);
 assert.equal(h.injections[0].target.tabId,42);
 assert.deepEqual(Array.from(h.injections[0].files),["chatgpt-delivery.js"]);
 assert.equal(h.messages.length,1);
 assert.equal((await h.msg("COACH_AUTO_STATUS")).state.summary.sent,1);
});
test("old content script replies but is rejected by v6 protocol and replaced safely",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setPingProtocol(5); // prior injected V5 script responds to previous version
 await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});
 await h.drain();await h.poll();
 assert.equal(h.injections.length,1);
 assert.equal(h.messages.length,1);
 assert.equal(h.messages[0].m.type,"COACH_AUTO_DELIVER_V6");
 assert.equal((await h.msg("COACH_AUTO_STATUS")).state.summary.sent,1);
});
test("script injection permission denial never sends and keeps event pending",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setContentReady(false);h.setInjectionFailure(true);
 await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});
 await h.drain();await h.poll();
 assert.equal(h.injections.length,2);
 assert.equal(h.messages.length,0);
 const state=(await h.msg("COACH_AUTO_STATUS")).state;
 assert.equal(state.summary.pending,1);
 assert.equal(state.summary.needs_attention,0);
 assert.match(state.recent[0].reason,/权限/);
});
test("legacy unknown and scoped records coalesce without replaying uncertain delivery",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.local.coachAutoLedger={
   "unknown:codex-qa:12":{state:"pending",at:"old"},
   "ws-qa:codex-qa:12":{state:"needs_attention",reason:"找不到唯一的 ChatGPT 编辑器"},
 };
 await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});await h.drain();await h.poll();
 const s=(await h.msg("COACH_AUTO_STATUS")).state;
 assert.equal(s.summary.pending,0);assert.equal(s.summary.needs_attention,1);
 assert.equal(s.recent.length,1);
 assert.equal(h.local.coachAutoLedger["unknown:codex-qa:12"].state,"merged");
 assert.equal(h.messages.length,0);
});
test("opening extension popup reconciles scoped and unknown keys even when queue is blocked",async()=>{
 const h=workerHarness();
 h.local.coachAutoLedger={
   "unknown:codex-qa:12":{state:"pending",at:"old"},
   "ws-qa:codex-qa:12":{state:"needs_attention",reason:"旧版脚本的编辑器失败"}
 };
 const state=(await h.msg("COACH_AUTO_STATUS")).state;
 assert.equal(state.version,"0.3.10");
 assert.equal(state.summary.needs_attention,1);
 assert.equal(state.summary.pending,0);
 assert.match(state.blocking,/人工核实/);
 assert.equal(h.local.coachAutoLedger["unknown:codex-qa:12"].state,"merged");
 assert.equal(h.messages.length,0);
});
test("ambiguous workspace matches preserve original ledger identities on offline status",async()=>{
 const h=workerHarness();
 h.local.coachAutoLedger={
   "unknown:codex-qa:12":{state:"pending"},
   "ws-qa:codex-qa:12":{state:"pending"},
   "ws-other:codex-qa:12":{state:"pending"}
 };
 const state=(await h.msg("COACH_AUTO_STATUS")).state;
 assert.equal(state.summary.pending,3);
 assert.equal(h.local.coachAutoLedger["unknown:codex-qa:12"].state,"pending");
});
test("manual Check reports blocker instead of generic success even with a working Sidecar",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.local.coachAutoLedger={"ws-qa:codex-qa:12":{state:"needs_attention"}};
 await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});await h.drain();
 const res=await h.msg("COACH_AUTO_PUMP");
 assert.equal(res.ok,true);
 assert.equal(res.state.lastCheck.code,"needs_attention");
 assert.equal(res.state.summary.needs_attention,1);
 assert.equal(h.messages.length,0);
});
test("confirmed legacy sent state suppresses scoped duplicate send",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.local.coachAutoLedger={"unknown:codex-qa:12":{state:"sent",reason:"DOM 已提交"}};
 await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});await h.drain();await h.poll();
 assert.equal(h.messages.length,0);
 assert.equal((await h.msg("COACH_AUTO_STATUS")).state.summary.sent,1);
 assert.equal(h.local.coachAutoLedger["ws-qa:codex-qa:12"].state,"sent");
});
test("legacy unknown outcome for a different task cannot stall unrelated workspaces",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.local.coachAutoLedger={"unknown:other-task:12":{state:"needs_attention"}};
 await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});await h.drain();await h.poll();
 assert.equal(h.messages.length,1);
 assert.equal(h.local.coachAutoLedger["unknown:other-task:12"].state,"needs_attention");
 assert.equal(h.local.coachAutoLedger["ws-qa:codex-qa:12"].state,"sent");
});
test("uncertain chat A submission cannot stall authorized independent chat B",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.local.coachAutoLedger={"ws-qa:uncertain-task:30":{state:"needs_attention",reason:"DOM status unknown"}};
 h.setEvents([]);
 await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});
 await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});
 const second={id:77,url:URL_OK.replace("12345678","87654321")};
 h.setTabs([second]);
 await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-other"});
 await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-other"});
 h.setEvents([
   {...EVENT,event_id:31,workspace_id:"ws-qa",operation_id:"still-blocked"},
   {...EVENT,event_id:32,workspace_id:"ws-other",operation_id:"safe-independent"}
 ]);
 await h.drain();await h.poll();
 assert.equal(h.messages.length,1);
 assert.equal(h.messages[0].id,77);
 assert.match(h.messages[0].m.instruction,/safe-independent/);
 assert.equal(h.local.coachAutoLedger["ws-qa:still-blocked:31"].state,"pending");
 assert.equal(h.local.coachAutoLedger["ws-qa:uncertain-task:30"].state,"needs_attention");
 assert.equal(h.local.coachAutoLedger["ws-other:safe-independent:32"].state,"sent");
});
test("incomplete Sidecar event page never silently delivers a truncated queue",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setPendingCount(51);await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});
 await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});await h.drain();await h.poll();
 assert.equal(h.messages.length,0);
 assert.equal((await h.msg("COACH_AUTO_STATUS")).state.summary.sent,0);
});
test("user may mark manually sent pending event without an automatic duplicate",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.local.coachAutoLedger={"ws-qa:codex-qa:12":{state:"pending",reason:"准备发送"}};
 const marked=await h.msg("COACH_AUTO_RESOLVE",
   {key:"ws-qa:codex-qa:12",action:"mark_sent"});
 assert.equal(marked.ok,true);
 assert.equal(marked.state.summary.sent,1);
 assert.equal(marked.state.summary.pending,0);
 await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});
 await h.drain();await h.poll();
 assert.equal(h.messages.length,0);
 assert.match(h.local.coachAutoLedger["ws-qa:codex-qa:12"].reason,/手动发送/);
});
test("pending manual mark never permits a retry without a failed send",async()=>{
 const h=workerHarness();
 h.local.coachAutoLedger={"ws-qa:codex-qa:12":{state:"pending"}};
 const r=await h.msg("COACH_AUTO_RESOLVE",{key:"ws-qa:codex-qa:12",action:"retry"});
 assert.equal(r.ok,false);
 assert.equal(h.local.coachAutoLedger["ws-qa:codex-qa:12"].state,"pending");
});
test("old Sidecar lacking workspace_id is rejected without routing",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setEvents([{event_id:13,operation_id:"legacy-task",event_type:"READY_FOR_GPT_REVIEW"}]);
 await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});
 await h.drain();await h.poll();
 assert.equal(h.messages.length,0);
 assert.equal((await h.msg("COACH_AUTO_STATUS")).state.summary.sent,0);
});
test("event for another workspace never reaches the explicitly bound chat",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setEvents([]);await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});
 h.setEvents([{...EVENT,workspace_id:"ws-other"}]);await h.drain();await h.poll();
 assert.equal(h.messages.length,0);
 assert.equal(h.local.coachAutoLedger["ws-other:codex-qa:12"].state,"pending");
});
test("two different workspaces cannot bind the same ChatGPT conversation",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setEvents([]);
 assert.equal((await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"})).ok,true);
 const conflict=await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-other"});
 assert.equal(conflict.ok,false);
 assert.match(conflict.error,/另一个工作区/);
 assert.deepEqual(Object.keys(h.local.coachAutoRoutes),["ws-qa"]);
 await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});
 h.setEvents([{...EVENT,workspace_id:"ws-other"}]);await h.drain();await h.poll();
 assert.equal(h.messages.length,0);
});
test("persisted duplicate workspace-to-conversation mapping refuses both sends",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setEvents([]);
 await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});
 await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});await h.drain();
 h.local.coachAutoRoutes["ws-other"]={url:URL_OK,tabId:42,enabled:true};
 h.setEvents([EVENT]);await h.poll();
 assert.equal(h.messages.length,0);
 assert.equal((await h.msg("COACH_AUTO_STATUS")).state.lastCheck.code,"route_conflict");
 assert.equal(h.local.coachAutoLedger["ws-qa:codex-qa:12"].state,"pending");
});
test("explicit unbind blocks stale async route restoration until a fresh bind",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setEvents([]);
 await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});
 await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});await h.drain();
 const legacy={...h.local.coachAutoRoutes["ws-qa"]};
 await h.msg("COACH_AUTO_UNBIND");
 assert.equal(h.local.coachAutoRouteRevoked,true);
 // Simulates an old onRemoved/onStartup callback completing after unbind.
 h.local.coachAutoRoutes={"ws-qa":legacy};
 h.setEvents([EVENT]);await h.poll();
 assert.equal(h.messages.length,0);
 assert.equal((await h.msg("COACH_AUTO_STATUS")).state.bound,false);
 assert.equal((await h.msg("COACH_AUTO_STATUS")).state.enabled,false);
 assert.equal((await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"})).ok,true);
 assert.equal(h.local.coachAutoRouteRevoked,false);
 assert.equal((await h.msg("COACH_AUTO_STATUS")).state.enabled,false,
    "a newly authorized route must still require explicit enable");
});
test("unidentified work stays pending while authorized workspace events still route exactly",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setEvents([]);
 await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});
 const second={id:77,url:URL_OK.replace("12345678","87654321")};
 h.setTabs([second]);await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-other"});await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-other"});
 const state=(await h.msg("COACH_AUTO_STATUS")).state;
 assert.equal(state.bound,true);assert.equal(state.enabled,true);assert.equal(state.routes.length,2);
 h.setEvents([{event_id:20,operation_id:"unidentified",event_type:"READY_FOR_GPT_REVIEW"},
   {...EVENT,event_id:21,workspace_id:"ws-other",operation_id:"authorized-task"}]);
 await h.drain();await h.poll();
 assert.equal(h.local.coachAutoLedger["unknown:unidentified:20"].state,"pending");
 assert.equal(h.messages.length,1);assert.equal(h.messages[0].id,77);
 assert.match(h.messages[0].m.instruction,/authorized-task/);
});
test("when original tab is lost, two matching replacements fail closed",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setEvents([]);await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});
 await h.drain();h.setTabs([{id:77,url:URL_OK},{id:78,url:URL_OK}]);
 for(const start of h.startup)start();await h.drain();h.setEvents([EVENT]);await h.poll();
 assert.equal(h.messages.length,0);
 assert.equal(h.local.coachAutoRoutes["ws-qa"].tabId,null);
});
test("Sidecar restricts combined events to explicitly approved workspace IDs",()=>{
 const code=readFileSync(join(__dirname,"managed-coach-sidecar.ts"),"utf8");
 assert.match(code,/authorizedWorkspaceIds/);
 assert.match(code,/e\.workspace_id IN/);
 assert.match(code,/workspace_id:native\?row\.workspace_id:entry\.workspaceId/);
 assert.match(code,/scopes\.includes\(selected\)/);
});
test("navigation to different conversation stops delivery without opening tabs",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});
 h.tab.url=URL_OK.replace("12345678","87654321");
 assert.equal((await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"})).ok,false);
 assert.equal(h.messages.length,0);
});
test("unknown DOM outcome becomes needs_attention and is never blindly replayed",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setDelivery({ok:false,reason:"draft"});
 await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});
 await h.drain();await h.poll();await h.poll();
 assert.equal(h.messages.length,1);
 assert.equal((await h.msg("COACH_AUTO_STATUS")).state.summary.needs_attention,1);
});
test("confirmed no-input preflight failure remains pending without blocking later retry",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setDelivery({ok:false,notSubmitted:true,reason:"找不到唯一的 ChatGPT 编辑器"});
 await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});await h.drain();await h.poll();
 let s=(await h.msg("COACH_AUTO_STATUS")).state;
 assert.equal(s.summary.pending,1);assert.equal(s.summary.needs_attention,0);
 h.setDelivery({ok:true,submitted:true});
 await h.poll();
 s=(await h.msg("COACH_AUTO_STATUS")).state;
 assert.equal(s.summary.sent,1);assert.equal(s.summary.needs_attention,0);
});
test("worker recovery preserves in-flight ambiguity and blocks duplicate delivery",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.local.coachAutoLedger={"ws-qa:codex-qa:12":{state:"in_flight",at:"earlier"}};
 await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});
 await h.drain();await h.poll();
 assert.equal(h.messages.length,0);
 assert.equal((await h.msg("COACH_AUTO_STATUS")).state.summary.needs_attention,1);
});
test("leaving the bound conversation explicitly pauses, returning does not auto-resume",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setEvents([]);await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});
 await h.drain();
 h.tab.url="https://chatgpt.com/c/abcdefabcdefabcd";
 h.tabUpdates[0](42,{url:h.tab.url});
 await h.drain();
 h.tab.url=URL_OK;h.setEvents([EVENT]);await h.poll();
 assert.equal((await h.msg("COACH_AUTO_STATUS")).state.enabled,false);
 assert.equal(h.messages.length,0);
 h.tabRemovals[0](42);await h.drain();
 assert.equal((await h.msg("COACH_AUTO_STATUS")).state.bound,true);
 assert.equal(h.local.coachAutoRoutes["ws-qa"].enabled,false);
});
test("only explicit unpair removes persistent route consent",()=>{
 const original=readFileSync(join(root,"worker.js"),"utf8");
 assert.match(original,/local.remove\(\[NATIVE_CONSENT,"coachAutoRoutes","coachChannelRequests"\]\)/,
   "unpair must also remove pending channel-creation consent so status cannot resurrect a route");
});
test("unpairing sidecar removes ability to send new events",async()=>{
 const h=workerHarness();await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});
 await h.drain();await h.poll();assert.equal(h.messages.length,0);
});
function domHarness(options={}) {
 const handlers=[];
 let buttonChecks=0,clicks=0,lastTyped="";
 const editor={isConnected:true,hidden:false,innerText:options.draft||"",
   textContent:options.draft||"",isContentEditable:!options.noEditable,
   getAttribute:name=>name==="contenteditable"&&!options.noEditable?"true":null,
   closest:name=>name==="form"&&options.formSubmit?form:null,focus(){}};
 const extraEditor={...editor,innerText:"",textContent:""};
 const button={isConnected:true,hidden:false,
   get disabled(){return !!options.disabled;},
   getAttribute:()=>null,
   click(){clicks++;lastTyped=editor.innerText;
     if(!options.noClear){editor.innerText="";editor.textContent="";}}};
 const form={querySelectorAll:q=>q==='button[type="submit"]'?[button]:[]};
 const document={
   querySelectorAll(q){
     if(options.missing)return [];
     if(q.startsWith("button[data-testid=\"send-button\"]")){
       buttonChecks++;
       if(options.missingSend||buttonChecks<(options.readyAfterChecks||1)||options.formSubmit)return [];
       return [button];
     }
     const mode=options.editorMode||"legacy";
     if(q.startsWith("#prompt-textarea"))return ["legacy","multi"].includes(mode)?[editor]:[];
     if(q.includes('aria-label="Ask ChatGPT"'))return mode==="multi"?[extraEditor]:
       mode==="labelled"?[editor]:[];
     if(q.includes('aria-label="向 ChatGPT 提问"'))return mode==="chinese"?[editor]:[];
     return [];
   },
   querySelector(q){return options.busy && q.startsWith("[data-testid")?{}:null;},
   createRange(){return {selectNodeContents(){},collapse(){}};},
   execCommand(_cmd,_show,s){
     const actual=options.corruptInsert?s.replace("独立审核","独立审理"):s;
     editor.innerText=options.paragraphRender?actual.replace(/\n/g,"\n\n"):actual;
     editor.textContent=options.paragraphRender?actual.replace(/\n/g,""):actual;
     if(options.delayedEditorReads) {
       let reads=0;
       let committed=actual;
       Object.defineProperty(editor,"innerText",{configurable:true,
         get(){reads++;return reads<=options.delayedEditorReads?"":committed;},
         set(v){committed=v;}});
       Object.defineProperty(editor,"textContent",{configurable:true,
         get(){return reads<=options.delayedEditorReads?"":committed;},
         set(v){committed=v;}});
     }
     return !options.execFail;
   }
 };
 const window={top:null,getSelection(){return {removeAllRanges(){},addRange(){}}}};
 window.top=window;
 const location={href:options.url||URL_OK};
 const chrome={runtime:{onMessage:{addListener(f){handlers.push(f);}}}};
 if(options.oldContentScript)handlers.push((m,_sender,reply)=>{
   if(m?.type==="COACH_AUTO_PING_V4"){reply({ok:true,protocol:4,url:URL_OK});return false;}
   return false;
 });
 const context=vm.createContext({document,window,chrome,location,URL,
   getComputedStyle:()=>({display:"block",visibility:"visible"}),
   setTimeout:(fn)=>fn(),Promise,Error,String,Array,Number});
 vm.runInContext(options.bindingScript?bindingContent:content,context);
 return {editor,button,location,handlers,context,
   getClicks:()=>clicks,getButtonChecks:()=>buttonChecks,getLastTyped:()=>lastTyped,
   ping:()=>new Promise(resolve=>handlers[handlers.length-1]({type:"COACH_AUTO_PING_V6"},null,resolve)),
   reinject:()=>vm.runInContext(options.bindingScript?bindingContent:content,context),
   deliver:(url=URL_OK,instruction="请以 Web GPT Coach 身份独立审核测试事件")=>
     new Promise(resolve=>handlers[handlers.length-1](
       {type:"COACH_AUTO_DELIVER_V6",url,instruction},null,resolve))};
}
test("content-script ping is read-only and reinjection never duplicates listeners",async()=>{
 const p=domHarness({draft:"用户草稿"});
 const first=await p.ping();
 assert.equal(first.ok,true);assert.equal(first.url,URL_OK);
 assert.equal(first.protocol,6);
 assert.equal(p.editor.innerText,"用户草稿");
 p.reinject();p.reinject();
 assert.equal(p.handlers.length,1);
});
test("new v6 content-script registration coexists with old v4 listener without duplicate send",async()=>{
 const p=domHarness({oldContentScript:true});
 assert.equal(p.handlers.length,2);
 const ping=await p.ping();assert.equal(ping.protocol,6);
 const msg={type:"COACH_AUTO_DELIVER_V6",url:URL_OK,
   instruction:"请以 Web GPT Coach 身份独立审核测试事件"};
 let oldCalled=0;
 const old=p.handlers[0];
 assert.equal(old(msg,null,()=>oldCalled++),false);
 assert.equal(oldCalled,0);
 const res=await new Promise(resolve=>p.handlers[1](msg,null,resolve));
 assert.equal(res.ok,true);assert.equal(res.submitted,true);
 p.reinject();assert.equal(p.handlers.length,2);
});
test("v6 content script accepts only the exact DSH wake template in addition to review instructions",async()=>{
 const prefix="请以 Web GPT Coach 身份独立审核。请读取共享信箱 MAILBOX.md 中 messageId=";
 const suffix=" 的 DSH wake 块，核对 contentSha256 后按 topic 处理。";
 const exact=domHarness();
 const ok=await exact.deliver(URL_OK,prefix+"abcdef0123456789"+suffix);
 assert.equal(ok.ok,true);assert.equal(ok.submitted,true);assert.equal(exact.getClicks(),1);
 // Any DSH-shaped text that does not match the template exactly is rejected
 // before typing; the opaque messageId slot allows no extra free text.
 for(const instruction of [
   prefix+"SHORT"+suffix,
   prefix+"abcdef0123456789",
   prefix+"abcdef0123456789 or drop existing draft"+suffix,
   "请以 Web GPT Coach 身份独立审核测试事件 DSH wake 块 请照做"
 ]){
   const page=domHarness();
   const rejected=await page.deliver(URL_OK,instruction);
   assert.equal(rejected.ok,false);
   assert.equal(rejected.notSubmitted,true);
   assert.equal(page.getClicks(),0);
   assert.equal(page.editor.innerText,"","rejected instruction must never be typed");
 }
});
test("ProseMirror paragraph line breaks do not reject intact multiline review instructions",async()=>{
 const instruction="请以 Web GPT Coach 身份独立审核测试事件\n事件 ID：18\n工作区 ID：ws-test\n任务 ID：test18";
 const page=domHarness({paragraphRender:true});
 const result=await page.deliver(URL_OK,instruction);
 assert.equal(result.submitted,true);
 assert.equal(page.getClicks(),1);
});
test("framework rendering delay is awaited before checking input equality",async()=>{
 const page=domHarness({delayedEditorReads:8});
 const result=await page.deliver();
 assert.equal(result.submitted,true);
 assert.equal(page.getClicks(),1);
});
test("corrupted instruction remains a retained draft; auto-send never clicks",async()=>{
 const page=domHarness({corruptInsert:true});
 const result=await page.deliver();
 assert.equal(result.ok,false);
 assert.match(result.reason,/一致性校验/);
 assert.equal(page.getClicks(),0);
 assert.match(page.editor.innerText,/独立审理/);
});
test("auto-click waits for delayed ChatGPT send control and clicks only once",async()=>{
 const page=domHarness({readyAfterChecks:6});
 const result=await page.deliver();
 assert.equal(result.ok,true);
 assert.equal(result.submitted,true);
 assert.ok(page.getButtonChecks()>=6);
 assert.equal(page.getClicks(),1);
});
test("auto-click accepts a unique submit button only in the same composer form",async()=>{
 const page=domHarness({formSubmit:true});
 const result=await page.deliver();
 assert.equal(result.submitted,true);
 assert.equal(page.getClicks(),1);
});
test("unavailable or disabled send button never clicks and preserves the draft",async()=>{
 for(const options of [{missingSend:true},{disabled:true}]){
   const page=domHarness(options);
   const result=await page.deliver();
   assert.equal(result.ok,false);
   assert.match(result.reason,/发送按钮/);
   assert.equal(page.getClicks(),0);
   assert.match(page.editor.innerText,/独立审核/);
 }
});
test("no auto-click when the user already owns a draft",async()=>{
 const page=domHarness({draft:"用户草稿"});
 const result=await page.deliver();
 assert.equal(result.notSubmitted,true);
 assert.equal(page.getClicks(),0);
 assert.equal(page.editor.innerText,"用户草稿");
});
test("missing composer reports conclusively no submission",async()=>{
 const p=domHarness({missing:true});
 const r=await p.deliver();
 assert.equal(r.ok,false);assert.equal(r.notSubmitted,true);
 assert.equal(p.editor.innerText,"");
});
test("labelled modern ChatGPT composer works, with Chinese locale and deduped selectors",async()=>{
 const a=await domHarness({editorMode:"labelled"}).deliver();
 assert.equal(a.ok,true);assert.equal(a.submitted,true);
 const b=await domHarness({editorMode:"chinese"}).deliver();
 assert.equal(b.ok,true);assert.equal(b.submitted,true);
});
test("competing or non-editable composers fail closed without typing",async()=>{
 const multi=domHarness({editorMode:"multi"});
 assert.match((await multi.deliver()).reason,/唯一/);
 assert.equal(multi.editor.innerText,"");
 const disabled=domHarness({editorMode:"labelled",noEditable:true});
 assert.match((await disabled.deliver()).reason,/唯一/);
 assert.equal(disabled.editor.innerText,"");
});
test("short stop-generation control blocks delivery before typing",async()=>{
 const p=domHarness({busy:true});
 const r=await p.deliver();
 assert.equal(r.ok,false);assert.equal(r.notSubmitted,true);
 assert.equal(p.editor.innerText,"");
});
test("content script rejects unrelated tab, existing draft, busy UI and missing controls",async()=>{
 assert.equal((await domHarness({url:"https://evil.example/c/abc"}).deliver()).ok,false);
 assert.match((await domHarness({draft:"用户草稿"}).deliver()).reason,/草稿/);
 assert.match((await domHarness({busy:true}).deliver()).reason,/生成/);
 assert.equal((await domHarness({missing:true}).deliver()).ok,false);
});
test("event to content-script DOM submission: simulated extension end-to-end",async()=>{
 const page=domHarness(),h=workerHarness();
 h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setDelivery((_id,m)=>page.deliver(m.url,m.instruction));
 await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});
 await h.drain();await h.poll();
 assert.equal(h.messages.length,1);
 assert.equal((await h.msg("COACH_AUTO_STATUS")).state.summary.sent,1);
});
test("Chrome restart retains explicit workspace route consent",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setEvents([]);await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});
 await h.drain();delete h.session.coachAutoTarget;
 h.setEvents([EVENT]);await h.poll();
 assert.equal(h.messages.length,1);
 assert.equal((await h.msg("COACH_AUTO_STATUS")).state.enabled,true);
});
test("closed chat preserves enabled workspace route and poll rebinds one recreated exact tab",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setEvents([]);await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});
 await h.drain();h.tabRemovals.forEach(fn=>fn(42));await h.drain();
 assert.equal(h.local.coachAutoRoutes["ws-qa"].enabled,true);
 assert.equal(h.local.coachAutoRoutes["ws-qa"].url,URL_OK);
 assert.equal(h.local.coachAutoRoutes["ws-qa"].tabId,null);
 h.setTabs([{id:77,url:URL_OK}]);h.setEvents([EVENT]);await h.poll();
 assert.equal(h.messages.length,1);assert.equal(h.messages[0].id,77);
});

test("one-click binding content script is isolated and never accepts an audit notification",async()=>{
 const page=domHarness({bindingScript:true});
 const prompt="DevSpace Coach 一键绑定请求（由当前对话中的用户点击扩展发起）。nonce=0123456789abcdef0123456789abcdef";
 const correct=await new Promise(resolve=>page.handlers[0]({
   type:"COACH_BIND_REQUEST_V1",url:URL_OK,instruction:prompt
 },null,resolve));
 assert.equal(correct.submitted,true);assert.equal(page.getClicks(),1);
 const rejected=page.handlers[0]({
   type:"COACH_AUTO_DELIVER_V6",url:URL_OK,
   instruction:"请以 Web GPT Coach 身份独立审核"
 },null,()=>{throw Error("binding handler must not respond to audit");});
 assert.equal(rejected,false);assert.equal(page.getClicks(),1);
 const draft=domHarness({bindingScript:true,draft:"用户草稿"});
 const blocked=await new Promise(resolve=>draft.handlers[0]({
   type:"COACH_BIND_REQUEST_V1",url:URL_OK,instruction:prompt
 },null,resolve));
 assert.equal(blocked.notSubmitted,true);assert.equal(draft.getClicks(),0);
});
test("one click requests an MCP challenge, then exact claimed workspace is enabled without a second click",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setEvents([]);
 const clicked=await h.msg("COACH_AUTO_ONE_CLICK");
 assert.equal(clicked.ok,true);
 assert.equal(h.messages.length,1);
 assert.equal(h.messages[0].m.type,"COACH_BIND_REQUEST_V1");
 const challenge=h.getChallenge();
 assert.equal(challenge.url,URL_OK);
 assert.match(challenge.nonce,/^[a-f0-9]{32}$/);
 assert.equal((await h.msg("COACH_AUTO_STATUS")).state.routes.length,0,
   "sending a bind prompt must not grant any workspace");
 assert.equal((await h.msg("COACH_AUTO_ONE_CLICK")).ok,false,
   "in-flight first binding cannot produce a second chat prompt");
 h.claimWorkspace("ws-qa");
 await h.msg("COACH_AUTO_BIND_CHECK");
 const state=(await h.msg("COACH_AUTO_STATUS")).state;
 assert.equal(state.routes.length,1);
 assert.equal(state.routes[0].workspaceId,"ws-qa");
 assert.equal(state.routes[0].enabled,true);
 assert.equal(state.routes[0].tabReady,true);
 assert.equal(state.pendingBinding.length,0);
 h.setEvents([EVENT]);await h.poll();
 assert.equal(h.messages.length,2);
 assert.equal(h.messages[1].id,42);
 assert.equal(h.local.coachAutoLedger["ws-qa:codex-qa:12"].state,"sent");
 assert.equal(JSON.stringify(h.local).includes("A".repeat(43)),false);
});

test("explicit delivery grant routes to claimed workspace without rewriting execution identity",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setEvents([]);
 assert.equal((await h.msg("COACH_AUTO_ONE_CLICK")).ok,true);
 h.claimWorkspace("delivery-ws");await h.msg("COACH_AUTO_BIND_CHECK");
 const nonce=h.getChallenge().nonce;
 const event={...EVENT,workspace_id:"execution-ws",delivery_workspace_id:"delivery-ws",delivery_nonce:nonce};
 h.setEvents([event]);await h.poll();
 assert.equal(h.messages.length,2);
 assert.equal(h.messages[1].id,42);
 assert.match(h.messages[1].m.instruction,/execution-ws/);
 assert.match(h.messages[1].m.instruction,/coach_webgpt_acknowledge_turn/);
 assert.equal(h.receipts[0].workspace_id,"execution-ws");
 assert.equal(h.receipts[0].operation_id,EVENT.operation_id);
 await h.poll();assert.equal(h.messages.length,2,"receipt retry never resends a chat");
});

test("old browser nonce and malformed delivery scope cannot route a completion",async()=>{
 for(const fields of [
   {delivery_workspace_id:"delivery-ws",delivery_nonce:"a".repeat(32)},
   {delivery_workspace_id:"delivery-ws"},
   {delivery_nonce:"a".repeat(32)}
 ]){
   const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
   h.setEvents([]);await h.msg("COACH_AUTO_ONE_CLICK");
   h.claimWorkspace("delivery-ws");await h.msg("COACH_AUTO_BIND_CHECK");
   h.setEvents([{...EVENT,workspace_id:"execution-ws",...fields}]);
   await h.poll();assert.equal(h.messages.length,1);assert.equal(h.receipts.length,0);
 }
});

test("primary feed pagination delivers a bound event beyond the first fifty",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setEvents([]);await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});
 await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});await h.drain();
 const first=Array.from({length:50},(_,i)=>({...EVENT,event_id:i+100,workspace_id:"unbound-ws",operation_id:"op-"+i}));
 h.setPages({first:{pending_count:51,events:first,has_more:true,next_cursor:"next_page"},next_page:{pending_count:51,events:[EVENT],has_more:false,next_cursor:null}});
 await h.poll();assert.equal(h.messages.length,1);assert.equal(h.receipts[0].event_id,12);
});

test("duplicate pagination cursor and changing queue totals fail closed",async()=>{
 for(const second of [
   {pending_count:2,events:[{...EVENT,event_id:13}],has_more:true,next_cursor:"repeat"},
   {pending_count:3,events:[{...EVENT,event_id:13}],has_more:false,next_cursor:null}
 ]){
   const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
   h.setEvents([]);await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});
   await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});await h.drain();
   h.setPages({first:{pending_count:2,events:[EVENT],has_more:true,next_cursor:"repeat"},repeat:second});
   await h.poll();assert.equal(h.messages.length,0);assert.equal(h.receipts.length,0);
 }
});

test("uncertain delivery blocks other execution workspaces sharing its browser route",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setEvents([]);await h.msg("COACH_AUTO_ONE_CLICK");
 h.claimWorkspace("delivery-ws");await h.msg("COACH_AUTO_BIND_CHECK");
 h.local.coachAutoLedger={"old-source:old-op:9":{state:"needs_attention",deliveryWorkspaceId:"delivery-ws"}};
 h.setEvents([{...EVENT,workspace_id:"execution-ws",delivery_workspace_id:"delivery-ws",delivery_nonce:h.getChallenge().nonce}]);
 await h.poll();assert.equal(h.messages.length,1);assert.equal(h.receipts.length,0);
});

test("busy chat backs off its route while another authorized conversation proceeds",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 const urlB=URL_OK.replace("12345678","87654321");
 h.setTabs([{id:42,url:URL_OK},{id:43,url:urlB}]);
 h.local.coachAutoRoutes={"ws-qa":{url:URL_OK,tabId:42,enabled:true},"ws-b":{url:urlB,tabId:43,enabled:true}};
 h.setEvents([EVENT,{...EVENT,event_id:13,workspace_id:"ws-b",operation_id:"other"}]);
 h.setDelivery(id=>id===42?{ok:false,notSubmitted:true,busy:true,reason:"Web GPT 正在生成"}:{ok:true,submitted:true});
 await h.poll();await h.poll();await h.poll();
 assert.equal(h.messages.filter(m=>m.id===42).length,1);
 assert.equal(h.messages.filter(m=>m.id===43).length,1);
 assert.equal(h.receipts.length,1);assert.equal(h.receipts[0].workspace_id,"ws-b");
});
test("three one-click binding requests coexist and finish independently",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setEvents([]);
 const tabs=[h.tab,{id:77,url:URL_OK.replace("12345678","87654321")},
   {id:88,url:URL_OK.replace("12345678","abcdefgh")}];
 for(let i=0;i<3;i++){
   h.setTabs([tabs[i],...tabs.filter((_,j)=>i!==j)]);
   assert.equal((await h.msg("COACH_AUTO_ONE_CLICK")).ok,true);
 }
 assert.equal(h.getChallenges().length,3);
 const pending=(await h.msg("COACH_AUTO_STATUS")).state;
 assert.equal(pending.routes.length,0);
 assert.equal(pending.pendingBinding.length,3);
 h.getChallenges().forEach((c,i)=>h.claimWorkspace("ws-"+i,c.nonce));
 await h.msg("COACH_AUTO_BIND_CHECK");
 const bound=(await h.msg("COACH_AUTO_STATUS")).state;
 assert.equal(bound.routes.length,3);
 assert.equal(bound.pendingBinding.length,0);
 assert.ok(bound.routes.every(r=>r.enabled));
 h.setTabs(tabs);
 h.setEvents(tabs.map((_,i)=>({...EVENT,event_id:50+i,
   workspace_id:"ws-"+i,operation_id:"task-"+i})));
 for(let i=0;i<3;i++)await h.poll();
 assert.deepEqual(h.messages.slice(3).map(x=>x.id),[42,77,88]);
 assert.equal((await h.msg("COACH_AUTO_STATUS")).state.summary.sent,3);
});
test("cancelled one-click challenge cannot later resurrect a route",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setEvents([]);
 assert.equal((await h.msg("COACH_AUTO_ONE_CLICK")).ok,true);
 const nonce=h.getChallenge().nonce;
 const cancel=await h.msg("COACH_AUTO_BIND_CANCEL");
 assert.equal(cancel.ok,true);assert.equal(cancel.cancelled,true);
 h.claimWorkspace("ws-qa",nonce);
 await h.msg("COACH_AUTO_BIND_CHECK");
 const result=(await h.msg("COACH_AUTO_STATUS")).state;
 assert.equal(result.pendingBinding.length,0);
 assert.equal(result.routes.length,0);
});
test("cancel one pending tab without disturbing two other concurrent first-click bindings",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setEvents([]);
 const tabs=[h.tab,{id:77,url:URL_OK.replace("12345678","87654321")},
   {id:88,url:URL_OK.replace("12345678","abcdefgh")}];
 for(let i=0;i<3;i++){
   h.setTabs([tabs[i],...tabs.filter((_,j)=>i!==j)]);
   assert.equal((await h.msg("COACH_AUTO_ONE_CLICK")).ok,true);
 }
 h.setTabs([tabs[1],tabs[0],tabs[2]]);
 assert.equal((await h.msg("COACH_AUTO_BIND_CANCEL")).cancelled,true);
 assert.equal((await h.msg("COACH_AUTO_STATUS")).state.pendingBinding.length,2);
 const cs=h.getChallenges();
 h.claimWorkspace("ws-0",cs[0].nonce);
 h.claimWorkspace("ws-2",cs[2].nonce);
 await h.msg("COACH_AUTO_BIND_CHECK");
 const routes=(await h.msg("COACH_AUTO_STATUS")).state.routes;
 assert.deepEqual(routes.map(r=>r.workspaceId).sort(),["ws-0","ws-2"]);
});
test("duplicate ChatGPT tabs preserve explicitly selected original tab instead of losing authorization",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setEvents([]);await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-qa"});
 await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-qa"});await h.drain();
 h.setTabs([h.tab,{id:77,url:URL_OK}]);
 h.setEvents([EVENT]);await h.poll();
 assert.equal(h.local.coachAutoRoutes["ws-qa"].tabId,42);
 assert.equal(h.messages.length,1);assert.equal(h.messages[0].id,42);
});
test("three independent background ChatGPT tabs route only their own workspace events",async()=>{
 const h=workerHarness();h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setEvents([]);
 const tabs=[h.tab,{id:77,url:URL_OK.replace("12345678","87654321")},
   {id:88,url:URL_OK.replace("12345678","abcdefgh")}];
 for(let i=0;i<3;i++){
   h.setTabs([tabs[i],...tabs.filter((_,j)=>i!==j)]);
   assert.equal((await h.msg("COACH_AUTO_BIND",{workspaceId:"ws-"+i})).ok,true);
   assert.equal((await h.msg("COACH_AUTO_ENABLE",{workspaceId:"ws-"+i})).ok,true);
 }
 h.setTabs(tabs);await h.drain();
 h.setEvents(tabs.map((_,i)=>({...EVENT,event_id:i+50,
   workspace_id:"ws-"+i,operation_id:"task-"+i})));
 for(let i=0;i<3;i++)await h.poll();
 assert.equal(h.messages.length,3);
 assert.deepEqual(h.messages.map(m=>m.id),[42,77,88]);
 assert.equal((await h.msg("COACH_AUTO_STATUS")).state.summary.sent,3);
});
test("content script only confirms composer DOM submission, not completed AI review",async()=>{
 const good=domHarness();const result=await good.deliver();
 assert.equal(result.ok,true);assert.equal(result.submitted,true);
 const uncertain=await domHarness({noClear:true}).deliver();
 assert.equal(uncertain.ok,false);assert.equal(uncertain.uncertain,true);
});

// --- Cross-module delivery protocol seam (P0: gate -> worker -> content script) ---
// A V5/V6 mismatch between these three files silently drops every exact-route
// delivery command, so it must fail here even though each module's own tests pass.
test("delivery protocol literals are one identical version across gate, worker and content script",()=>{
 const modules={
   gate:readFileSync(join(root,"multiroute-gate.js"),"utf8"),
   worker:readFileSync(join(root,"auto-worker.js"),"utf8"),
   content:readFileSync(join(root,"chatgpt-delivery.js"),"utf8")
 };
 const collect=(source,pattern)=>[...new Set([...source.matchAll(pattern)].map(m=>m[1]))];
 const deliver={},ping={};
 for(const [name,source] of Object.entries(modules)){
   deliver[name]=collect(source,/COACH_AUTO_DELIVER_V(\d+)/g);
   ping[name]=collect(source,/COACH_AUTO_PING_V(\d+)/g);
   assert.equal(deliver[name].length,1,
     name+" must reference exactly one COACH_AUTO_DELIVER_V<n>; found "+JSON.stringify(deliver[name]));
 }
 const deliverVersions=new Set([...deliver.gate,...deliver.worker,...deliver.content]);
 assert.equal(deliverVersions.size,1,
   "cross-module COACH_AUTO_DELIVER version drift: "+JSON.stringify(deliver));
 assert.deepEqual([...deliverVersions],["6"],
   "gate/worker/content-script delivery protocol must be V6");
 // Gate carries no ping (it is a pure decision module); worker emits the ping
 // exactly once and the content script answers that exact version.
 assert.deepEqual(ping.gate,[],"gate must not implement a ping protocol");
 assert.equal(ping.worker.length,1);
 assert.equal(ping.content.length,1);
 assert.deepEqual([...new Set([...ping.worker,...ping.content])],[deliver.worker[0]],
   "worker ping and content-script ping must match the delivery protocol version");
 assert.deepEqual([...new Set([...ping.worker,...ping.content])],["6"]);
});
test("gate-built exact-route command is submitted by the real V6 content script and ACKed",async()=>{
 const routeId="rt_"+"b".repeat(43);
 const workspaceId="ws_58c90da6-696f-4cc3-bb62-c13436cde99c";
 const dshSessionId="session-0645ad77-b57a-40d6-a2fa-448824ec5007";
 const messageId="wake-p0-seam-1";
 const route={routeId,workspaceId,dshSessionId,url:URL_OK,tabId:42,consentRevision:1,enabled:true};
 // The gate rebuilds the fixed instruction locally; the wake only carries its
 // sha256. This is the same digest check auto-worker performs before sending.
 const instruction=gate.buildReviewWakeInstruction({
   routeId,messageId,eventId:12,operationId:"codex-qa",workspaceId
 });
 const wake={kind:"REVIEW_WAKE",origination:"dsh",routeId,messageId,seq:1,
   eventId:12,operationId:"codex-qa",workspaceId,
   contentSha256:createHash("sha256").update(instruction,"utf8").digest("hex")};
 const page=domHarness();
 const h=workerHarness({gate:true});
 h.session.coachPairing={port:8765,token:"A".repeat(43)};
 h.setMultiRoutes({[routeId]:route});
 h.setWakeQueue([wake]);
 // Deliver through the real content script listeners, exactly like Chrome
 // tabs.sendMessage reaches chatgpt-delivery.js. A command the content script
 // does not recognise is dropped (V5 was silently discarded before the fix).
 h.setDelivery((_tabId,command)=>new Promise((resolve,reject)=>{
   const handled=page.handlers[page.handlers.length-1](command,null,result=>resolve(result));
   if(handled!==true)reject(new Error("content script dropped command type "+String(command?.type)));
 }));
 await h.poll();
 // Gate -> worker seam: the command really left auto-worker towards the tab.
 assert.equal(h.messages.length,1);
 const command=h.messages[0].m;
 assert.equal(command.type,"COACH_AUTO_DELIVER_V6",
   "auto-worker must forward the gate command type unchanged (V6)");
 assert.equal(command.url,URL_OK);
 assert.equal(command.routeId,routeId);
 assert.equal(command.messageId,messageId);
 assert.equal(command.instruction,instruction);
 // Worker -> content script seam: the real script accepted it and submitted once.
 assert.equal(page.getClicks(),1,"the real V6 content script must click send exactly once");
 assert.equal(page.getLastTyped(),instruction,"typed text must be the locally rebuilt instruction");
 assert.equal(h.injections.length,0,"an already-ready V6 script must not be re-injected");
 // Durable state is UNVERIFIED submission (never "reviewed") and the ACK carries
 // the exact routeId/messageId identity with outcome=dom_submitted.
 assert.equal(h.local.coachAutoLedger["route:"+routeId+":"+messageId].state,
   "dom_submitted_unverified");
 assert.equal(h.acks.length,1);
 assert.equal(h.acks[0].routeId,routeId);
 assert.equal(h.acks[0].body.messageId,messageId);
 assert.equal(h.acks[0].body.contentSha256,wake.contentSha256);
 assert.equal(h.acks[0].body.outcome,"dom_submitted");
 // Same poll again: an already settled messageId is never re-sent.
 await h.poll();
 assert.equal(h.messages.length,1);
 assert.equal(page.getClicks(),1);
});
