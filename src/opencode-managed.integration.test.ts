/** Offline MCP/native API fixture; never a real Web GPT ACK. */
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import Database from 'better-sqlite3';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {CoachReviewEventStore} from './coach-review-events.js';
import {OperationRegistry} from './operation-registry.js';
import {CoachReviewGate} from './coach-review-gate.js';
import {fixtureTask,fixtureDocument} from './coach-contract-fixture.js';
import {freezeTask,sha256} from './coach-task-contract.js';
import {OpenCodeSessionAdapter} from './opencode-session-adapter.js';
import {registerManagedOpenCodeTools,startOpenCodeSessionRecovery} from './server/tools-opencode-session.js';
import type {ServerContext} from './server/server-types.js';
import {initializeNotificationChannels,createNotificationChannel,channelDelivery} from './coach-notification-channels.js';
import {initializeWorkHandoffs,createWorkHandoff} from './coach-work-handoffs.js';

const root=realpathSync(mkdtempSync(join(tmpdir(),'managed-opencode-'))),workspace=join(root,'project');mkdirSync(workspace);
const ws='ws_managed',sessionId='ses_managedfixture',model={providerID:'openai',id:'fixture',variant:'default'};
const events=new CoachReviewEventStore(join(root,'events')),operations=new OperationRegistry(join(root,'operations'));
const task=fixtureTask(workspace,ws),delivery={workspaceId:'ws_destination',nonce:'1'.repeat(32),source:'paired_chrome_extension' as const};
const receipts=new Database(join(dirname(events.path),'coach-delivery-receipts.sqlite'));
receipts.exec("CREATE TABLE browser_notification_grants(workspace_id TEXT PRIMARY KEY,chat_url TEXT,tab_id INTEGER,nonce TEXT,consent_revision INTEGER,expires_at INTEGER,revoked_at TEXT,source TEXT,permission TEXT)");
receipts.prepare('INSERT INTO browser_notification_grants VALUES(?,?,?,?,?,?,NULL,?,?)').run(delivery.workspaceId,'https://chatgpt.com/c/managed-fixture',1,delivery.nonce,1,Date.now()+60000,delivery.source,'review_notification_only');
events.recordBrowserRouteClaim(delivery.workspaceId,'2'.repeat(32),'https://chatgpt.com/c/legacy-fixture');
const saved={...process.env},originalAuthorize=OpenCodeSessionAdapter.authorize,originalCreate=OpenCodeSessionAdapter.createTaskSession;
process.env.DEVSPACE_OPENCODE_TASK_SESSIONS='true';
process.env.DEVSPACE_OPENCODE_TEST_DIRECTORY=join(root,'missing-legacy-directory');
 let creates=0,posts=0,reads=0,completed=false,lostReply=false,selection=model,paginatedReads=0;
  let completedAt=121;
