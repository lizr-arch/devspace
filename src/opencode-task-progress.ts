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
    PRIMARY KEY(workspace_id,operation_id));`);
}
export function readOpenCodeTask(db:Database.Database,workspaceId:string,operationId:string){
  const row=db.prepare('SELECT * FROM coach_opencode_task_runs WHERE workspace_id=? AND operation_id=?').get(workspaceId,operationId) as any;
  if(!row)return;
  if(digest(row.binding_json)!==row.binding_sha256)throw Error('OPENCODE_TASK_BINDING_CORRUPT');
  const binding=JSON.parse(row.binding_json) as OpenCodeTaskBinding;
  taskReferenceSchema.parse(binding.task);
  if(binding.workspaceId!==workspaceId||binding.operationId!==operationId||binding.task.workspaceId!==workspaceId)throw Error('OPENCODE_TASK_BINDING_SCOPE');
  return {...row,binding};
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
export function markOpenCodeTaskUncertain(db:Database.Database,workspaceId:string,operationId:string){
  readOpenCodeTask(db,workspaceId,operationId);
  db.prepare("UPDATE coach_opencode_task_runs SET state='UNCERTAIN',observed_at=? WHERE workspace_id=? AND operation_id=? AND state NOT IN ('COMPLETED','FAILED')").run(new Date().toISOString(),workspaceId,operationId);
}
