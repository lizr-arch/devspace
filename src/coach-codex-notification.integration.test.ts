/**
 * Real Codex App event store -> HTTP Sidecar feed -> extension autoPump ->
 * isolated Chrome-tab adapter. Only the Chrome APIs/DOM boundary is simulated.
 */
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext, type Context } from "node:vm";
import { webcrypto } from "node:crypto";
import Database from "better-sqlite3";
import { CoachReviewEventStore } from "./coach-review-events.js";
import { beginNativeJournal, nativeReviewEvidenceSha, nativeReviewEventId, publishNativeReceipt } from "./coach-native-events.js";
import type { NativeOutboundReceipt } from "./coach-native-outbound-types.js";
import { ManagedCoachSidecar } from "./managed-coach-sidecar.js";
import { JobResourceLocks } from "./job-resource-locks.js";

const root=mkdtempSync(join(tmpdir(),"coach-local-notify-r4-"));
const workspaceRoot=join(root,"workspace");mkdirSync(join(workspaceRoot,".devspace"),{recursive:true});
const appStore=new CoachReviewEventStore(join(root,"app-events"));
const manager=new ManagedCoachSidecar(new JobResourceLocks(),appStore.path);
const extId="bapcebjlgncogfpgbhllioaichcldkbl";
const workspaceId="ws_codex_local";
const otherWorkspace="ws_authorized_other";
const chatUrl="https://chatgpt.com/c/12345678-abcd-1234-abcd-123456789abc";
const threadId="01a16cef-0e26-7660-99f9-03caac52cfdf";
const operationId="codex-op-r4-001";
const turnId="turn-r4-001";
const sha=(s:string)=>import("node:crypto").then(m=>m.createHash("sha256").update(s).digest("hex"));
const port=await (async()=>{const s=await import("node:net").then(({createServer})=>createServer());await new Promise<void>(r=>s.listen(0,"127.0.0.1",r));const a=s.address();if(!a||typeof a==="string")throw Error("no test port");const n=a.port;await new Promise<void>(r=>s.close(()=>r()));return n;})();
const workerSource=readFileSync(new URL("../coach-browser-extension/auto-worker.js",import.meta.url),"utf8");
const token="A".repeat(43);

type Harness={context:Context;local:Record<string,any>;session:Record<string,any>;sent:any[];setUrl:(url:string)=>void;
  send:(msg:Record<string,unknown>)=>Promise<any>; setUncertain:(v:boolean)=>void; drain:()=>Promise<void>};
function extensionHarness(pair:{port:number;token:string}|undefined,shared?:{local:Record<string,any>;session:Record<string,any>},
  options:{url?:string;uncertain?:boolean}={}):Harness {
  const local=shared?.local??{},session=shared?.session??{};
  if(pair)session.coachPairing=pair;
  const listeners:{message?:Function}={};const sent:any[]=[];let url=options.url??chatUrl,uncertain=!!options.uncertain;
  const tab={id:41,get url(){return url;}};
  const storageArea=(data:Record<string,any>)=>({async get(keys:any){if(typeof keys==="string")return {[keys]:data[keys]};if(Array.isArray(keys))return Object.fromEntries(keys.map(k=>[k,data[k]]));return {...data};},
    async set(values:Record<string,any>){Object.assign(data,values);},async remove(keys:string|string[]){for(const key of Array.isArray(keys)?keys:[keys])delete data[key];}});
  const chrome:any={runtime:{id:extId,getManifest:()=>({version:"test"}),onMessage:{addListener:(f:Function)=>{listeners.message=f;}},
      onInstalled:{addListener(){}},onStartup:{addListener(){}},connectNative(){throw Error("native pairing disabled in adapter");}},
    storage:{local:storageArea(local),session:storageArea(session)},
    tabs:{query:async(q:any)=>q?.active?[tab]:q?.url&&url===String(q.url).replace(/\*$/,"code")?[tab]:q?.url&&String(q.url).startsWith(chatUrl.slice(0,-8))?[tab]:[tab],
      get:async(id:number)=>id===tab.id?{id,url}:null,onUpdated:{addListener(){}},onRemoved:{addListener(){}},
      sendMessage:async(_id:number,msg:any)=>{if(msg.type==="COACH_AUTO_PING_V6")return {ok:true,protocol:6,url};
        if(msg.type==="COACH_AUTO_DELIVER_V6"){sent.push(msg);return uncertain?{ok:false,uncertain:true,reason:"simulated transport ambiguity"}:{ok:true,submitted:true};}
        return {ok:false,notSubmitted:true};}},
    scripting:{executeScript:async()=>{}},alarms:{create(){},onAlarm:{addListener(){}}},action:{setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{}}};
  const fetchAdapter=async(input:any,init:any={})=>fetch(input,{...init,headers:{...(init.headers??{}),Origin:`chrome-extension://${extId}`}});
  const context=runInNewContext(workerSource,{chrome,fetch:fetchAdapter,crypto:webcrypto,URL,Date,Error,String,Array,Math,Number,Promise,
    setTimeout,clearTimeout,console,structuredClone,TextEncoder,TextDecoder,AbortController}) as unknown as Context;
  const send=(msg:Record<string,unknown>)=>new Promise<any>((resolve,reject)=>{
    try{const handled=listeners.message?.(msg,{id:extId},resolve);if(!handled)resolve({ok:false,error:"unhandled"});}catch(e){reject(e);}
  });
  return {context,local,session,sent,setUrl:v=>{url=v;},send,setUncertain:v=>{uncertain=v;},
    drain:async()=>{for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));}};
}