let assistantModel:{providerID:string;id:string;variant?:string}=model;
let releaseCreate:()=>void=()=>{};
const createBarrier=new Promise<void>(resolve=>{releaseCreate=resolve;});
let holdFirstCreate=true,changeAfterIdle=false;
const adapter=await originalAuthorize({baseUrl:'http://127.0.0.1:49374',directory:workspace,sessionId,request:async(method,path)=>{
 if(path.endsWith('/prompt')){posts++;return {status:200,body:{id:'u'+posts}};}
 if(path==='/api/session/active'){if(changeAfterIdle)selection={...model,id:'changed-after-idle'};return {status:200,body:{}};}
 if(path===`/api/session/${sessionId}`){reads++;return {status:200,body:{id:sessionId,location:{directory:workspace},agent:'build',model:selection}};}
 if(path.includes('/message')){
   const query=new URL('http://localhost'+path).searchParams;
   const transcript=posts?[{id:'u'+posts,type:'user',time:{created:1}},
     ...(completed?[...Array.from({length:110},(_,i)=>({id:`step_${posts}_${i}`,type:'assistant',model,time:{created:i+2,completed:i+3},finish:'tool-calls'})),
        {id:'a'+posts,type:'assistant',model:assistantModel,time:{created:120,completed:completedAt},finish:'stop',content:[{type:'text',text:'fixture'}]}]:[])]:[];
   if(query.get('order')==='desc')return {status:200,body:{data:transcript.slice(-50).reverse(),cursor:{next:null,previous:null}}};
   const offset=Number(query.get('cursor')??0);if(offset)paginatedReads++;
   return {status:200,body:{data:transcript.slice(offset,offset+50),cursor:{previous:null,next:
     offset+50<transcript.length?String(offset+50):null}}};
 }
 throw Error('unexpected '+method+' '+path);
}});
OpenCodeSessionAdapter.authorize=async()=>adapter;
OpenCodeSessionAdapter.createTaskSession=async()=>{creates++;if(holdFirstCreate)await createBarrier;if(lostReply)throw Error('lost reply');return {id:sessionId,location:{directory:workspace},agent:'build',model};};
const ctx={config:{readOnly:false,allowedRoots:[workspace]},operations,coachReviewEvents:events,
 workspaces:{getWorkspace(id:string){if(![ws,delivery.workspaceId].includes(id))throw Error('wrong workspace');return {id,root:workspace};}},
 opencodeSendingSessions:new Set<string>(),opencodeSettlingOperations:new Set<string>(),opencodeRecoveryAbort:new AbortController()} as unknown as ServerContext;
