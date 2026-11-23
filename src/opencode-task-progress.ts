/** Native OpenCode task journal. Acceptance is not execution or approval. */
import type Database from 'better-sqlite3';
import {createHash} from 'node:crypto';
import {taskReferenceSchema,type TaskReference} from './coach-task-contract.js';
import type {CoachDelivery} from './coach-delivery-route.js';

export interface OpenCodeTaskBinding {
  workspaceId:string;operationId:string;sessionId:string;directory:string;
  task:TaskReference;stageId:string;requestHash:string;
  delivery?:CoachDelivery;
  parentOperationId?:string;
  model?:{providerID:string;id:string;variant?:string};
  agent?:string;
  sendTool?:"opencode_task_send";
}
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
export function initializeOpenCodeTasks(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS coach_opencode_task_runs(
    workspace_id TEXT NOT NULL,operation_id TEXT NOT NULL,binding_json TEXT NOT NULL,
    binding_sha256 TEXT NOT NULL,state TEXT NOT NULL,user_message_id TEXT,event_id INTEGER,observed_at TEXT NOT NULL,
    PRIMARY KEY(workspace_id,operation_id));
    CREATE TABLE IF NOT EXISTS coach_opencode_settlement_diagnostics(
      workspace_id TEXT NOT NULL,operation_id TEXT NOT NULL,
      first_code TEXT NOT NULL,first_observed_at TEXT NOT NULL,
      last_code TEXT NOT NULL,last_observed_at TEXT NOT NULL,
      PRIMARY KEY(workspace_id,operation_id));`);
}
export function readOpenCodeTask(db:Database.Database,workspaceId:string,operationId:string){
  const row=db.prepare('SELECT * FROM coach_opencode_task_runs WHERE workspace_id=? AND operation_id=?').get(workspaceId,operationId) as any;
  if(!row)return;
  if(digest(row.binding_json)!==row.binding_sha256)throw Error('OPENCODE_TASK_BINDING_CORRUPT');
  const binding=JSON.parse(row.binding_json) as OpenCodeTaskBinding;
  taskReferenceSchema.parse(binding.task);
  if(binding.workspaceId!==workspaceId||binding.operationId!==operationId||binding.task.workspaceId!==workspaceId)throw Error('OPENCODE_TASK_BINDING_SCOPE');
  const diagnostic=db.prepare('SELECT first_code,first_observed_at,last_code,last_observed_at FROM coach_opencode_settlement_diagnostics WHERE workspace_id=? AND operation_id=?')
    .get(workspaceId,operationId) as {first_code:string;first_observed_at:string;last_code:string;last_observed_at:string}|undefined;
  return {...row,binding,settlementDiagnostic:diagnostic?{
    firstCode:diagnostic.first_code,firstObservedAt:diagnostic.first_observed_at,
    lastCode:diagnostic.last_code,lastObservedAt:diagnostic.last_observed_at,
  }:undefined};
}
export function beginOpenCodeTask(db:Database.Database,binding:OpenCodeTaskBinding){
  taskReferenceSchema.parse(binding.task);
  if(binding.task.workspaceId!==binding.workspaceId)throw Error('OPENCODE_TASK_BINDING_SCOPE');
  const json=JSON.stringify(binding),old=readOpenCodeTask(db,binding.workspaceId,binding.operationId);
  if(old){if(old.binding_json!==json)throw Error('OPENCODE_TASK_BINDING_CONFLICT');return;}
  if(binding.parentOperationId&&db.prepare("SELECT 1 FROM coach_opencode_task_runs WHERE workspace_id=? AND json_extract(binding_json,'$.parentOperationId')=?").get(binding.workspaceId,binding.parentOperationId))
    throw Error('OPENCODE_REWORK_PARENT_ALREADY_USED');
  db.prepare('INSERT INTO coach_opencode_task_runs VALUES(?,?,?,?,\'UNCERTAIN\',NULL,NULL,?)').run(binding.workspaceId,binding.operationId,json,digest(json),new Date().toISOString());
}
export function acceptOpenCodeTask(db:Database.Database,workspaceId:string,operationId:string,userMessageId:string){
  const row=readOpenCodeTask(db,workspaceId,operationId);
  if(!row)return;
  if(row.user_message_id&&row.user_message_id!==userMessageId)throw Error('OPENCODE_TASK_ACCEPTANCE_CONFLICT');
  db.prepare("UPDATE coach_opencode_task_runs SET user_message_id=?,state=CASE WHEN state='UNCERTAIN' THEN 'ACCEPTED' ELSE state END,observed_at=? WHERE workspace_id=? AND operation_id=?")
    .run(userMessageId,new Date().toISOString(),workspaceId,operationId);
}
export function finishOpenCodeTask(db:Database.Database,workspaceId:string,operationId:string,userMessageId:string,state:'COMPLETED'|'FAILED',eventId?:number){
  const row=readOpenCodeTask(db,workspaceId,operationId);
  if(!row||row.user_message_id!==userMessageId)throw Error('OPENCODE_TASK_ACCEPTANCE_REQUIRED');
  if(['COMPLETED','FAILED'].includes(row.state)){
    if(row.state!==state||row.event_id!==(eventId??null))throw Error('OPENCODE_TASK_TERMINAL_CONFLICT');return;
  }
  db.prepare('UPDATE coach_opencode_task_runs SET state=?,event_id=?,observed_at=? WHERE workspace_id=? AND operation_id=?').run(state,eventId??null,new Date().toISOString(),workspaceId,operationId);
}
export function markOpenCodeTaskRunning(db:Database.Database,workspaceId:string,operationId:string,userMessageId:string){
  const row=readOpenCodeTask(db,workspaceId,operationId);
  if(!row||row.user_message_id!==userMessageId)throw Error('OPENCODE_TASK_ACCEPTANCE_REQUIRED');
  db.prepare("UPDATE coach_opencode_task_runs SET state='RUNNING',observed_at=? WHERE workspace_id=? AND operation_id=? AND state IN ('ACCEPTED','UNCERTAIN','RUNNING')").run(new Date().toISOString(),workspaceId,operationId);
}
export function markOpenCodeTaskUncertain(db:Database.Database,workspaceId:string,operationId:string,code?:string){
  if(code!==undefined&&!/^OPENCODE_[A-Z0-9_]{1,120}$/.test(code))throw Error('OPENCODE_SETTLEMENT_DIAGNOSTIC_INVALID');
  db.transaction(()=>{
    const row=readOpenCodeTask(db,workspaceId,operationId);
    if(!row||['COMPLETED','FAILED'].includes(row.state))return;
    const now=new Date().toISOString();
    db.prepare("UPDATE coach_opencode_task_runs SET state='UNCERTAIN',observed_at=? WHERE workspace_id=? AND operation_id=?").run(now,workspaceId,operationId);
    if(code)db.prepare(`INSERT INTO coach_opencode_settlement_diagnostics VALUES(?,?,?,?,?,?)
      ON CONFLICT(workspace_id,operation_id) DO UPDATE SET last_code=excluded.last_code,last_observed_at=excluded.last_observed_at`)
      .run(workspaceId,operationId,code,now,code,now);
  })();
}
