/** Isolated MCP + native-API fixture. Not a real model or Web GPT wakeup. */
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync,unlinkSync,truncateSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import Database from 'better-sqlite3';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {CoachReviewEventStore} from './coach-review-events.js';
import {OperationRegistry} from './operation-registry.js';
import {fixtureTask} from './coach-contract-fixture.js';
import {CoachReviewGate} from './coach-review-gate.js';
import {OpenCodeSessionAdapter} from './opencode-session-adapter.js';
import {registerOpenCodeSessionTestTool,startOpenCodeSessionRecovery} from './server/tools-opencode-session.js';
import {registerCodexReviewTools} from './server/tools-codex-review.js';
import {requiredCapabilityForTool,exposedToolNames,toolNamesFor} from './server/server-helpers.js';
import type {ServerContext} from './server/server-types.js';

const root=realpathSync(mkdtempSync(join(tmpdir(),'opencode-requirement-'))),workspace=join(root,'workspace');mkdirSync(workspace);
const ws='ws_native',sessionId='ses_nativefixture',model={providerID:'openai',id:'fixture-model',variant:'fixture'};
const route={workspaceId:'ws_review_destination',nonce:'1'.repeat(32)};
const events=new CoachReviewEventStore(join(root,'events')),operations=new OperationRegistry(join(root,'operations'));
const task=fixtureTask(workspace,ws),spec={requirementId:'native-requirement',title:'原生会话需求',description:'隔离验证，不代表生产执行',projectName:'隔离项目',acceptance:[{id:'a1',title:'真实证据与独立审核'}],taskIds:[task.taskId],taskNames:{[task.taskId]:'原生执行任务'}};
events.createRequirement(ws,spec);
const externalDb=new Database(events.path,{readonly:true});let committedNotifications=0;
events.onCompleted(event=>{
 const row=externalDb.prepare('SELECT state,event_id FROM coach_opencode_task_runs WHERE workspace_id=? AND operation_id=?').get(event.workspaceId,event.operationId) as any;
 if(row?.state==='COMPLETED'&&row.event_id===event.eventId)committedNotifications++;
 if(event.operationId==='native-one')writeFileSync(join(workspace,'later-edit.txt'),'Workspace drift after immutable event commit');
});
const realRecordSuccess=operations.recordTurnSuccess.bind(operations);
let registryCompletionGap=true;
operations.recordTurnSuccess=(...args:Parameters<typeof realRecordSuccess>)=>{
 if(registryCompletionGap){registryCompletionGap=false;throw Error('simulated crash gap after evidence commit');}
 return realRecordSuccess(...args);
};
const realCompletion=events.recordOpenCodeCompletion.bind(events);
let frozenReconciliations=0;
events.recordOpenCodeCompletion=(...args:Parameters<typeof realCompletion>)=>{
 const run=events.getOpenCodeTask(args[0],args[1]);
 if(run?.event_id){
  const frozen=events.getEvidenceByEvent(args[0],run.event_id) as any;
  assert.equal(args[3].finalFingerprint,frozen.finalFingerprint,'Registry recovery must not recapture a changed workspace');
  frozenReconciliations++;
 }
 return realCompletion(...args);
};
let mode:'pending'|'running'|'completed'|'ambiguous'='pending',posts=0,lastPrompt='';
let completedAt=3;
let selectedAgent:string|undefined='build',selectedModel:typeof model|undefined=model;
const nativeAdapter=await OpenCodeSessionAdapter.authorize({baseUrl:'http://127.0.0.1:49374',directory:workspace,sessionId,
 request:async(method,path,_directory,data)=>{
  if(path.endsWith('/prompt')){posts++;lastPrompt=(data as {text:string}).text;return {status:200,body:{id:'u'+posts}};}
  if(path==='/api/session/active')return {status:200,body:{}};
  if(path===`/api/session/${sessionId}`)return {status:200,body:{id:sessionId,location:{directory:workspace},agent:selectedAgent,model:selectedModel}};
  if(path.includes('/message'))return {status:200,body:[{id:'u'+posts,type:'user',time:{created:1}},
   ...(mode==='pending'?[]:mode==='ambiguous'?[{id:'later-user',type:'user',time:{created:2}}]:
     [{id:'a'+posts,type:'assistant',model,time:{created:2,...(mode==='completed'?{completed:completedAt}:{})},...(mode==='completed'?{finish:'stop'}:{}),content:[{type:'text',text:'Fixture reply, not a verified test'}]}]) ]};
  throw Error('unexpected '+method+' '+path);
 }});
