/** Requirement metadata is explicit. Notification delivery is never progress. */
import type Database from 'better-sqlite3';
import {createHash} from 'node:crypto';
import * as z from 'zod/v4';
import {taskReferenceSchema,safeTaskId,type TaskReference} from './coach-task-contract.js';
import {readOpenCodeTask} from './opencode-task-progress.js';

const id=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
const text=(max:number)=>z.string().trim().min(1).max(max).refine(s=>!/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(s));
export const requirementSpecSchema=z.object({requirementId:id,title:text(160),description:text(4000),
  projectName:text(160),conversationUrl:z.string().regex(/^https:\/\/chatgpt\.com\/c\/[a-f0-9-]{16,64}$/).optional(),acceptance:z.array(z.object({id,title:text(500)}).strict()).min(1).max(30),
  taskIds:z.array(z.string().regex(safeTaskId)).min(1).max(50),taskNames:z.record(z.string().regex(safeTaskId),text(160))}).strict().refine(s=>new Set(s.taskIds).size===s.taskIds.length&&new Set(s.acceptance.map(a=>a.id)).size===s.acceptance.length&&Object.keys(s.taskNames).length===s.taskIds.length&&s.taskIds.every(t=>Object.hasOwn(s.taskNames,t)));
export type RequirementSpec=z.infer<typeof requirementSpecSchema>;
export const requirementChangeSchema=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('link'),operationId:id,task:taskReferenceSchema,source:z.enum(['codex-cli','codex-app','opencode']).default('codex-cli')}).strict(),
  z.object({kind:z.literal('action'),message:text(1200),reason:text(1200)}).strict(),
  z.object({kind:z.literal('resolve_action'),resolution:text(1200)}).strict(),
  z.object({kind:z.literal('deliver'),summary:text(2000),criteria:z.array(z.object({criterionId:id,operationId:id,evidenceSha256:z.string().regex(/^[a-f0-9]{64}$/),explanation:text(1200)}).strict()).min(1).max(30)}).strict(),
]);
type Change=z.infer<typeof requirementChangeSchema>;
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
export function initializeRequirements(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS coach_requirements(
    workspace_id TEXT NOT NULL, requirement_id TEXT NOT NULL,spec_json TEXT NOT NULL,
    revision INTEGER NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(workspace_id,requirement_id));
    CREATE TABLE IF NOT EXISTS coach_requirement_changes(
    workspace_id TEXT NOT NULL,requirement_id TEXT NOT NULL,operation_id TEXT NOT NULL,
    request_sha TEXT NOT NULL,revision INTEGER NOT NULL,change_json TEXT NOT NULL,created_at TEXT NOT NULL,
    PRIMARY KEY(workspace_id,requirement_id,operation_id));
    CREATE TABLE IF NOT EXISTS coach_requirement_links(
    workspace_id TEXT NOT NULL,requirement_id TEXT NOT NULL,operation_id TEXT NOT NULL,
    task_json TEXT NOT NULL,revision INTEGER NOT NULL,source TEXT NOT NULL,
    PRIMARY KEY(workspace_id,operation_id));
    CREATE INDEX IF NOT EXISTS coach_requirement_change_kind ON coach_requirement_changes(
      workspace_id,requirement_id,json_extract(change_json,'$.kind'),revision DESC);`);
}
function get(db:Database.Database,workspaceId:string,requirementId:string){
  const row=db.prepare('SELECT * FROM coach_requirements WHERE workspace_id=? AND requirement_id=?').get(workspaceId,requirementId) as any;
  if(!row)throw Error('REQUIREMENT_NOT_FOUND');
  return {...row,spec:requirementSpecSchema.parse(JSON.parse(row.spec_json))};
}
function taskStates(db:Database.Database,row:{workspace_id:string;requirement_id:string;spec:RequirementSpec}){
  const links=db.prepare('SELECT * FROM coach_requirement_links WHERE workspace_id=? AND requirement_id=? ORDER BY revision').all(row.workspace_id,row.requirement_id) as any[];
  return row.spec.taskIds.map((taskId:string)=>{
    const attempts=links.filter(l=>JSON.parse(l.task_json).taskId===taskId);
    const latest=attempts.at(-1);
    if(!latest)return {taskId,title:row.spec.taskNames[taskId],state:'NOT_STARTED',attempts:0};
    const ref=taskReferenceSchema.parse(JSON.parse(latest.task_json));
    const native=latest.source==='opencode'?readOpenCodeTask(db,row.workspace_id,latest.operation_id):null;
    const nativeFresh=native&&Number.isFinite(Date.parse(native.observed_at))&&Date.now()-Date.parse(native.observed_at)>=0&&Date.now()-Date.parse(native.observed_at)<=60_000;
    const run=latest.source==='opencode'?(native?{...native,state:native.state==='RUNNING'&&!nativeFresh?'UNCERTAIN':native.state,...db.prepare(`SELECT e.evidence_sha256,p.packet_json,d.decision,d.evidence_sha256 AS review_sha
      FROM coach_review_events e JOIN coach_review_evidence p ON p.event_id=e.event_id LEFT JOIN coach_review_decisions d ON d.event_id=e.event_id
      WHERE e.event_id=? AND e.workspace_id=? AND e.operation_id=?`).get(native.event_id,row.workspace_id,latest.operation_id) as any}:null):
      latest.source==='codex-app'?db.prepare(`SELECT t.*,e.evidence_sha256,e.thread_id AS event_thread,e.turn_id AS event_turn,
      d.decision,d.evidence_sha256 AS review_sha FROM codex_app_turns t
      LEFT JOIN codex_app_review_events e ON e.event_id=t.event_id AND e.workspace_id=t.workspace_id AND e.operation_id=t.operation_id
      LEFT JOIN codex_app_review_decisions d ON d.event_id=e.event_id WHERE t.workspace_id=? AND t.operation_id=?`).get(row.workspace_id,latest.operation_id) as any:
      db.prepare(`SELECT a.state,e.event_id,e.evidence_sha256,p.packet_json,d.decision,d.evidence_sha256 AS review_sha
      FROM coach_agent_runs a LEFT JOIN coach_review_events e ON e.workspace_id=a.workspace_id AND e.operation_id=a.operation_id
      LEFT JOIN coach_review_evidence p ON p.event_id=e.event_id LEFT JOIN coach_review_decisions d ON d.event_id=e.event_id
      WHERE a.workspace_id=? AND a.operation_id=?`).get(row.workspace_id,latest.operation_id) as any;
    let verified=false;
    if(latest.source==='codex-app'&&run){
      verified=run.state==='COMPLETED'&&run.task_id===ref.taskId&&run.task_sha256===ref.sha256&&run.event_thread===run.thread_id&&run.event_turn===run.turn_id&&
        run.evidence_sha256===digest(JSON.stringify({workspaceId:row.workspace_id,operationId:latest.operation_id,threadId:run.thread_id,turnId:run.turn_id,requestSha256:run.request_sha256,taskId:run.task_id,taskSha256:run.task_sha256}));
    }
    if(run?.packet_json){
      const {evidenceSha256,...packet}=JSON.parse(run.packet_json);
      verified=evidenceSha256===run.evidence_sha256&&digest(JSON.stringify(packet))===evidenceSha256&&
        packet.workspaceId===row.workspace_id&&packet.operationId===latest.operation_id&&
        packet.notificationTest?.testOnly!==true&&packet.task?.workspaceId===row.workspace_id&&
        packet.task?.taskId===ref.taskId&&packet.task?.version===ref.version&&packet.task?.sha256===ref.sha256&&packet.task?.taskPath===ref.taskPath;
      if(latest.source==='opencode')verified=verified&&packet.source==='opencode'&&packet.sessionId===native?.binding.sessionId&&
        packet.userMessageId===native?.user_message_id&&packet.requestHash===native?.binding.requestHash&&JSON.stringify(packet.task)===JSON.stringify(native?.binding.task);
    }
    const approved=verified&&run.state==='COMPLETED'&&run.decision==='APPROVED'&&run.review_sha===run.evidence_sha256;
    const previous=attempts.at(-2);
    let reworkStarted=false;
    if(run?.state==='RUNNING'&&previous){
      const eventTable=previous.source==='codex-app'?'codex_app_review_events':'coach_review_events';
      const decisionTable=previous.source==='codex-app'?'codex_app_review_decisions':'coach_review_decisions';
      const prior=db.prepare(`SELECT d.decision FROM ${eventTable} e JOIN ${decisionTable} d ON d.event_id=e.event_id
        AND d.evidence_sha256=e.evidence_sha256 WHERE e.workspace_id=? AND e.operation_id=?`).get(row.workspace_id,previous.operation_id) as any;
      reworkStarted=prior?.decision==='REWORK';
    }
    return {taskId,title:row.spec.taskNames[taskId],source:latest.source,operationId:latest.operation_id,attempts:attempts.length,
      reworkStarted,
      state:approved?'APPROVED':verified&&run.decision==='REWORK'?'REWORK':verified&&run.decision==='BLOCKED'?'BLOCKED':
        run?.state==='RUNNING'?'RUNNING':run?.state==='FAILED'?'FAILED':verified?'AWAITING_REVIEW':run||latest.source==='opencode'?'UNKNOWN':'NOT_STARTED',
      evidenceSha256:verified?run.evidence_sha256:null};
  });
}
export function createRequirement(db:Database.Database,workspaceId:string,spec:RequirementSpec){
  id.parse(workspaceId);spec=requirementSpecSchema.parse(spec);
  return db.transaction(()=>{
    const old=db.prepare('SELECT spec_json FROM coach_requirements WHERE workspace_id=? AND requirement_id=?').get(workspaceId,spec.requirementId) as any;
    const json=JSON.stringify(spec);
    if(old){if(old.spec_json!==json)throw Error('REQUIREMENT_ID_CONFLICT');return {requirementId:spec.requirementId,revision:get(db,workspaceId,spec.requirementId).revision};}
    const specs=db.prepare('SELECT spec_json FROM coach_requirements WHERE workspace_id=?').all(workspaceId) as any[];
    if(specs.some(row=>JSON.parse(row.spec_json).taskIds.some((taskId:string)=>spec.taskIds.includes(taskId))))throw Error('REQUIREMENT_TASK_ALREADY_OWNED');
    if((db.prepare('SELECT count(*) n FROM coach_requirements WHERE workspace_id=?').get(workspaceId) as any).n>=500)throw Error('REQUIREMENT_CAPACITY');
    db.prepare('INSERT INTO coach_requirements VALUES(?,?,?,0,?)').run(workspaceId,spec.requirementId,json,new Date().toISOString());
    return {requirementId:spec.requirementId,revision:0};
  }).immediate();
}
/** Exact registered task ownership applies to initial, continuation and rework
 * launches. No suffix/operation-name heuristics, no retroactive legacy imports. */
export function linkRequirementRun(db:Database.Database,workspaceId:string,operationId:string,task:TaskReference,source:'codex-cli'|'codex-app'|'opencode'='codex-cli'){
  task=taskReferenceSchema.parse(task);
  if(task.workspaceId!==workspaceId)throw Error('REQUIREMENT_TASK_SCOPE_MISMATCH');
  return db.transaction(()=>{
    const rows=db.prepare('SELECT requirement_id,spec_json FROM coach_requirements WHERE workspace_id=?').all(workspaceId) as any[];
    const owners=rows.filter(row=>JSON.parse(row.spec_json).taskIds.includes(task.taskId));
    if(!owners.length)return;
    if(owners.length!==1)throw Error('REQUIREMENT_TASK_ALREADY_OWNED');
    const existing=db.prepare('SELECT requirement_id,task_json,source FROM coach_requirement_links WHERE workspace_id=? AND operation_id=?').get(workspaceId,operationId) as any;
    if(existing){if(existing.requirement_id!==owners[0].requirement_id||existing.task_json!==JSON.stringify(task)||existing.source!==source)throw Error('REQUIREMENT_RUN_BINDING_CONFLICT');return;}
    const row=get(db,workspaceId,owners[0].requirement_id);
    return changeRequirement(db,{workspaceId,requirementId:row.requirement_id,operationId:'launch:'+digest(operationId),expectedRevision:row.revision,change:{kind:'link',operationId,task,source}});
  }).immediate();
}
export function changeRequirement(db:Database.Database,input:{workspaceId:string;requirementId:string;operationId:string;expectedRevision:number;change:Change}){
  id.parse(input.workspaceId);id.parse(input.requirementId);id.parse(input.operationId);z.number().int().nonnegative().parse(input.expectedRevision);
  const change=requirementChangeSchema.parse(input.change),sha=digest(JSON.stringify({workspaceId:input.workspaceId,requirementId:input.requirementId,operationId:input.operationId,expectedRevision:input.expectedRevision,change}));
  return db.transaction(()=>{
    const prior=db.prepare('SELECT request_sha,revision FROM coach_requirement_changes WHERE workspace_id=? AND requirement_id=? AND operation_id=?').get(input.workspaceId,input.requirementId,input.operationId) as any;
    if(prior){if(prior.request_sha!==sha)throw Error('REQUIREMENT_OPERATION_CONFLICT');return {revision:prior.revision};}
    const row=get(db,input.workspaceId,input.requirementId);
    if(row.revision!==input.expectedRevision)throw Error('REQUIREMENT_STALE_REVISION');
    if((db.prepare('SELECT count(*) n FROM coach_requirement_changes WHERE workspace_id=? AND requirement_id=?').get(input.workspaceId,input.requirementId) as any).n>=5000)throw Error('REQUIREMENT_HISTORY_CAPACITY');
    const revision=row.revision+1;
    if(change.kind==='resolve_action'&&!activeAction(db,row))throw Error('REQUIREMENT_NO_PENDING_ACTION');
    if(change.kind==='link'){
      if(change.task.workspaceId!==input.workspaceId||!row.spec.taskIds.includes(change.task.taskId))throw Error('REQUIREMENT_TASK_SCOPE_MISMATCH');
      db.prepare('INSERT INTO coach_requirement_links VALUES(?,?,?,?,?,?)').run(input.workspaceId,input.requirementId,change.operationId,JSON.stringify(change.task),revision,change.source);
    }
    if(change.kind==='deliver'){
      const tasks=taskStates(db,row);
      if(tasks.some((t:any)=>t.state!=='APPROVED'))throw Error('REQUIREMENT_ACCEPTANCE_NOT_READY');
      if(new Set(change.criteria.map(c=>c.criterionId)).size!==row.spec.acceptance.length||change.criteria.length!==row.spec.acceptance.length||change.criteria.some(c=>!row.spec.acceptance.some((a:any)=>a.id===c.criterionId)))throw Error('REQUIREMENT_CRITERIA_MISMATCH');
      if(change.criteria.some(c=>!tasks.some((t:any)=>t.operationId===c.operationId&&t.evidenceSha256===c.evidenceSha256)))throw Error('REQUIREMENT_CRITERION_EVIDENCE_MISMATCH');
      if(activeAction(db,row))throw Error('REQUIREMENT_USER_ACTION_PENDING');
    }
    const now=new Date().toISOString();
    db.prepare('INSERT INTO coach_requirement_changes VALUES(?,?,?,?,?,?,?)').run(input.workspaceId,input.requirementId,input.operationId,sha,revision,JSON.stringify(change),now);
    db.prepare('UPDATE coach_requirements SET revision=?,updated_at=? WHERE workspace_id=? AND requirement_id=?').run(revision,now,input.workspaceId,input.requirementId);
    return {revision};
  }).immediate();
}
function changes(db:Database.Database,row:any){
  const latest=db.prepare("SELECT operation_id,request_sha,revision,change_json,created_at FROM coach_requirement_changes WHERE workspace_id=? AND requirement_id=? AND json_extract(change_json,'$.kind')=? ORDER BY revision DESC LIMIT 1");
  const entries=['action','resolve_action','deliver'].map(kind=>latest.get(row.workspace_id,row.requirement_id,kind) as any).filter(Boolean).sort((a,b)=>b.revision-a.revision);
  for(const entry of entries){
    const change=requirementChangeSchema.parse(JSON.parse(entry.change_json));
    const sha=digest(JSON.stringify({workspaceId:row.workspace_id,requirementId:row.requirement_id,operationId:entry.operation_id,expectedRevision:entry.revision-1,change}));
    if(sha!==entry.request_sha)throw Error('REQUIREMENT_JOURNAL_INTEGRITY_FAILURE');
  }
  return entries;
}
function activeAction(db:Database.Database,row:any,history=changes(db,row)){
  for(const entry of history){const c=JSON.parse(entry.change_json);if(c.kind==='resolve_action')return null;if(c.kind==='action')return {message:c.message,reason:c.reason};}return null;
}
export function requirementProjectNames(db:Database.Database,workspaceIds:string[]){
  const names:Record<string,string>={};
  // Optional labels must never break scope discovery on pre-migration stores.
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='coach_requirements'").get())return names;
  for(const workspaceId of workspaceIds){
    const specs=db.prepare('SELECT spec_json FROM coach_requirements WHERE workspace_id=?').all(workspaceId) as any[];
    const labels=new Set(specs.map(row=>requirementSpecSchema.parse(JSON.parse(row.spec_json)).projectName));
    if(labels.size===1)names[workspaceId]=[...labels][0];
  }
  return names;
}
export function requirementProgress(db:Database.Database,workspaceId:string,limit=50,offset=0){
  id.parse(workspaceId);z.number().int().min(1).max(50).parse(limit);z.number().int().min(0).max(999999).parse(offset);
  return db.transaction(()=>{
    const total=(db.prepare('SELECT count(*) n FROM coach_requirements WHERE workspace_id=?').get(workspaceId) as any).n;
    const projected=(db.prepare('SELECT requirement_id FROM coach_requirements WHERE workspace_id=? ORDER BY requirement_id').all(workspaceId) as any[]).map(({requirement_id})=>{
      const row=get(db,workspaceId,requirement_id),tasks=taskStates(db,row),history=changes(db,row),action=activeAction(db,row,history);
      const delivery=history.find(e=>JSON.parse(e.change_json).kind==='deliver');
      const delivered=delivery?JSON.parse(delivery.change_json):null;
      const proofsMatch=delivered?.criteria?.length===row.spec.acceptance.length&&new Set(delivered.criteria.map((c:any)=>c.criterionId)).size===row.spec.acceptance.length&&delivered.criteria.every((c:any)=>row.spec.acceptance.some((a:any)=>a.id===c.criterionId)&&tasks.some((t:any)=>t.operationId===c.operationId&&t.evidenceSha256===c.evidenceSha256));
      const completed=!!delivery&&delivery.revision===row.revision&&!action&&proofsMatch&&tasks.every((t:any)=>t.state==='APPROVED');
      const states=tasks.map((t:any)=>t.state);
      const state=action?'NEEDS_USER':completed?'COMPLETED':states.includes('RUNNING')?(tasks.some((t:any)=>t.state==='RUNNING'&&t.reworkStarted)?'REWORKING':'RUNNING'):
        states.includes('BLOCKED')||states.includes('FAILED')?'BLOCKED':states.includes('REWORK')?'REWORK_REQUIRED':
        states.every((s:string)=>s==='APPROVED')?'AWAITING_ACCEPTANCE':states.includes('AWAITING_REVIEW')?'AWAITING_REVIEW':
        states.every((s:string)=>s==='APPROVED'||s==='NOT_STARTED')&&states.includes('APPROVED')?'AWAITING_NEXT_TASK':states.every((s:string)=>s==='NOT_STARTED')?'NOT_STARTED':'UNKNOWN';
      return {requirementId:requirement_id,title:row.spec.title,description:row.spec.description,projectName:row.spec.projectName,
        conversationUrl:row.spec.conversationUrl??null,
        acceptance:row.spec.acceptance.map((a:any)=>({...a,verification:completed?delivered.criteria.find((c:any)=>c.criterionId===a.id).explanation:null})),revision:row.revision,updatedAt:row.updated_at,state,tasks,action,
        delivery:completed?delivered.summary:null};
    });
    const priority=(r:any)=>r.state==='NEEDS_USER'?0:r.state==='COMPLETED'?2:1;
    projected.sort((a,b)=>priority(a)-priority(b)||(a.requirementId<b.requirementId?-1:a.requirementId>b.requirementId?1:0));
    const rows=projected.slice(offset,offset+limit);
    return {schema:'DEVSPACE_REQUIREMENT_PROGRESS_V1',readOnly:true,workspaceId,capturedAt:new Date().toISOString(),total,limit,offset,nextOffset:offset+rows.length<total?offset+rows.length:null,rows};
  })();
}
