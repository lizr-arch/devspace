import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:net';
import {createHash} from 'node:crypto';
import {runInNewContext} from 'node:vm';
import Database from 'better-sqlite3';
import {CoachReviewEventStore} from './coach-review-events.js';
import {ManagedCoachSidecar} from './managed-coach-sidecar.js';
import {JobResourceLocks} from './job-resource-locks.js';
import {requirementProgress} from './coach-requirements.js';
import {fixtureTask} from './coach-contract-fixture.js';
import {NativeCodexAgentRunner} from './codex-agent-runner.js';
import {requiredCapabilityForTool} from './server/server-helpers.js';

const root=mkdtempSync(join(tmpdir(),'requirement-progress-'));
const store=new CoachReviewEventStore(join(root,'state'));
const db=new Database(store.path),ws='ws_req';
const manager=new ManagedCoachSidecar(new JobResourceLocks(),store.path);
const task={workspaceId:ws,taskId:'task-a',taskPath:'.devspace/coach/tasks/task-a/TASK.md',version:1,sha256:'a'.repeat(64)};
const spec={requirementId:'req-a',title:'让用户看懂完成进度',description:'按需求汇总多次执行与审核，不展示虚假完成率。',projectName:'DevSpace',acceptance:[{id:'a1',title:'用户能看懂当前进展和下一步'}],taskIds:['task-a'],taskNames:{'task-a':'实现并验证需求进度页'}};
let seq=0;
const current=()=>[...store.requirementProgress(ws).rows,...store.requirementProgress(ws,50,50).rows].find(r=>r.requirementId==='req-a')!;
function change(change:any,revision=current().revision,operationId='change-'+(++seq)){
 return store.changeRequirement({workspaceId:ws,requirementId:spec.requirementId,operationId,expectedRevision:revision,change});
}
function start(operationId:string,ref=task){store.claimAgentRun({workspaceId:ws,operationId,requestSha256:'b'.repeat(64)});store.linkRequirementRun(ws,operationId,ref);}
function complete(operationId:string,decision:'APPROVED'|'REWORK'|'BLOCKED',ref=task,extra={}){
 const base={workspaceId:ws,operationId,task:ref,...extra};
 const sha=createHash('sha256').update(JSON.stringify(base)).digest('hex');
 const e=store.recordCompletedWithEvidence({workspaceId:ws,operationId,evidenceSha256:sha,packetJson:JSON.stringify({...base,evidenceSha256:sha})});
 store.finishAgentRun({workspaceId:ws,operationId,state:'COMPLETED',eventId:e.event_id});
 store.submitReview({workspaceId:ws,eventId:e.event_id,decision,evidenceSha256:sha});
 return e;
}
try{
 assert.equal(requiredCapabilityForTool('coach_requirement_register'),'workspace.write');
 assert.equal(requiredCapabilityForTool('coach_requirement_update'),'workspace.write');
 assert.equal(requiredCapabilityForTool('coach_requirement_progress'),'workspace.read');
 assert.deepEqual(store.createRequirement(ws,spec),{requirementId:'req-a',revision:0});
 assert.equal(store.createRequirement(ws,spec).revision,0);
 assert.throws(()=>store.createRequirement(ws,{...spec,title:'different'}),/CONFLICT/);
 assert.throws(()=>store.createRequirement(ws,{...spec,requirementId:'duplicate-owner'}),/ALREADY_OWNED/);
 assert.equal(current().state,'NOT_STARTED');
 const action={kind:'action',message:'请在 Chrome 中重新加载扩展',reason:'浏览器必须由你确认加载新版本'};
 const revision=current().revision,op='idempotent-action';
 change(action,revision,op);assert.equal(current().state,'NEEDS_USER');
 assert.equal(change(action,revision,op).revision,revision+1);
 assert.throws(()=>change({...action,message:'other'},revision,op),/OPERATION_CONFLICT/);
 assert.throws(()=>change(action,revision),/STALE_REVISION/);
 change({kind:'resolve_action',resolution:'用户报告已加载'});
 assert.equal(current().action,null);
 assert.throws(()=>change({kind:'resolve_action',resolution:'again'}),/NO_PENDING/);
 const deliver={kind:'deliver',summary:'已完成需求进度页，验收条件逐项验证通过；请在原对话查看交付说明。',criteria:[{criterionId:'a1',operationId:'fix',evidenceSha256:'a'.repeat(64),explanation:'该任务的审核和测试验证了进度展示与下一步说明'}]};
 assert.throws(()=>change(deliver),/NOT_READY/);
 start('first');assert.equal(current().state,'RUNNING');
 store.linkRequirementRun(ws,'first',task);assert.equal(current().tasks[0].attempts,1);
 complete('first','REWORK');assert.equal(current().state,'REWORK_REQUIRED');
 start('fix');assert.equal(current().state,'REWORKING');
 complete('fix','APPROVED');assert.equal(current().state,'AWAITING_ACCEPTANCE');
 deliver.criteria[0].evidenceSha256=current().tasks[0].evidenceSha256!;
 assert.equal(current().tasks[0].attempts,2);
 assert.throws(()=>change({...deliver,criteria:[{...deliver.criteria[0],criterionId:'wrong'}]}),/CRITERIA_MISMATCH/);
 assert.throws(()=>change({...deliver,criteria:[{...deliver.criteria[0],evidenceSha256:'f'.repeat(64)}]}),/EVIDENCE_MISMATCH/);
 change(deliver);assert.equal(current().state,'COMPLETED');assert.equal(current().delivery,deliver.summary);
 // A new launch invalidates delivery, even with an old passing review present.
 start('later');assert.equal(current().state,'RUNNING');assert.equal(current().delivery,null);
 complete('later','APPROVED',task,{notificationTest:{testOnly:true}});
 assert.equal(current().state,'UNKNOWN');assert.throws(()=>change(deliver),/NOT_READY/);
 start('bad-ref');complete('bad-ref','APPROVED',{...task,sha256:'c'.repeat(64)});
 assert.equal(current().state,'UNKNOWN');
 start('final');const final=complete('final','APPROVED');
 deliver.criteria[0].operationId='final';deliver.criteria[0].evidenceSha256=current().tasks[0].evidenceSha256!;
 change(action);assert.throws(()=>change(deliver),/USER_ACTION_PENDING/);
 change({kind:'resolve_action',resolution:'已确认'});change(deliver);
 assert.equal(current().state,'COMPLETED');
 // Explicit ownership, not event time or operation-name similarity.
 start('req-a-suffix-unrelated',{...task,taskId:'other'});
 assert.equal(current().state,'COMPLETED');
 store.createRequirement('ws_other',spec);assert.equal(store.requirementProgress('ws_other').rows[0].state,'NOT_STARTED');
 assert.throws(()=>store.linkRequirementRun('ws_other','cross',task),/SCOPE/);
 // Two required tasks, including an App-native attempt. Queue acceptance is
 // unknown, not execution; a completion event alone is not approval.
 const appSpec={...spec,requirementId:'mixed',taskIds:['cli-task','app-task'],taskNames:{'cli-task':'后端实现','app-task':'界面验证'}};
 const mixedWs='ws_mixed';store.createRequirement(mixedWs,appSpec);
 const appTask={...task,workspaceId:mixedWs,taskId:'app-task',taskPath:'.devspace/coach/tasks/app-task/TASK.md'};
 store.registerAppTurn({workspaceId:mixedWs,operationId:'app-attempt',workspaceRoot:root,threadId:'fixture-thread',requestSha256:'d'.repeat(64),taskId:appTask.taskId,taskSha256:appTask.sha256});
 store.linkRequirementRun(mixedWs,'app-attempt',appTask,'codex-app');
 const mixed=()=>store.requirementProgress(mixedWs).rows[0];
 assert.equal(mixed().state,'UNKNOWN');
 const appTurn=store.updateAppTurn({workspaceId:mixedWs,operationId:'app-attempt',state:'COMPLETED',turnId:'fixture-turn'});
 assert.equal(mixed().state,'AWAITING_REVIEW');
 const appEvidence=(db.prepare('SELECT evidence_sha256 FROM codex_app_review_events WHERE event_id=?').get(appTurn.event_id) as any).evidence_sha256;
 store.submitAppReview({workspaceId:mixedWs,eventId:appTurn.event_id!,decision:'APPROVED',evidenceSha256:appEvidence,reason:'Isolated fixture independent review'});
 assert.notEqual(mixed().state,'COMPLETED');
 assert.equal(mixed().state,'AWAITING_NEXT_TASK');
 assert.equal(mixed().tasks.find(t=>t.taskId==='app-task')!.state,'APPROVED');
 assert.throws(()=>store.linkRequirementRun(mixedWs,'app-attempt',appTask,'codex-cli'),/BINDING_CONFLICT/);
 // A later attempt owns the slot even when an older event arrives afterward.
 const cliTask={...task,workspaceId:mixedWs,taskId:'cli-task',taskPath:'.devspace/coach/tasks/cli-task/TASK.md'};
 for(const operationId of ['older','newer']){store.claimAgentRun({workspaceId:mixedWs,operationId,requestSha256:'e'.repeat(64)});store.linkRequirementRun(mixedWs,operationId,cliTask);}
 const base={workspaceId:mixedWs,operationId:'older',task:cliTask};const oldSha=createHash('sha256').update(JSON.stringify(base)).digest('hex');
 const old=store.recordCompletedWithEvidence({workspaceId:mixedWs,operationId:'older',evidenceSha256:oldSha,packetJson:JSON.stringify({...base,evidenceSha256:oldSha})});
 store.finishAgentRun({workspaceId:mixedWs,operationId:'older',state:'COMPLETED',eventId:old.event_id});store.submitReview({workspaceId:mixedWs,eventId:old.event_id,decision:'APPROVED',evidenceSha256:oldSha});
 assert.equal(mixed().state,'RUNNING');assert.equal(mixed().tasks.find(t=>t.taskId==='cli-task')!.operationId,'newer');
 // App metadata/evidence disagreement must remove its passing status.
 db.prepare('UPDATE codex_app_turns SET task_sha256=? WHERE workspace_id=?').run('f'.repeat(64),mixedWs);
 assert.equal(mixed().tasks.find(t=>t.taskId==='app-task')!.state,'UNKNOWN');
 // Real runner hook, confined fixture task, no model/network/child execution.
 const runnerRoot=join(root,'runner');mkdirSync(runnerRoot);
 const runnerTask=fixtureTask(runnerRoot,'ws_runner');
 store.createRequirement('ws_runner',{...spec,requirementId:'runner-req',taskIds:[runnerTask.taskId],taskNames:{[runnerTask.taskId]:'运行器接入验证'}});
 const runner=new NativeCodexAgentRunner({events:store,nodePath:process.execPath,codexPath:process.execPath,
  fingerprint:async()=>({sha:'a'.repeat(64),gitSummary:null}),spawn:()=>{throw Error('ISOLATED_NO_PROCESS');}});
 try{
  await runner.run({workspaceId:'ws_runner',workspaceRoot:runnerRoot,operationId:'runner-attempt',prompt:'',task:runnerTask,model:'gpt-6-luna',reasoningEffort:'none',sandbox:'workspace-write'});
  const r=store.requirementProgress('ws_runner').rows[0];assert.equal(r.tasks[0].attempts,1);assert.equal(r.tasks[0].operationId,'runner-attempt');assert.equal(r.state,'BLOCKED');
 }finally{await runner.close();}
 for(let i=0;i<52;i++)store.createRequirement(ws,{...spec,requirementId:'page-'+i,taskIds:['page-task-'+i],taskNames:{['page-task-'+i]:'分页任务'}});
 const first=store.requirementProgress(ws),second=store.requirementProgress(ws,50,50);
 assert.equal(first.total,53);assert.equal(first.nextOffset,50);assert.equal(second.rows.length,3);
 assert.equal(new Set([...first.rows,...second.rows].map(r=>r.requirementId)).size,53);
 change(action);assert.equal(store.requirementProgress(ws).rows[0].requirementId,'req-a','user action priority applies before pagination');
 change({kind:'resolve_action',resolution:'用户步骤已完成'});change(deliver);
 const snapshot=()=>db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map((r:any)=>[r.name,db.prepare('SELECT * FROM "'+r.name+'"').all()]);
 const workspaceRoot=join(root,'workspace');mkdirSync(join(workspaceRoot,'.devspace'),{recursive:true});
 const socket=createServer();await new Promise<void>(r=>socket.listen(0,'127.0.0.1',r));const address=socket.address();assert(address&&typeof address==='object');const port=address.port;await new Promise<void>(r=>socket.close(()=>r()));
 const service=await manager.start({workspaceId:ws,workspaceRoot,port,pairedExtensionId:'bapcebjlgncogfpgbhllioaichcldkbl'});
 const headers={Authorization:'Bearer '+service.token};const url='http://127.0.0.1:'+port+'/requirement-progress';
 const before=snapshot();
 const scopes=await fetch('http://127.0.0.1:'+port+'/browser-notification/workspaces',{headers});const scopeBody=await scopes.json() as any;
 assert.deepEqual(scopeBody.projectNames,{[ws]:'DevSpace'});assert(!Object.hasOwn(scopeBody.projectNames,'ws_other'));
 assert.equal((await fetch(url+'?workspaceId='+ws)).status,401);
 assert.equal((await fetch(url+'?workspaceId='+ws,{headers:{...headers,Origin:'https://evil.invalid'}})).status,403);
 assert.equal((await fetch(url+'?workspaceId=ws_other',{headers})).status,403);
 for(const suffix of ['', '?workspaceId='+ws+'&limit=51','?workspaceId='+ws+'&offset=-1','?workspaceId='+ws+'&archive=true','?workspaceId='+ws+'&workspaceId='+ws])assert.equal((await fetch(url+suffix,{headers})).status,400);
 assert.equal((await fetch(url+'?workspaceId='+ws,{method:'POST',headers})).status,405);
 const response=await fetch(url+'?workspaceId='+ws,{headers});assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
 const page=await response.json() as any;assert.equal(page.total,53);assert.equal(page.schema,'DEVSPACE_REQUIREMENT_PROGRESS_V1');
 assert(!JSON.stringify(page).includes('packet_json'));assert(!JSON.stringify(page).includes('request_sha'));
 let listener:Function|undefined;
 const storage={get:async(k:string)=>({[k]:k==='coachPairing'?{port,token:service.token}:undefined}),set(){throw Error('WRITE');}};
 runInNewContext(readFileSync(new URL('../coach-browser-extension/worker.js',import.meta.url),'utf8'),{
  chrome:{storage:{session:storage,local:storage},runtime:{onMessage:{addListener(f:Function){listener=f;}},onInstalled:{addListener(){}},onStartup:{addListener(){}}},alarms:{onAlarm:{addListener(){}}}},
  fetch,AbortSignal,URL,Date,setTimeout,clearTimeout,importScripts(){},
 });
 const reply=await new Promise<any>(r=>listener?.({type:'COACH_REQUIREMENT_PAGE',workspaceId:ws,offset:50},{},r));
 assert.equal(reply.ok,true);assert.equal(reply.page.rows.length,3);
 assert.deepEqual(snapshot(),before,'GET and worker reads must not write any table');
 // Evidence corruption removes the accepted state, never returns false done.
 db.prepare("UPDATE coach_review_evidence SET packet_json=replace(packet_json,'task-a','task-x') WHERE event_id=?").run(final.event_id);
 assert.equal(current().state,'UNKNOWN');assert.equal(current().delivery,null);
 const journal=db.prepare("SELECT operation_id,change_json FROM coach_requirement_changes WHERE workspace_id=? AND requirement_id=? AND json_extract(change_json,'$.kind')='action' ORDER BY revision DESC LIMIT 1").get(ws,'req-a') as any;
 db.prepare('UPDATE coach_requirement_changes SET change_json=? WHERE workspace_id=? AND operation_id=?').run(JSON.stringify({...JSON.parse(journal.change_json),message:'tampered message'}),ws,journal.operation_id);
 assert.throws(()=>store.requirementProgress(ws),/JOURNAL_INTEGRITY/);
 db.prepare('UPDATE coach_requirement_changes SET change_json=? WHERE workspace_id=? AND operation_id=?').run(journal.change_json,ws,journal.operation_id);
 db.pragma('query_only=ON');assert.equal(requirementProgress(db,ws).total,53);
 console.log('REQUIREMENTS_PASS: lifecycle, retries, latest attempt, task ownership, evidence integrity, user actions, delivery gates, pagination, HTTP/worker and zero-write reads');
}finally{db.close();await manager.close();store.close();rmSync(root,{recursive:true,force:true});}
