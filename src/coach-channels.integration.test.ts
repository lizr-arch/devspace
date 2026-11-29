/** Real HTTP Sidecar + durable stores + actual extension worker. No real browser/model ACK. */
import assert from "node:assert/strict";
import {mkdtempSync,mkdirSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {runInNewContext} from "node:vm";
import {webcrypto} from "node:crypto";
import Database from "better-sqlite3";
import {createServer} from "node:net";
import {CoachReviewEventStore} from "./coach-review-events.js";
import {ManagedCoachSidecar} from "./managed-coach-sidecar.js";
import {JobResourceLocks} from "./job-resource-locks.js";
import {fixtureTask} from "./coach-contract-fixture.js";
import {channelDelivery,type NotificationChannel} from "./coach-notification-channels.js";
import {notificationDelivery} from "./coach-delivery-route.js";
const root=mkdtempSync(join(tmpdir(),"coach-channel-http-")),workspace=join(root,"workspace");
mkdirSync(join(workspace,".devspace"),{recursive:true});
const events=new CoachReviewEventStore(join(root,"state")),manager=new ManagedCoachSidecar(new JobResourceLocks(),events.path);
const server=createServer();await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));const port=(server.address() as {port:number}).port;await new Promise<void>(r=>server.close(()=>r()));
const ws="ws_project",ext="bapcebjlgncogfpgbhllioaichcldkbl",urlA="https://chatgpt.com/g/project/c/12345678",urlB="https://chatgpt.com/c/87654321";
let started:Awaited<ReturnType<typeof manager.start>>|undefined,reader:Database.Database|undefined;
try{
  const registry=new Database(join(root,"state","devspace.sqlite"));
  registry.exec("CREATE TABLE workspace_sessions(id TEXT PRIMARY KEY,root TEXT,mode TEXT,lifecycle_state TEXT)");
  registry.prepare("INSERT INTO workspace_sessions VALUES(?,?,'checkout','idle')").run(ws,workspace);
  registry.prepare("INSERT INTO workspace_sessions VALUES(?,?,'checkout','closed')").run("ws_other",workspace);
  registry.close();
  started=await manager.start({workspaceId:ws,workspaceRoot:workspace,port,pairedExtensionId:ext,authorizedWorkspaceIds:[ws,"ws_other"]});
  const base="http://127.0.0.1:"+port,auth={Authorization:"Bearer "+started.token,Origin:"chrome-extension://"+ext,"Content-Type":"application/json"};
  const local:Record<string,any>={},session:Record<string,any>={coachPairing:{port,token:started.token}};
  let listener:Function=()=>{},active=1,lostReply=false,lostBeforeCommit=false,lostHandoffReply=false;const sent:any[]=[];
  const tabs=new Map([[1,{id:1,url:urlA}],[2,{id:2,url:urlB}]]);
  const area=(data:Record<string,any>)=>({get:async(k:string)=>({[k]:data[k]}),set:async(v:object)=>{Object.assign(data,v);},
    remove:async(k:string|string[])=>{for(const key of Array.isArray(k)?k:[k])delete data[key];}});
  const chrome:any={runtime:{id:ext,getManifest:()=>({version:"0.4.0"}),onMessage:{addListener:(f:Function)=>{listener=f;}},
    onInstalled:{addListener(){}},onStartup:{addListener(){}},connectNative(){throw Error("no native bridge in fixture");}},
    storage:{local:area(local),session:area(session)},tabs:{query:async(q:any)=>q.active?[tabs.get(active)].filter(Boolean):[...tabs.values()],
      get:async(id:number)=>tabs.get(id),onUpdated:{addListener(){}},onRemoved:{addListener(){}},
      sendMessage:async(id:number,msg:any)=>msg.type==="COACH_AUTO_PING_V6"?{ok:true,protocol:6,url:tabs.get(id)?.url}:
        msg.type==="COACH_AUTO_DELIVER_V6"?(sent.push({id,msg}),{ok:true,submitted:true}):{ok:false,notSubmitted:true}},
    scripting:{executeScript:async()=>{}},alarms:{create(){},onAlarm:{addListener(){}}},
    action:{setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{}}};
  const fetchAdapter=async(url:any,init:any={})=>{
    if(lostBeforeCommit&&String(url).endsWith("/channels/create")){lostBeforeCommit=false;throw Error("network failure before commit");}
    const response=await fetch(url,{...init,headers:{...init.headers,Origin:auth.Origin}});
    if(lostHandoffReply&&String(url).endsWith("/work/handoff")){lostHandoffReply=false;throw Error("lost handover response after commit");}
    if(lostReply&&String(url).endsWith("/channels/create")){lostReply=false;throw Error("lost reply after server commit");}
    return response;
  };
  let workerEnv:any;
  const restartWorker=()=>{
    workerEnv={chrome,fetch:fetchAdapter,crypto:webcrypto,URL,Date,console,setTimeout,clearTimeout,AbortController,TextEncoder,TextDecoder,structuredClone};
    runInNewContext(readFileSync("coach-browser-extension/auto-worker.js","utf8")+`
      globalThis.waitIdle=async()=>{const end=Date.now()+6000;while(autoBusy){if(Date.now()>end)throw Error("worker timeout");await new Promise(r=>setTimeout(r,10));}};
    `,workerEnv);
  };
  restartWorker();
  const send=(msg:any,sender:any={id:ext})=>new Promise<any>(resolve=>listener(msg,sender,resolve));
  const pump=async()=>{await workerEnv.waitIdle();await send({type:"COACH_AUTO_PUMP"});await workerEnv.waitIdle();};
  const api=async(path:string,body?:object,headers:Record<string,string>=auth)=>fetch(base+path,{method:body?"POST":"GET",headers,...(body?{body:JSON.stringify(body)}:{})});
   const scope=()=>api("/browser-notification/workspaces").then(r=>r.json()) as Promise<any>;
   assert.equal((await scope()).projects.length,1,"approved idle workspace is discoverable, closed workspace is not");
   assert.equal((await scope()).projects[0].workspaceId,ws);
   assert.equal((await api("/browser-notification/local-sessions?workspaceId=outside")).status,403);
   assert.equal((await api("/browser-notification/local-sessions?workspaceId=ws_other")).status,503,"closed workspace cannot trigger native discovery");
  const create=()=>send({type:"COACH_CHANNEL_CREATE",workspaceId:ws,url:tabs.get(active)!.url,tabId:active,label:"对话 "+active});
  assert.equal((await send({type:"COACH_CHANNEL_SNAPSHOT"},{id:ext,url:"https://chatgpt.com/c/12345678"})).ok,false,"content script cannot mint channel authority");
  const forbidden={channelId:"ch_"+"f".repeat(32),workspaceId:"outside",nonce:"f".repeat(32),url:urlA,tabId:1,createdAt:Date.now(),label:"outside"};
  assert.equal((await api("/browser-notification/channels/create",forbidden)).status,403);
  assert.equal((await api("/browser-notification/channels/create",forbidden,{"Content-Type":"application/json",Authorization:auth.Authorization})).status,403);
  assert.equal((await api("/browser-notification/channels/create",forbidden,{"Content-Type":"application/json",Origin:auth.Origin})).status,401);
  const [one,duplicate]=await Promise.all([create(),create()]);
  assert(one.ok);assert.equal(duplicate.ok,false,"concurrent clicks cannot replace/duplicate a target");
  active=2;lostReply=true;assert.equal((await create()).ok,false);
  const recovered=await send({type:"COACH_CHANNEL_SNAPSHOT"});assert(recovered.ok);
  const channels=(await scope()).channels as NotificationChannel[];assert.equal(channels.length,2);
  assert.equal(Object.keys(local.coachAutoRoutes).length,2,"lost-reply recovery adopts only exact persisted request");
  assert.equal(Object.keys(local.coachChannelRequests).length,0,"successful recovery is consumed, not a standing reauthorization token");
  const a=channels.find(c=>c.tab_id===1)!,b=channels.find(c=>c.tab_id===2)!;
  assert.notEqual(a.channel_id,b.channel_id);assert.equal((await scope()).grants.length,0,"legacy grants untouched");
  reader=new Database(events.path,{readonly:true});
  assert.equal(notificationDelivery(reader,ws,a.channel_id).chatUrl,urlA);
  assert.throws(()=>notificationDelivery(reader!,ws),/GRANT_REQUIRED/,"never select a recent channel");
  const task=fixtureTask(workspace,ws);
  function complete(channel:NotificationChannel,operationId:string,sessionId="ses_"+operationId){
    const delivery=channelDelivery(channel),userMessageId="u_"+operationId;
    events.beginOpenCodeTask({workspaceId:ws,operationId,sessionId,directory:workspace,task,stageId:"test",requestHash:"a".repeat(64),delivery,sendTool:"opencode_task_send"});
    events.acceptOpenCodeTask(ws,operationId,userMessageId);
    return events.recordOpenCodeCompletion(ws,operationId,userMessageId,{
      source:"opencode",workspaceId:ws,operationId,sessionId,userMessageId,assistantMessageId:"a_"+operationId,
      sourceRoot:workspace,requestHash:"a".repeat(64),task,stageId:"test",delivery,sendTool:"opencode_task_send",
      finalFingerprint:"b".repeat(64),assistant:{text:"PRIVATE_NOT_IN_FEED"},
      report:{schema:"DEVSPACE_CODEX_REPORT_CHECK_V1",valid:true,status:"READY_FOR_REVIEW",code:"REPORT_VALID_UNVERIFIED_CLAIMS",
        reportSha256:"c".repeat(64),testsIndependentlyVerified:false}});
  }
  const eventA=complete(a,"channelA"),eventB=complete(b,"channelB");
  await pump();await pump();await pump();
  assert.equal(sent.length,2,JSON.stringify(session.coachAutoLastCheck));assert(sent.find(s=>s.id===1)?.msg.instruction.includes("channelA"));
  assert(sent.find(s=>s.id===2)?.msg.instruction.includes("channelB"));
  assert(!sent.find(s=>s.id===1)?.msg.instruction.includes("channelB"));
  assert.equal(events.webGptTurnAck(ws,eventA.eventId),undefined,"simulated DOM does not create real ACK");
  const taskPage=await api("/browser-notification/channel-tasks?channelId="+a.channel_id).then(r=>r.json()) as any;
  assert.equal(taskPage.rows.length,1);assert.equal(taskPage.rows[0].operationId,"channelA");
  assert.equal(taskPage.rows[0].notification,"DOM_SUBMITTED");assert.equal(taskPage.rows[0].review,"PENDING");
  assert.equal(taskPage.rows[0].acknowledgedAt,null);assert.equal(taskPage.rows[0].testedAt,null);
  assert(!JSON.stringify(taskPage).includes("PRIVATE_NOT_IN_FEED"));
  // Unknown submission in A must not stop independent B in the SAME project.
  const uncertainA=complete(a,"channelAuncertain");
  const keyA=ws+":channelAuncertain:"+uncertainA.eventId;
  local.coachAutoLedger={...local.coachAutoLedger,[keyA]:{state:"needs_attention",deliveryWorkspaceId:a.channel_id,at:new Date().toISOString()}};
  complete(b,"channelBnext");
  await pump();await pump();
  assert.equal(sent.length,3,"independent channel B proceeds despite A uncertainty");
  assert.equal(sent[2].id,2);
  // Pause, restore exact same conversation to a new tab, no consent renewal.
  active=1;assert((await send({type:"COACH_AUTO_PAUSE",workspaceId:a.channel_id})).ok);
  tabs.delete(1);tabs.set(3,{id:3,url:urlA});active=3;
  const restored=await send({type:"COACH_CHANNEL_RESTORE",channelId:a.channel_id});assert(restored.ok,JSON.stringify(restored));
  const aRestored=(await scope()).channels.find((c:any)=>c.channel_id===a.channel_id);
  assert.equal(aRestored.tab_id,3);assert.equal(aRestored.expires_at,a.expires_at);assert.equal(aRestored.nonce,a.nonce);
  const revoked=await send({type:"COACH_CHANNEL_REVOKE",channelId:a.channel_id});assert(revoked.ok);
  assert.throws(()=>events.assertDeliveryRoute(channelDelivery(a)),/NOT_CLAIMED/);
  events.assertDeliveryRoute(channelDelivery(b));
  await send({type:"COACH_CHANNEL_SNAPSHOT"});assert(!local.coachAutoRoutes[a.channel_id],"snapshot cannot revive revoked channel");
  await pump();restartWorker();await pump();await pump();
  assert.equal(sent.length,3,"restart/read/revoke never replays settled or uncertain events");
  // Same exact chat may explicitly connect a second approved project without a worktree.
  lostBeforeCommit=true;
  assert.equal((await send({type:"COACH_CHANNEL_CREATE",workspaceId:"ws_other",url:urlA,tabId:3,label:"另一个项目"})).ok,false);
  const pendingId=Object.keys(local.coachChannelRequests)[0];
  assert(pendingId);const requestBefore=JSON.stringify(local.coachChannelRequests[pendingId]);
  assert((await send({type:"COACH_CHANNEL_RETRY_CREATE",channelId:pendingId})).ok);
  const c=(await scope()).channels.find((c:any)=>c.channel_id===pendingId);
  assert.equal(c.workspace_id,"ws_other");assert.equal(c.chat_url,urlA);
  assert.equal(c.nonce,JSON.parse(requestBefore).nonce,"retry uses original nonce and identity");
  complete(c,"otherProjectChannel");await pump();await pump();
  assert.equal(sent.length,4);assert.equal(sent[3].id,3);
  assert(sent[3].msg.instruction.includes(ws),"execution workspace is never replaced by delivery project");
  // New chat handover exercises actual worker + HTTP + both durable stores.
  events.beginManagedOpenCodeSession({workspaceId:ws,operationId:"managedB",directory:workspace,task,
    delivery:channelDelivery(b),baseUrl:"http://127.0.0.1:49374",requestHash:"b".repeat(64),
    model:{providerID:"fixture",id:"fixture"},agent:"build"});
  events.acceptManagedOpenCodeSession(ws,"managedB","ses_channelB",true);
  tabs.set(4,{id:4,url:"https://chatgpt.com/c/44444444"});active=4;
  await workerEnv.waitIdle();
  const take={type:"COACH_CHANNEL_WORK_CREATE",workspaceId:ws,sessionId:"ses_channelB",
    expectedHandoffId:null,url:tabs.get(4)!.url,tabId:4};
  assert.equal((await send(take,{id:ext,url:urlB})).ok,false,"chat scripts cannot request takeover");
  lostHandoffReply=true;
  assert.equal((await send(take)).ok,false);
  await workerEnv.waitIdle();
  const pending=await send({type:"COACH_CHANNEL_WORKS"}),work=pending.works[0];
  assert.equal(work.handoffState,"PENDING");
  assert.equal(Object.keys(pending.pendingRequests).length,1,"uncertain HTTP response keeps exact replay request");
  const recoveredHandoff=await send({type:"COACH_CHANNEL_WORK_RETRY",key:ws+":ses_channelB"});
  assert.equal(recoveredHandoff.handoff.handoffId,work.handoffId);
  await pump();await pump();
  const handoffMessages=sent.filter(s=>s.msg.instruction.includes("opencode_work_resume"));
  assert.equal(handoffMessages.length,1,"lost HTTP response never duplicates handover DOM send");
  assert.equal(handoffMessages[0].id,4);
  complete(b,"afterHandoff","ses_channelB");await pump();
  assert.equal(sent.filter(s=>s.msg.instruction.includes("afterHandoff")).length,0,"pending handover suppresses completion delivery");
  const originalTasks=await api("/browser-notification/channel-tasks?channelId="+b.channel_id).then(r=>r.json()) as any;
  assert.equal(originalTasks.rows.find((t:any)=>t.operationId==="afterHandoff").replaced,true);
  const targetTasks=await api("/browser-notification/channel-tasks?channelId="+work.channelId).then(r=>r.json()) as any;
  assert(targetTasks.rows.some((t:any)=>t.operationId==="afterHandoff"));
  assert.equal(events.webGptTurnAck(ws,eventB.eventId),undefined);
  // Fixture operator confirmation is NOT a real receiving Web GPT turn.
  events.confirmWorkHandoff(ws,"ses_channelB",work.handoffId,work.handoff.packetSha256);
  await pump();await pump();
  const resumed=sent.filter(s=>s.msg.instruction.includes("afterHandoff"));
  assert.equal(resumed.length,1);assert.equal(resumed[0].id,4,"original immutable packet projects only to successor");
  assert.equal(sent.filter(s=>s.msg.instruction.includes("operationId=channelB ")).length,1,"previously delivered event is not replayed to successor");
  restartWorker();await pump();await pump();
  assert.equal(sent.filter(s=>s.msg.instruction.includes("opencode_work_resume")).length,1,"worker restart does not replay handover");
  console.log("CHANNEL_HTTP_EXTENSION_PASS: two chats / one project, exact HTTP feed-to-tab routing, no cross-delivery, lost reply recovery, scoped task read model, no fabricated ACK, revoke and exact-tab restore. Browser/LLM boundary simulated.");
}finally{reader?.close();await manager.close();events.close();rmSync(root,{recursive:true,force:true});}