const originalAuthorize=OpenCodeSessionAdapter.authorize;
OpenCodeSessionAdapter.authorize=async()=>nativeAdapter;
const saved=[process.env.DEVSPACE_OPENCODE_TEST_SESSION_ID,process.env.DEVSPACE_OPENCODE_TEST_DIRECTORY];
process.env.DEVSPACE_OPENCODE_TEST_SESSION_ID=sessionId;process.env.DEVSPACE_OPENCODE_TEST_DIRECTORY=workspace;
const ctx={config:{readOnly:false},operations,coachReviewEvents:events,
 workspaces:{getWorkspace(id:string){if(id!==ws)throw Error('unauthorized workspace');return {id,root:workspace};}},
 opencodeSendingSessions:new Set<string>(),opencodeSettlingOperations:new Set<string>(),opencodeRecoveryAbort:new AbortController()} as unknown as ServerContext;
const server=new McpServer({name:'native-fixture',version:'1'}),client=new Client({name:'native-fixture-client',version:'1'});
registerOpenCodeSessionTestTool(server,ctx);
registerCodexReviewTools(server,ctx);
const [a,b]=InMemoryTransport.createLinkedPair();await server.connect(b);await client.connect(a);
const current=()=>events.requirementProgress(ws).rows[0];
async function until(check:()=>boolean){const end=Date.now()+6000;while(!check()){if(Date.now()>end)throw Error('fixture timeout');await new Promise(r=>setTimeout(r,25));}}
 const send=(operationId:string,extra={})=>client.callTool({name:'opencode_test_session_send',arguments:{workspaceId:ws,sessionId,operationId,text:'Complete the frozen task',task,delivery:route,...extra}});
