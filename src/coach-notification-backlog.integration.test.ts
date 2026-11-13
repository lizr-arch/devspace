/** Isolated fixtures only; no production stores or real browser messages. */
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createServer} from 'node:net';
import Database from 'better-sqlite3';
import {CoachReviewEventStore} from './coach-review-events.js';
import {ManagedCoachSidecar} from './managed-coach-sidecar.js';
import {JobResourceLocks} from './job-resource-locks.js';

const root=mkdtempSync(join(tmpdir(),'coach-backlog-test-'));
const workspaceRoot=join(root,'workspace');mkdirSync(join(workspaceRoot,'.devspace'),{recursive:true});
const store=new CoachReviewEventStore(join(root,'state'));
const manager=new ManagedCoachSidecar(new JobResourceLocks(),store.path);
const db=new Database(store.path),wid='ws_backlog',ext='bapcebjlgncogfpgbhllioaichcldkbl';
const hash=(base:unknown)=>createHash('sha256').update(JSON.stringify(base)).digest('hex');
function event(workspaceId:string,operationId:string,extra={}) {
  const base={workspaceId,operationId,...extra},evidenceSha256=hash(base);
  return store.recordCompletedWithEvidence({workspaceId,operationId,evidenceSha256,packetJson:JSON.stringify({...base,evidenceSha256})});
}
let receipts:Database.Database|undefined;
try {
  const first=event(wid,'one');
  for(const [operationId,decision] of [['approved','APPROVED'],['rework','REWORK'],['blocked','BLOCKED']] as const){
    const e=event(wid,operationId);store.submitReview({workspaceId:wid,eventId:e.event_id,evidenceSha256:(db.prepare('SELECT evidence_sha256 FROM coach_review_events WHERE event_id=?').get(e.event_id) as any).evidence_sha256,decision});
  }
  for(let i=0;i<52;i++)event(wid,'page-'+i);
  const smoke=event(wid,'NOTIFICATION_SMOKE_TEST_unit',{notificationTest:{schema:'DEVSPACE_NOTIFICATION_SMOKE_V1',testOnly:true,agentExecuted:false},secretBody:'NOT_EXPORTED'});
  event(wid,'plan-conflict',{report:{schema:'DEVSPACE_CODEX_REPORT_CHECK_V1',valid:true,status:'PLAN_CONFLICT',code:'REPORT_VALID_UNVERIFIED_CLAIMS',reportSha256:'a'.repeat(64),testsIndependentlyVerified:false}});
  event('ws_outside','not-visible');
  event('ws_outside','routed-in',{delivery:{workspaceId:wid,nonce:'1'.repeat(32)}});
  event('ws_outside','stale-route',{delivery:{workspaceId:wid,nonce:'2'.repeat(32)}});
  db.prepare('INSERT INTO coach_browser_route_claims(workspace_id,nonce,url,claimed_at) VALUES(?,?,?,?)').run(wid,'1'.repeat(32),'https://chatgpt.com/c/123456789','fixture');
  db.prepare('INSERT INTO coach_agent_runs(workspace_id,operation_id,request_sha256,state,started_at) VALUES(?,?,?,?,?)').run(wid,'one','a'.repeat(64),'COMPLETED','fixture');
  const appId='app:'+'a'.repeat(64);
  db.prepare('INSERT INTO codex_app_review_events(event_id,workspace_id,operation_id,thread_id,turn_id,evidence_sha256,created_at) VALUES(?,?,?,?,?,?,?)')
    .run(appId,wid,'app-one','fixture-thread','fixture-turn','b'.repeat(64),'2099-01-01');
  const server=createServer();await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  const address=server.address();assert(address&&typeof address==='object');const port=address.port;
  await new Promise<void>(r=>server.close(()=>r()));
  const started=await manager.start({workspaceId:wid,workspaceRoot,port,pairedExtensionId:ext});
  receipts=new Database(join(root,'state','coach-delivery-receipts.sqlite'));
  receipts.prepare("INSERT INTO delivery_receipts VALUES(?,?,?,'dom_submitted',?)").run(first.event_id,wid,'one','fixture-receipt');
  const headers={Authorization:'Bearer '+started.token};
  const base='http://127.0.0.1:'+port+'/notification-backlog';
  const get=(suffix='',h:Record<string,string>=headers)=>fetch(base+suffix,{headers:h});
  const snapshot=(d:Database.Database)=>Object.fromEntries((d.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as {name:string}[])
    .map(({name})=>[name,d.prepare('SELECT * FROM "'+name+'"').all()]));
  const before=snapshot(db),receiptBefore=snapshot(receipts);
  assert.equal((await get('?workspaceId='+wid,{})).status,401);
  assert.equal((await get('?workspaceId='+wid,{...headers,Origin:'https://attacker.invalid'})).status,403);
  assert.equal((await get('?workspaceId=ws_outside')).status,403);
  for(const query of ['', '?workspaceId='+wid+'&limit=51','?workspaceId='+wid+'&offset=-1',
    '?workspaceId='+wid+'&offset=1.5','?workspaceId='+wid+'&workspaceId='+wid,'?workspaceId='+wid+'&archive=true'])
    assert.equal((await get(query)).status,400,query);
  assert.equal((await fetch(base+'?workspaceId='+wid,{method:'POST',headers})).status,405);
  const all:any[]=[];let offset=0,total=0;
  do {
    const response=await get('?workspaceId='+wid+'&offset='+offset);assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'no-store');const page=await response.json() as any;
    assert.equal(page.readOnly,true);assert.equal(page.workspaceId,wid);total=page.total;
    all.push(...page.rows);offset=page.nextOffset;
  }while(offset!==null);
  assert.equal(all.length,total);assert.equal(new Set(all.map(r=>r.eventId)).size,total);
  assert.equal(all.find(r=>r.operationId==='one').executionState,'COMPLETED');
  assert.equal(all.find(r=>r.operationId==='one').domReceiptAt,'fixture-receipt');
  for(const decision of ['APPROVED','REWORK','BLOCKED'])assert.equal(all.find(r=>r.reviewDecision===decision).inNotificationQueue,false);
  assert.equal(all.find(r=>r.operationId==='plan-conflict').notificationType,'PLAN_CONFLICT');
  assert.equal(all.find(r=>r.eventId===String(smoke.event_id)).testOnly,true);
  assert.equal(all.find(r=>r.eventId===String(smoke.event_id)).executionState,'NOT_EXECUTED');
  assert.equal(all.find(r=>r.operationId==='page-1').executionState,'UNKNOWN');
  assert.equal(all.find(r=>r.eventId===appId).source,'codex-app');
  assert.equal(all.find(r=>r.operationId==='routed-in').workspaceId,'ws_outside');
  assert.equal(all.find(r=>r.operationId==='routed-in').deliveryWorkspaceId,wid);
  assert(!all.some(r=>['not-visible','stale-route'].includes(r.operationId)));
  assert(!JSON.stringify(all).includes('NOT_EXPORTED'));assert(!JSON.stringify(all).includes('packetJson'));
  // Exercise the real new worker handler against this real HTTP server, not
  // just independent mocks that could accidentally disagree on the contract.
  let listener:Function|undefined;const network:string[]=[];
  const storage={get:async(key:string)=>({[key]:key==='coachPairing'?{port,token:started.token}:key==='coachAutoLedger'?{'ws_old:old:1':{state:'pending'}}:undefined}),
    set:async()=>{throw Error('unexpected storage write');},remove:async()=>{throw Error('unexpected storage removal');}};
  runInNewContext(readFileSync(new URL('../coach-browser-extension/worker.js',import.meta.url),'utf8'),{
    chrome:{runtime:{onMessage:{addListener:(f:Function)=>{listener=f;}},onInstalled:{addListener(){}},onStartup:{addListener(){}}},
      storage:{local:storage,session:storage},alarms:{onAlarm:{addListener(){}}}},
    AbortSignal,URL,Date,setTimeout,clearTimeout,importScripts(){},
    fetch:async(input:string,init:any)=>{assert.equal(init.method,'GET');network.push(input);return fetch(input,init);}
  });
  const workerSend=(message:unknown)=>new Promise<any>(resolve=>{assert.equal(listener?.(message,{},resolve),true);});
  const scopeReply=await workerSend({type:'COACH_BACKLOG_SCOPE'});assert.equal(scopeReply.ok,true);
  assert.equal(scopeReply.workspaceIds[0],wid);assert.equal(scopeReply.grants,undefined);
  const workerPage=await workerSend({type:'COACH_BACKLOG_PAGE',workspaceId:wid,offset:0});
  assert.equal(workerPage.ok,true);assert.equal(workerPage.page.rows.length,50);assert.equal(workerPage.page.total,total);
  assert.equal((await workerSend({type:'COACH_BACKLOG_PAGE',workspaceId:'ws_outside',offset:0})).ok,false);
  assert.equal((await workerSend({type:'COACH_BACKLOG_LOCAL'})).records[0].state,'pending');
  assert.equal(network.length,3);
  assert.deepEqual(snapshot(db),before,'GETs must not mutate any event/run/review/evidence table');
  assert.deepEqual(snapshot(receipts),receiptBefore,'GETs must not create receipts/grants');
  // Corrupt an isolated fixture, never accept its test label or partially return it.
  db.prepare("UPDATE coach_review_evidence SET packet_json=replace(packet_json,'NOTIFICATION_SMOKE_TEST_unit','NOTIFICATION_SMOKE_TEST_tampered') WHERE event_id=?").run(smoke.event_id);
  const tamperOffset=all.findIndex(r=>r.eventId===String(smoke.event_id));
  assert.equal((await get('?workspaceId='+wid+'&offset='+tamperOffset)).status,503);
  console.log('NOTIFICATION_BACKLOG_PASS: scope/auth/pagination/CLI/App/test identity/receipt separation, route validity, integrity and zero mutations');
} finally {
  receipts?.close();db.close();await manager.close();store.close();rmSync(root,{recursive:true,force:true});
}