let started:Awaited<ReturnType<ManagedCoachSidecar["start"]>>|undefined;
try {
  started=await manager.start({workspaceId,workspaceRoot,port,pairedExtensionId:extId,
    authorizedWorkspaceIds:[workspaceId,otherWorkspace]});
  const base=`http://127.0.0.1:${port}`;
  const auth={Authorization:`Bearer ${started.token}`,Origin:`chrome-extension://${extId}`,"Content-Type":"application/json"};

  // An unpaired extension cannot mint a local notification grant.
  const unpaired=extensionHarness(undefined);
  assert.equal((await unpaired.send({type:"COACH_AUTO_CODEX_WORKSPACE_BIND",workspaceId})).ok,false);

  const h=extensionHarness({port,token:started.token});
  const scope=await h.send({type:"COACH_AUTO_NOTIFICATION_SCOPE"});
  assert.equal(scope.ok,true);assert.deepEqual([...scope.workspaceIds],[workspaceId,otherWorkspace]);
  const outside=await h.send({type:"COACH_AUTO_CODEX_WORKSPACE_BIND",workspaceId:"ws_not_authorized"});
  assert.equal(outside.code,"WORKSPACE_OUTSIDE_AUTHORIZED_SCOPE");

  // Expired nonce and malformed/wrong-origin/unauthenticated grants fail at HTTP.
  const expired=await fetch(base+"/browser-notification/grant",{method:"POST",headers:auth,
    body:JSON.stringify({workspaceId,nonce:"1".repeat(32),url:chatUrl,tabId:41,createdAt:Date.now()-180_000})});
  assert.equal(expired.status,410);assert.equal((await expired.json() as any).error,"notification nonce expired");
  const noOrigin=await fetch(base+"/browser-notification/grant",{method:"POST",headers:{Authorization:auth.Authorization,"Content-Type":"application/json"},
    body:JSON.stringify({workspaceId,nonce:"2".repeat(32),url:chatUrl,tabId:41,createdAt:Date.now()})});
  assert.equal(noOrigin.status,403);
  const noAuth=await fetch(base+"/browser-notification/grant",{method:"POST",headers:{Origin:auth.Origin,"Content-Type":"application/json"},
    body:JSON.stringify({workspaceId,nonce:"3".repeat(32),url:chatUrl,tabId:41,createdAt:Date.now()})});
  assert.equal(noAuth.status,401);
  const wrongHost=await new Promise<number>((resolve,reject)=>{
    import("node:http").then(({request})=>{const req=request({hostname:"127.0.0.1",port,path:"/browser-notification/workspaces",headers:{Authorization:auth.Authorization,Origin:auth.Origin,Host:"evil.test"}},res=>{res.resume();res.on("end",()=>resolve(res.statusCode??0));});req.on("error",reject);req.end();});
  });
  assert.equal(wrongHost,400);

  // User chooses the workspace in the popup; the actual extension code obtains
  // a one-use nonce, asks the Sidecar to persist the scoped grant, then stores
  // the exact route in its own durable delivery ledger.
  const bound=await h.send({type:"COACH_AUTO_CODEX_WORKSPACE_BIND",workspaceId});
  assert.equal(bound.ok,true);await h.drain();
  const stored= h.local.coachAutoRoutes[workspaceId];
  assert.equal(stored.url,chatUrl);assert.equal(stored.tabId,41);assert.equal(stored.enabled,true);
  assert.equal(stored.grantSource,"paired_chrome_extension");assert.equal(stored.permission,"review_notification_only");
  const grantRows=await fetch(base+"/browser-notification/workspaces",{headers:auth}).then(r=>r.json()) as any;
  const grant=grantRows.grants.find((g:any)=>g.workspace_id===workspaceId);
  assert.equal(grant.chat_url,chatUrl);assert.equal(grant.tab_id,41);assert.equal(grant.nonce,stored.nonce);
  assert.equal(grant.consent_revision,stored.consentRevision);assert.equal(grant.source,"paired_chrome_extension");
  assert.equal(grant.permission,"review_notification_only");
  const duplicateNonce=await fetch(base+"/browser-notification/grant",{method:"POST",headers:auth,
    body:JSON.stringify({workspaceId:otherWorkspace,nonce:stored.nonce,url:"https://chatgpt.com/c/abcdefgh",tabId:42,createdAt:Date.now()})});
  assert.equal(duplicateNonce.status,409);assert.equal((await duplicateNonce.json() as any).error,"nonce already used");
  const chatConflict=await fetch(base+"/browser-notification/grant",{method:"POST",headers:auth,
    body:JSON.stringify({workspaceId:otherWorkspace,nonce:"4".repeat(32),url:chatUrl,tabId:42,createdAt:Date.now()})});
  assert.equal(chatConflict.status,409);assert.equal((await chatConflict.json() as any).error,"chat already authorized for another workspace");
  const nonCanonical=await fetch(base+"/browser-notification/grant",{method:"POST",headers:auth,
    body:JSON.stringify({workspaceId:otherWorkspace,nonce:"5".repeat(32),url:chatUrl+"?q=not-allowed",tabId:42,createdAt:Date.now()})});
  assert.equal(nonCanonical.status,400);assert.equal((await nonCanonical.json() as any).error,"invalid notification target");

  // Wrong-tab rejection (including URL navigation) must not submit a message.
  h.setUrl("https://chatgpt.com/c/87654321-abcd-1234-abcd-123456789abc");
  await h.send({type:"COACH_AUTO_PUMP"});await h.drain();assert.equal(h.sent.length,0);
  h.setUrl(chatUrl);

  const promptSha=await sha("authoritative Codex App task prompt");
  const replySha=await sha("authoritative Codex App completed reply");
  beginNativeJournal(appStore,{workspaceId,operationId,workspaceRoot,threadId,promptSha256:promptSha,taskId:"task-r4",taskSha256:await sha("frozen task")});
  const receipt:NativeOutboundReceipt={state:"REPLY_VERIFIED",workspaceId,operationId,threadId,payloadSha256:promptSha,
    createdAt:Date.now(),updatedAt:Date.now(),turnId,reply:"authoritative Codex App completed reply",replySha256:replySha};
  assert.equal(publishNativeReceipt(appStore,{workspaceId,operationId,receipt}).published,true);
  const expectedEventId=nativeReviewEventId(workspaceId,operationId);
  const expectedEvidence=nativeReviewEvidenceSha({workspaceId,operationId,threadId,turnId,requestSha256:promptSha,
    taskId:"task-r4",taskSha256:await sha("frozen task")});
  const httpFeed=await fetch(base+"/events?workspaceId="+workspaceId,{headers:auth}).then(r=>r.json()) as any;
  const fromSidecar=httpFeed.events.find((e:any)=>e.event_id===expectedEventId);
  assert.ok(fromSidecar,"event must be read from real Sidecar HTTP feed");
  assert.equal(fromSidecar.operation_id,operationId);assert.equal(fromSidecar.workspace_id,workspaceId);
  assert.equal(fromSidecar.thread_id,threadId);assert.equal(fromSidecar.evidence_sha256,expectedEvidence);
  assert.equal(fromSidecar.app_kind,"native_chatgpt_app_codex");

  const pump=await h.send({type:"COACH_AUTO_PUMP"});await h.drain();
  assert.equal(h.sent.length,1,"real autoPump submits once to the pinned Chat tab");
  for(const identity of [expectedEventId,operationId,workspaceId,threadId,expectedEvidence])
    assert.ok(h.sent[0].instruction.includes(identity),"instruction carries identity "+identity);
  const receiptDb=new Database(join(root,"app-events","coach-delivery-receipts.sqlite"),{readonly:true});
  const storedReceipt=receiptDb.prepare("SELECT event_id,workspace_id,operation_id,result FROM app_delivery_receipts WHERE event_id=?").get(expectedEventId) as any;
  receiptDb.close();
  assert.deepEqual(storedReceipt,{event_id:expectedEventId,workspace_id:workspaceId,operation_id:operationId,result:"dom_submitted"},
    "real autoPump uploads the simulated DOM-submitted receipt through Sidecar HTTP");
  const ack=await fetch(base+"/delivery-receipt",{method:"POST",headers:auth,body:JSON.stringify({
    event_id:expectedEventId,workspace_id:workspaceId,operation_id:operationId})});
  assert.equal(ack.status,200,"duplicate receipt acknowledgement is idempotent");
  assert.equal(pump.ok,true);

  // Duplicate feed delivery is idempotent at the real persistent extension ledger.
  await h.send({type:"COACH_AUTO_PUMP"});await h.drain();assert.equal(h.sent.length,1);

  // Sidecar and extension worker restart: the grant is in the existing receipt
  // DB, the route/ledger survive in Chrome storage, and the event is not replayed.
  const durableRoute=h.local,durableSession=h.session;
  await manager.stop(workspaceId);
  started=await manager.start({workspaceId,workspaceRoot,port,pairedExtensionId:extId,authorizedWorkspaceIds:[workspaceId,otherWorkspace]});
  // Force a fresh TCP socket; Undici can retain the pre-stop keep-alive socket.
  const restartedScope=await new Promise<any>((resolve,reject)=>import("node:http").then(({request})=>{
    const req=request({hostname:"127.0.0.1",port,path:"/browser-notification/workspaces",agent:false,
      headers:{Authorization:`Bearer ${started!.token}`,Origin:auth.Origin}},res=>{let body="";res.setEncoding("utf8");res.on("data",chunk=>body+=chunk);res.on("end",()=>{
        try{resolve(JSON.parse(body));}catch(e){reject(e);}
      });});req.on("error",reject);req.end();
  }));
  assert.equal(restartedScope.grants.find((g:any)=>g.workspace_id===workspaceId)?.nonce,stored.nonce);
  const restarted=extensionHarness({port,token:started.token},{local:durableRoute,session:durableSession});
  await restarted.send({type:"COACH_AUTO_PUMP"});await restarted.drain();assert.equal(restarted.sent.length,0);

  // A genuinely ambiguous DOM result is persisted as needs_attention and is
  // never retried after extension-worker recreation.
  const operation2="codex-op-r4-uncertain",prompt2=await sha("uncertain prompt"),reply2=await sha("uncertain reply");
  beginNativeJournal(appStore,{workspaceId,operationId:operation2,workspaceRoot,threadId,promptSha256:prompt2,taskId:"task-r4b",taskSha256:await sha("task b")});
  publishNativeReceipt(appStore,{workspaceId,operationId:operation2,receipt:{...receipt,payloadSha256:prompt2,
    turnId:"turn-r4-uncertain",reply:"uncertain reply",replySha256:reply2}});
  restarted.setUncertain(true);
  await restarted.send({type:"COACH_AUTO_PUMP"});await restarted.drain();assert.equal(restarted.sent.length,1);
  const afterUncertain=extensionHarness({port,token:started.token},{local:durableRoute,session:durableSession});
  await afterUncertain.send({type:"COACH_AUTO_PUMP"});await afterUncertain.drain();assert.equal(afterUncertain.sent.length,0);

  // Explicit revoke invalidates the persistent grant and removes the delivery route.
  const revoked=await afterUncertain.send({type:"COACH_AUTO_UNBIND",workspaceId});
  assert.equal(revoked.ok,true);
  const afterRevoke=await fetch(base+"/browser-notification/workspaces",{headers:{Authorization:`Bearer ${started.token}`,Origin:auth.Origin}}).then(r=>r.json()) as any;
  assert.ok(afterRevoke.grants.find((g:any)=>g.workspace_id===workspaceId)?.revoked_at);
  assert.equal(afterUncertain.local.coachAutoRoutes?.[workspaceId],undefined);
  console.log("COACH_CODEX_NOTIFICATION_INTEGRATION_PASS: real native event -> Sidecar HTTP -> local grant -> autoPump -> exact tab -> DOM receipt; restart/revoke/uncertain/dedup verified");
} finally {
  if(started)await manager.stop(workspaceId).catch(()=>{});
  await manager.close().catch(()=>{});appStore.close();rmSync(root,{recursive:true,force:true});
}