try{
 assert.equal(requiredCapabilityForTool('opencode_test_session_send'),'runner.execute');
 const denied=await send('denied',{workspaceId:'ws_other'});assert.equal(denied.isError,true);assert.equal(posts,0);
 const stale=await send('stale',{task:{...task,sha256:'0'.repeat(64)}});assert.equal(stale.isError,true);assert.equal(posts,0);
 selectedAgent=undefined;assert.equal((await send('missing-agent')).isError,true);assert.equal(posts,0);
 selectedAgent='build';selectedModel=undefined;assert.equal((await send('missing-model')).isError,true);assert.equal(posts,0);
 selectedModel=model;
 assert.equal((await send('unclaimed')).isError,true);assert.equal(posts,0);
 events.recordBrowserRouteClaim(route.workspaceId,route.nonce,'https://chatgpt.com/c/native-fixture-001');
 const oversized=join(workspace,'oversized.bin');writeFileSync(oversized,'');truncateSync(oversized,33*1024*1024);
 const tooBroad=await send('oversized-workspace');
 assert.equal(tooBroad.isError,true);assert.match(JSON.stringify(tooBroad),/CODEX_SNAPSHOT_LIMIT/);
 assert.equal(posts,0);assert.equal(operations.getOperation('oversized-workspace'),null);
 unlinkSync(oversized);
 assert.equal((await send('missing-task',{task:undefined})).isError,true);
 assert.equal((await send('wrong-delivery',{delivery:{...route,nonce:'2'.repeat(32)}})).isError,true);
 assert.equal((await send('wrong-parent',{parentOperationId:'not-a-native-parent'})).isError,true);assert.equal(posts,0);
 const realAccept=events.acceptOpenCodeTask.bind(events);let acceptanceGap=true;
 events.acceptOpenCodeTask=(...args:Parameters<typeof realAccept>)=>{
  if(acceptanceGap){acceptanceGap=false;throw Error('simulated crash gap after Registry acceptance');}
  return realAccept(...args);
 };
 assert.equal((await send('native-one')).isError,true);
 assert.equal(posts,1);assert.equal(events.getOpenCodeTask(ws,'native-one')?.user_message_id,null);
 const sent=await send('native-one');assert.equal(sent.isError??false,false,JSON.stringify(sent));
 assert.equal(events.getOpenCodeTask(ws,'native-one')?.user_message_id,'u1','exact retry reconciles the acceptance gap without restart');
 assert.equal((sent.structuredContent as any).receipt,'ACCEPTED');assert.equal(current().state,'UNKNOWN');assert.equal(posts,1);
 assert.match(lastPrompt,/Authoritative task:/);assert.match(lastPrompt,/results\/native-one.json/);
 assert.equal((await send('native-one')).isError??false,false);assert.equal(posts,1,'retry must not dispatch again');
  assert.equal((await send('native-one',{text:'different'})).isError,true);
  assert.equal((await send('native-one',{delivery:{...route,nonce:'3'.repeat(32)}})).isError,true);
  assert.equal(posts,1,'delivery participates in replay identity');
 assert.equal((await send('overlap')).isError,true);assert.equal(posts,1,'idle API cannot override unsettled operation');
 const delivery={kind:'deliver' as const,summary:'Fixture only',criteria:[{criterionId:'a1',operationId:'native-one',evidenceSha256:'a'.repeat(64),explanation:'Fixture review'}]};
 const update=(change:any)=>events.changeRequirement({workspaceId:ws,requirementId:spec.requirementId,operationId:'mutation-'+current().revision,expectedRevision:current().revision,change});
 assert.throws(()=>update(delivery),/NOT_READY/);
 mode='running';await until(()=>current().state==='RUNNING');
 const output='fixture independent command exited 0\n';writeFileSync(join(workspace,'test-output.txt'),output);
 writeFileSync(join(workspace,`.devspace/coach/tasks/${task.taskId}/results/native-one.json`),JSON.stringify({schema:'DEVSPACE_CODEX_REPORT_V1',task_id:task.taskId,task_sha256:task.sha256,operation_id:'native-one',stage_id:'opencode',status:'READY_FOR_REVIEW',summary:'Fixture output',changes:['fixture'],test_results:[{command:'fixture test',exit_code:0,evidence_path:'test-output.txt',evidence_sha256:createHash('sha256').update(output).digest('hex')}],remaining:[],issues:[],next_action:'Independent review',evidence_paths:['test-output.txt']}));
 completedAt=Date.now()+1;mode='completed';await until(()=>operations.getOperation('native-one')?.status==='succeeded');
 assert.equal(frozenReconciliations,1);unlinkSync(join(workspace,'later-edit.txt'));
 assert.equal(committedNotifications,1,'listeners must see the outer committed native journal, never an uncommitted nested transaction');
 assert.equal(current().state,'AWAITING_REVIEW');assert.equal(current().tasks[0].source,'opencode');
 assert(!JSON.stringify(current()).includes('Fixture reply'));
 const native=events.getOpenCodeTask(ws,'native-one')!,packet=events.getEvidenceByEvent(ws,native.event_id) as any;
  assert.equal(packet.source,'opencode');assert.equal(packet.report.valid,true);
  assert.deepEqual(packet.delivery,route);assert.deepEqual(native.binding.delivery,route);
  assert.throws(()=>events.recordOpenCodeCompletion(ws,'native-one','u1',{...packet,delivery:{...route,nonce:'2'.repeat(32)}}),/EVIDENCE_IDENTITY/);
 assert.throws(()=>events.recordOpenCodeCompletion(ws,'native-one','u1',{...packet,sessionId:'ses_wrong'}),/EVIDENCE_IDENTITY/);
 const gate=new CoachReviewGate({events,tasks:{runTask:async()=>({status:'succeeded',exitCode:0,taskId:'approved-fixture',sessionId:'test-proof',stdout:output,stderr:''})} as any});
 const review={workspaceId:ws,workspaceRoot:workspace,operationId:'native-one',eventId:native.event_id,decision:'APPROVED' as const,evidenceSha256:packet.evidenceSha256};
  await assert.rejects(gate.submit(review),/WEBGPT_TURN_ACK_REQUIRED/);
  // Simulated Web GPT boundary only. Real MCP ACK requires a DOM receipt.
  events.recordWebGptTurnAck(review);
  const readNative=events.getOpenCodeTask.bind(events);
  events.getOpenCodeTask=(...args:Parameters<typeof readNative>)=>{
    const row=readNative(...args);return row?{...row,user_message_id:'wrong-user'}:row;
  };
  await assert.rejects(gate.submit(review),/NATIVE_RUN_REQUIRED/);
  events.getOpenCodeTask=readNative;
  events.recordBrowserRouteClaim(route.workspaceId,'2'.repeat(32),'https://chatgpt.com/c/native-fixture-001');
  await assert.rejects(gate.submit(review),/ROUTE_NOT_CLAIMED/);
  events.recordBrowserRouteClaim(route.workspaceId,route.nonce,'https://chatgpt.com/c/native-fixture-001');
  await assert.rejects(gate.submit(review),/TEST_REQUIRED/);
 await gate.verifyTest({workspaceId:ws,workspaceRoot:workspace,eventId:native.event_id,taskId:'approved-fixture'});
  const approved=await client.callTool({name:'codex_agent_submit_review',arguments:{workspaceId:ws,operationId:'native-one',eventId:native.event_id,decision:'APPROVED',evidenceSha256:packet.evidenceSha256}});
  assert.equal(approved.isError??false,false,JSON.stringify(approved));assert.equal(current().state,'AWAITING_ACCEPTANCE');
 delivery.criteria[0].evidenceSha256=packet.evidenceSha256;update(delivery);assert.equal(current().state,'COMPLETED');
 // A second exact task attempt invalidates delivery immediately. Uncertain
 // correlation never keeps a stale RUNNING state and must not be resent.
 mode='pending';await send('native-two');assert.equal(current().state,'UNKNOWN');assert.equal(current().delivery,null);
 mode='running';await until(()=>current().state==='RUNNING');mode='ambiguous';await until(()=>ctx.opencodeSettlingOperations.size===0);
 assert.equal(current().state,'UNKNOWN');assert.equal(operations.getOperation('native-two')?.status,'running');
 assert.equal((await send('native-three')).isError,true);assert.equal(posts,2);
 // Recovery must use the same native acceptance and never POST a replacement.
 mode='pending';const stop=startOpenCodeSessionRecovery(ctx);
 await until(()=>ctx.opencodeSettlingOperations.size>0);completedAt=Date.now()+1;mode='completed';
 await until(()=>operations.getOperation('native-two')?.status==='succeeded');stop();assert.equal(posts,2);
 assert.equal(current().state,'AWAITING_REVIEW');
  const second=events.getOpenCodeTask(ws,'native-two')!,secondPacket=events.getEvidenceByEvent(ws,second.event_id) as any;
  events.recordWebGptTurnAck({...review,operationId:'native-two',eventId:second.event_id,evidenceSha256:secondPacket.evidenceSha256});
 await assert.rejects(gate.submit({...review,operationId:'native-two',eventId:second.event_id,evidenceSha256:secondPacket.evidenceSha256}),/REPORT_NOT_READY/);
 assert.throws(()=>events.acceptOpenCodeTask(ws,'native-two','different-user'),/ACCEPTANCE_CONFLICT/);
 assert.throws(()=>events.finishOpenCodeTask(ws,'native-two','u2','FAILED'),/TERMINAL_CONFLICT/);
 assert.throws(()=>events.beginOpenCodeTask({...second.binding,sessionId:'ses_wrong'}),/BINDING_CONFLICT/);
  const needsRework=await client.callTool({name:'codex_agent_submit_review',arguments:{workspaceId:ws,operationId:'native-two',eventId:second.event_id,evidenceSha256:secondPacket.evidenceSha256,decision:'REWORK'}});
  assert.equal(needsRework.isError??false,false,JSON.stringify(needsRework));
  assert.equal(current().state,'REWORK_REQUIRED');
  const wrongRunner=await client.callTool({name:'codex_agent_start_rework',arguments:{workspaceId:ws,parentOperationId:'native-two',operationId:'wrong-runner',task,sandbox:'workspace-write'}});
  assert.equal(wrongRunner.isError,true);assert.match(JSON.stringify(wrongRunner),/OPENCODE_REWORK_USE_NATIVE_SESSION_SEND/);
  assert.equal((await send('bad-rework',{parentOperationId:'native-two',stageId:'different'})).isError,true);
  selectedModel={...model,id:'different'};
  assert.equal((await send('bad-rework-model',{parentOperationId:'native-two'})).isError,true);
  selectedModel=model;
  writeFileSync(join(workspace,'drift.txt'),'drift');
  assert.equal((await send('stale-rework',{parentOperationId:'native-two'})).isError,true);unlinkSync(join(workspace,'drift.txt'));
  mode='pending';
  const rework=await send('native-three',{parentOperationId:'native-two'});
  assert.equal(rework.isError??false,false,JSON.stringify(rework));assert.equal(posts,3);
  assert.equal((await send('native-three',{parentOperationId:'native-two'})).isError??false,false);assert.equal(posts,3);
  assert.equal(events.getOpenCodeTask(ws,'native-three')!.binding.parentOperationId,'native-two');
  assert.throws(()=>events.beginOpenCodeTask({...events.getOpenCodeTask(ws,'native-three')!.binding,operationId:'sibling-rework'}),/PARENT_ALREADY_USED/);
  assert.equal(current().state,'UNKNOWN');
  mode='running';await until(()=>current().state==='REWORKING');
 // Read-only catalogs and registration never offer the sender.
 const ro=new McpServer({name:'native-ro',version:'1'}),rc=new Client({name:'native-ro-client',version:'1'});
 registerOpenCodeSessionTestTool(ro,{...ctx,config:{readOnly:true}} as ServerContext);
 const [ra,rb]=InMemoryTransport.createLinkedPair();await ro.connect(rb);await rc.connect(ra);
 assert.deepEqual((await rc.listTools()).tools.map(t=>t.name),['opencode_session_observe']);await rc.close();await ro.close();
 const config={readOnly:true,minimalTools:false,toolNaming:'short',widgets:'off',gitRemoteWrite:{enabled:false},godotImport:{enabled:false}} as any;
 assert(!exposedToolNames(config,toolNamesFor(config)).includes('opencode_test_session_send'));
 const db=new Database(events.path);
 const rowsBefore=JSON.stringify(db.prepare('SELECT * FROM coach_opencode_task_runs').all());
 db.pragma('query_only=ON');assert.equal(events.requirementProgress(ws).rows[0].tasks[0].state,'RUNNING');
 assert.equal(JSON.stringify(db.prepare('SELECT * FROM coach_opencode_task_runs').all()),rowsBefore,'progress must not mutate native journal');
 db.pragma('query_only=OFF');
 db.prepare("UPDATE coach_opencode_task_runs SET observed_at='2000-01-01T00:00:00Z' WHERE operation_id='native-three'").run();
  assert.equal(current().state,'UNKNOWN','stale native execution must not remain running forever');
  mode='completed';await until(()=>operations.getOperation('native-three')?.status==='succeeded');
  const thirdPacket=events.getEvidence(ws,'native-three') as any;
  assert.equal(thirdPacket.parentOperationId,'native-two');assert.deepEqual(thirdPacket.delivery,route);
  const reopened=new CoachReviewEventStore(join(root,'events'));
  assert.deepEqual(reopened.getOpenCodeTask(ws,'native-three')!.binding.delivery,route);
  assert.equal((reopened.getEvidence(ws,'native-three') as any).evidenceSha256,thirdPacket.evidenceSha256);reopened.close();
  const sibling=await send('duplicate-native-rework',{parentOperationId:'native-two'});
  assert.equal(sibling.isError,true);assert.match(JSON.stringify(sibling),/PARENT_ALREADY_USED/);assert.equal(posts,3);
  db.prepare("UPDATE coach_opencode_task_runs SET binding_json='{}' WHERE operation_id='native-three'").run();
 assert.throws(()=>events.requirementProgress(ws),/BINDING_CORRUPT/);db.close();
 console.log('OPENCODE_REQUIREMENT_PASS: real in-memory MCP, native API fixtures, frozen task, exact linkage, accepted/running/uncertain/completed, independent test/review/delivery gates, replay and read-only security. NOT real Web GPT E2E.');
}finally{
 ctx.opencodeRecoveryAbort.abort();await until(()=>ctx.opencodeSettlingOperations.size===0);
 OpenCodeSessionAdapter.authorize=originalAuthorize;
 for(const [i,key] of ['DEVSPACE_OPENCODE_TEST_SESSION_ID','DEVSPACE_OPENCODE_TEST_DIRECTORY'].entries()){
  if(saved[i]===undefined)delete process.env[key];else process.env[key]=saved[i];
 }
 await client.close();await server.close();externalDb.close();events.close();operations.close();rmSync(root,{recursive:true,force:true});
}