const server=new McpServer({name:'managed-fixture',version:'1'}),client=new Client({name:'managed-client',version:'1'});
registerManagedOpenCodeTools(server,ctx);
const [a,b]=InMemoryTransport.createLinkedPair();await server.connect(b);await client.connect(a);
const create=(operationId:string,extra={})=>client.callTool({name:'opencode_task_session_create',arguments:{workspaceId:ws,operationId,task,delivery,title:'fixture',agent:'build',model,...extra}});
const send=(operationId:string,extra={})=>client.callTool({name:'opencode_task_send',arguments:{workspaceId:ws,sessionId,operationId,task,delivery,text:'fixture task',...extra}});
const status=(operationId:string)=>client.callTool({name:'opencode_task_session_status',arguments:{workspaceId:ws,operationId}});
async function until(check:()=>boolean){const end=Date.now()+6000;while(!check()){if(Date.now()>end)throw Error('timeout');await new Promise(r=>setTimeout(r,25));}}
try{
 assert.equal((await create('wrong-task',{task:{...task,sha256:'0'.repeat(64)}})).isError,true);assert.equal(creates,0);
 assert.equal((await create('wrong-grant',{delivery:{...delivery,nonce:'2'.repeat(32)}})).isError,true);assert.equal(creates,0);
 assert.throws(()=>events.assertDeliveryRoute({...delivery,source:undefined}),/ROUTE_NOT_CLAIMED/);
 const destination=await client.callTool({name:'opencode_task_delivery',arguments:{workspaceId:delivery.workspaceId}});
 assert.equal((destination.structuredContent as any).destination.ownerIdentityVerified,false);
 initializeNotificationChannels(receipts);
 const channel=createNotificationChannel(receipts,{workspaceId:delivery.workspaceId,channelId:'ch_'+'a'.repeat(32),nonce:'b'.repeat(32),
   url:'https://chatgpt.com/g/project/c/12345678',tabId:7,label:'exact MCP channel',createdAt:Date.now()},[delivery.workspaceId]);
 const channels=await client.callTool({name:'opencode_task_channels',arguments:{workspaceId:delivery.workspaceId}});
 assert.equal((channels.structuredContent as any).channels.length,1);
 assert.equal((channels.structuredContent as any).channels[0].channelId,channel.channel_id);
 assert.equal(Object.hasOwn((channels.structuredContent as any).channels[0],'nonce'),false);
 assert(!JSON.stringify(channels.structuredContent).includes(channel.nonce),'channel inventory does not disclose the grant nonce');
 assert.equal((await client.callTool({name:'opencode_task_channels',arguments:{workspaceId:'outside'}})).isError,true);
 const exact=await client.callTool({name:'opencode_task_delivery',arguments:{workspaceId:delivery.workspaceId,channelId:channel.channel_id}});
 assert.equal((exact.structuredContent as any).destination.delivery.consentRevision,1);
 assert.equal((exact.structuredContent as any).destination.chatUrl,channel.chat_url);
 const legacyAgain=await client.callTool({name:'opencode_task_delivery',arguments:{workspaceId:delivery.workspaceId}});
 assert.equal((legacyAgain.structuredContent as any).destination.delivery.channelId,undefined,'legacy lookup never auto-selects a channel');
 assert.equal(creates,0,'discovery creates no native Session');
 const accept=events.acceptManagedOpenCodeSession.bind(events);let gap=true;
 events.acceptManagedOpenCodeSession=(...args:Parameters<typeof accept>)=>{if(gap){gap=false;throw Error('acceptance journal gap');}return accept(...args);};
 const firstCreate=create('create-one');await until(()=>creates===1);
 const concurrent=await Promise.all([create('create-one'),create('competing-create')]);
 assert(concurrent.every(result=>result.isError));assert.equal(creates,1,'concurrent creates never issue a second native POST');
 assert.equal(operations.getOperation('competing-create'),null,'known duplicate task is refused before a new operation starts');
 const pendingStatus=await status('create-one');
 assert.equal((pendingStatus.structuredContent as any).binding.state,'CREATING');
 assert.equal((pendingStatus.structuredContent as any).binding.recovery,'UNCERTAIN_DO_NOT_CREATE_OR_ADOPT');
 holdFirstCreate=false;releaseCreate();
 assert.equal((await firstCreate).isError,true);assert.equal(creates,1);
 const readsBeforeStatus=reads,acceptedStatus=await status('create-one');
 assert.equal(reads,readsBeforeStatus,'durable status does not call the native API');
 assert.equal((acceptedStatus.structuredContent as any).binding.acceptedSessionId,sessionId);
 assert.equal((acceptedStatus.structuredContent as any).binding.recovery,'REPLAY_EXACT_CREATE_TO_RECONCILE');
 selection={...model,id:'wrong-created-model'};
 assert.equal((await create('create-one')).isError,true);assert.equal(creates,1,'accepted creation cannot reconcile the wrong model');
 selection=model;
  receipts.prepare("UPDATE browser_notification_grants SET revoked_at='fixture'").run();
  assert.equal((await create('create-one')).isError,true);assert.equal(creates,1,'reconciliation does not bypass a revoked grant');
  assert.equal(((await status('create-one')).structuredContent as any).binding.deliveryValid,false);
 receipts.prepare("UPDATE browser_notification_grants SET revoked_at=NULL").run();
 const recordSuccess=operations.recordSuccess.bind(operations);let successGap=true;
 operations.recordSuccess=(...args:Parameters<typeof recordSuccess>)=>{
  if(successGap){successGap=false;throw Error('registry completion gap');}return recordSuccess(...args);
 };
 assert.equal((await create('create-one')).isError,true);assert.equal(creates,1);
 const readyGap=(await status('create-one')).structuredContent as any;
 assert.equal(readyGap.binding.state,'READY','a post-acceptance failure cannot downgrade durable READY');
 assert.equal(readyGap.binding.recovery,'REPLAY_EXACT_CREATE_TO_RECONCILE');
 assert.equal((await create('create-one')).isError??false,false);assert.equal(creates,1);
 assert.equal((await create('create-one')).isError??false,false);assert.equal(creates,1);
 assert.equal((await create('create-one',{title:'changed'})).isError,true);
 assert.equal((await create('duplicate-task')).isError,true);assert.equal(creates,1,'another operation cannot create a second root Session for the same frozen task');
 assert.equal(operations.getOperation('duplicate-task'),null);
 assert.equal((await send('wrong-session',{sessionId:'ses_other'})).isError,true);
 assert.equal((await send('wrong-delivery',{delivery:{...delivery,nonce:'2'.repeat(32)}})).isError,true);
 selection={...model,id:'changed'};assert.equal((await send('changed-model')).isError,true);selection=model;
 changeAfterIdle=true;assert.equal((await send('late-model-change')).isError,true);
 changeAfterIdle=false;selection=model;
 assert.equal(operations.getOperation('late-model-change'),null);
 assert.equal(posts,0);
 const parallelSends=await Promise.all([send('send-one'),send('send-one')]);
 assert(parallelSends.some(result=>!result.isError));assert.equal(posts,1,'concurrent sends/replays only POST once');
 assert.equal((await send('send-one')).isError??false,false);assert.equal(posts,1);
 assert.equal((await send('overlap')).isError,true);
 ctx.opencodeRecoveryAbort.abort();await until(()=>ctx.opencodeSettlingOperations.size===0);
  ctx.opencodeRecoveryAbort=new AbortController();completed=true;
  const terminalObservation=await client.callTool({name:'opencode_task_session_observe',arguments:{workspaceId:ws,sessionId,operationId:'send-one'}});
  assert.equal((terminalObservation.structuredContent as any).settlement.assessment,'NATIVE_COMPLETED_EVIDENCE_NOT_FROZEN');
  assert.equal(operations.getOperation('send-one')?.status,'running','read-only diagnosis cannot settle or send');
  assert.equal(events.getOpenCodeTask(ws,'send-one')!.event_id,null);
  const markUncertain=events.markOpenCodeTaskUncertain.bind(events);let held=0;
  events.markOpenCodeTaskUncertain=(...args:Parameters<typeof markUncertain>)=>{held++;return markUncertain(...args);};
  const stopHeld=startOpenCodeSessionRecovery(ctx);await until(()=>held>0);stopHeld();
  await until(()=>ctx.opencodeSettlingOperations.size===0);
  assert.equal(events.getOpenCodeTask(ws,'send-one')!.event_id,null,'historical completion without frozen evidence must not recapture the present worktree');
   assert.equal(operations.getOperation('send-one')?.status,'running');
   const heldDiagnostic=events.getOpenCodeTask(ws,'send-one')!.settlementDiagnostic;
   assert.equal(heldDiagnostic?.firstCode,'OPENCODE_TASK_RECOVERY_REQUIRES_EVIDENCE_RECONCILIATION');
   const heldObservation=await client.callTool({name:'opencode_task_session_observe',arguments:{workspaceId:ws,sessionId,operationId:'send-one'}});
   assert.equal((heldObservation.structuredContent as any).settlement.diagnostic.firstCode,heldDiagnostic.firstCode);
  assert.equal(posts,1);
  completed=false;
  const stop=startOpenCodeSessionRecovery(ctx);
  await until(()=>ctx.opencodeSettlingOperations.size>0);
  completedAt=Date.now()+1;completed=true;
  await until(()=>operations.getOperation('send-one')?.status==='succeeded');stop();
  assert.equal(posts,1,'recovery with stale legacy directory must not resend');
  assert(paginatedReads>=2,'restart recovery must read beyond 50 messages before settling');
  const packet=events.getEvidence(ws,'send-one') as any;
 assert.equal(packet.sendTool,'opencode_task_send');assert.deepEqual(packet.delivery,delivery);
  const native=events.getOpenCodeTask(ws,'send-one')!;
  assert.equal(native.state,'COMPLETED');
  const frozenEventId=native.event_id;
  assert.equal((await send('send-one')).isError??false,false);
  assert.equal(posts,1,'terminal replay returns cached result, never sends again');
  assert.equal(events.getOpenCodeTask(ws,'send-one')!.event_id,frozenEventId);
  assert.deepEqual(events.getEvidence(ws,'send-one'),packet,'recovery/replay never replace immutable evidence');
 const review={workspaceId:ws,workspaceRoot:workspace,operationId:'send-one',eventId:native.event_id!,evidenceSha256:packet.evidenceSha256,decision:'REWORK' as const};
 // Fixture-only receiving turn; this must never be used as live wakeup proof.
 events.recordWebGptTurnAck(review);
  await new CoachReviewGate({events,tasks:{} as any}).submit(review);
  // Explicit fixture-only browser handover; no real receiving-turn claim.
  initializeWorkHandoffs(receipts);
  const eventReader=new Database(events.path,{readonly:true});
  let handoff;
  try{handoff=createWorkHandoff(eventReader,receipts,{handoffId:'ho_'+'c'.repeat(32),workspaceId:ws,sessionId,
    channelId:channel.channel_id,expectedHandoffId:null,createdAt:Date.now()},[delivery.workspaceId]);}
  finally{eventReader.close();}
  assert.equal((await send('pending-handover')).isError,true);assert.equal(posts,1);
  const context=await client.callTool({name:'opencode_work_context',arguments:{workspaceId:ws,sessionId}});
  assert.equal((context.structuredContent as any).works[0].handoff.packetSha256,handoff.packetSha256);
  assert.equal((await client.callTool({name:'opencode_work_resume',arguments:{workspaceId:ws,sessionId,handoffId:handoff.handoffId,packetSha256:'0'.repeat(64)}})).isError,true);
  assert.equal((await client.callTool({name:'opencode_work_resume',arguments:{workspaceId:ws,sessionId,handoffId:handoff.handoffId,packetSha256:handoff.packetSha256}})).isError??false,false);
  assert.equal((await send('old-destination')).isError,true);assert.equal(posts,1,'old delivery cannot dispatch after transfer');
  const resumedDelivery=channelDelivery(channel);
  completed=false;
  assert.equal((await send('rework-one',{parentOperationId:'send-one',delivery:resumedDelivery})).isError??false,false);assert.equal(posts,2);
  assert.equal((await send('rework-one',{parentOperationId:'send-one',delivery:resumedDelivery})).isError??false,false);assert.equal(posts,2);
  assistantModel={...model,id:'wrong-assistant-model'};completed=true;
  await until(()=>events.getOpenCodeTask(ws,'rework-one')?.settlementDiagnostic?.lastCode==='OPENCODE_TASK_MODEL_MISMATCH');
  assert.equal(events.getOpenCodeTask(ws,'rework-one')!.event_id,null,'wrong final model cannot create evidence');
  assert.equal(operations.getOperation('rework-one')?.status,'running');
  assert.equal(posts,2,'failed settlement must not repeat the native prompt');
  assistantModel={providerID:model.providerID,id:model.id};
  await until(()=>operations.getOperation('rework-one')?.status==='succeeded');
  assert.equal(posts,2,'omitted final default variant settles without redispatch');
  assert.equal((events.getEvidence(ws,'rework-one') as any)?.report?.valid,false,'invalid/missing report is retained as a finding, not a lost completion');
 assert.equal(events.getOpenCodeTask(ws,'rework-one')!.binding.sessionId,sessionId);
 const getNative=events.getOpenCodeTask.bind(events);
 events.getOpenCodeTask=(...args:Parameters<typeof getNative>)=>{
  const run=getNative(...args);
  return run&&args[1]==='send-one'?{...run,binding:{...run.binding,sessionId:'ses_unrelated'}}:run;
 };
 const mismatchedObservation=await client.callTool({name:'opencode_task_session_observe',arguments:{workspaceId:ws,sessionId,operationId:'send-one'}});
 assert.equal(mismatchedObservation.isError??false,false);
 assert.equal((mismatchedObservation.structuredContent as any).operation,undefined,'observation cannot project another Session operation');
 events.getOpenCodeTask=getNative;
  const reopened=new CoachReviewEventStore(join(root,'events'));assert.equal(reopened.managedOpenCodeSessionById(ws,sessionId)?.state,'READY');
  assert.equal(reopened.getOpenCodeTask(ws,'rework-one')!.settlementDiagnostic.firstCode,'OPENCODE_TASK_MODEL_MISMATCH','diagnosis survives store reopen');
  reopened.close();
  receipts.prepare('UPDATE browser_notification_grants SET expires_at=0').run();
  assert.throws(()=>events.assertDeliveryRoute(delivery),/ROUTE_NOT_CLAIMED/);
  assert.equal((await send('expired')).isError,true);assert.equal(posts,2);
  assert.equal(((await status('create-one')).structuredContent as any).binding.deliveryValid,true,'expired predecessor does not invalidate active successor');
  receipts.prepare('UPDATE browser_notification_channels SET expires_at=0 WHERE channel_id=?').run(channel.channel_id);
  assert.equal(((await status('create-one')).structuredContent as any).binding.deliveryValid,false,'expired successor fails closed');
  assert.equal((await send('expired-successor',{delivery:resumedDelivery})).isError,true);assert.equal(posts,2);
 receipts.prepare('UPDATE browser_notification_grants SET expires_at=?').run(Date.now()+60000);
 const lostDoc=fixtureDocument.replace('task_id: fixture-task','task_id: lost-task'),lostPath='.devspace/coach/tasks/lost-task/TASK.md';
 mkdirSync(join(workspace,'.devspace/coach/tasks/lost-task'),{recursive:true});writeFileSync(join(workspace,lostPath),lostDoc);
 const lostTask=freezeTask(workspace,ws,{workspaceId:ws,taskId:'lost-task',taskPath:lostPath,version:1,sha256:sha256(lostDoc)});
 lostReply=true;assert.equal((await create('lost-create',{task:lostTask})).isError,true);assert.equal(creates,2);
 assert.equal((await create('lost-create',{task:lostTask})).isError,true);assert.equal(creates,2,'uncertain creates never POST twice');
 const lostStatus=(await status('lost-create')).structuredContent as any;
 assert.equal(lostStatus.binding.state,'UNCERTAIN');assert.equal(lostStatus.binding.acceptedSessionId,null);
 assert.equal(lostStatus.binding.recovery,'UNCERTAIN_DO_NOT_CREATE_OR_ADOPT');
 assert.equal((await create('lost-replacement',{task:lostTask})).isError,true);assert.equal(creates,2,'a new ID cannot bypass an uncertain task binding');
 assert.equal(events.browserRouteClaim(delivery.workspaceId)?.nonce,'2'.repeat(32),'legacy authority untouched');
 const ro=new McpServer({name:'managed-ro',version:'1'}),rc=new Client({name:'managed-ro-client',version:'1'});
 registerManagedOpenCodeTools(ro,{...ctx,config:{...ctx.config,readOnly:true}} as ServerContext);
 const [ra,rb]=InMemoryTransport.createLinkedPair();await ro.connect(rb);await rc.connect(ra);
  assert.deepEqual((await rc.listTools()).tools.map(t=>t.name).sort(),['opencode_task_channels','opencode_task_delivery','opencode_task_session_observe','opencode_task_session_status','opencode_work_context']);
 await rc.close();await ro.close();
 console.log('OPENCODE_MANAGED_PASS: isolated MCP create/reconcile/replay/send/restart, selection and namespace/expiry enforcement. NOT live acceptance.');
}finally{
 releaseCreate();
 ctx.opencodeRecoveryAbort.abort();await until(()=>ctx.opencodeSettlingOperations.size===0);
 OpenCodeSessionAdapter.authorize=originalAuthorize;OpenCodeSessionAdapter.createTaskSession=originalCreate;
 for(const key of ['DEVSPACE_OPENCODE_TASK_SESSIONS','DEVSPACE_OPENCODE_TEST_DIRECTORY']){if(saved[key]===undefined)delete process.env[key];else process.env[key]=saved[key];}
 await client.close();await server.close();receipts.close();events.close();operations.close();rmSync(root,{recursive:true,force:true});
}
