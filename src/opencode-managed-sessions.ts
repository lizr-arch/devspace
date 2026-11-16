/** Durable, create-once task/native-session ownership. No selection by recency. */
import type Database from "better-sqlite3";
import {createHash} from "node:crypto";
import type {TaskReference} from "./coach-task-contract.js";
import type {CoachDelivery} from "./coach-delivery-route.js";
import {canonicalizeJson} from "./operation-registry.js";
export interface ManagedOpenCodeBinding {
  workspaceId:string;operationId:string;directory:string;baseUrl:string;requestHash:string;
  task:TaskReference;delivery:CoachDelivery;agent:string;
  model:{providerID:string;id:string;variant?:string};
}
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
export function initializeManagedOpenCodeSessions(db:Database.Database){
  db.exec("CREATE TABLE IF NOT EXISTS coach_opencode_sessions("+
    "workspace_id TEXT NOT NULL,operation_id TEXT NOT NULL,binding_json TEXT NOT NULL,binding_sha256 TEXT NOT NULL,"+
    "session_id TEXT UNIQUE,state TEXT NOT NULL,PRIMARY KEY(workspace_id,operation_id))");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS coach_opencode_one_session_per_task ON coach_opencode_sessions("+
    "workspace_id,json_extract(binding_json,'$.task.taskId'),json_extract(binding_json,'$.task.sha256'))");
}
export function readManagedOpenCodeSession(db:Database.Database,workspaceId:string,operationId:string){
  const row=db.prepare("SELECT * FROM coach_opencode_sessions WHERE workspace_id=? AND operation_id=?").get(workspaceId,operationId) as
    {workspace_id:string;operation_id:string;binding_json:string;binding_sha256:string;session_id:string|null;state:string}|undefined;
  if(!row)return;
  if(hash(row.binding_json)!==row.binding_sha256)throw Error("OPENCODE_SESSION_BINDING_CORRUPT");
  if(!["CREATING","UNCERTAIN","READY"].includes(row.state)||
    row.session_id!==null&&!/^ses_[A-Za-z0-9]+$/.test(row.session_id)||
    row.state==="READY"&&!row.session_id||row.state==="CREATING"&&row.session_id!==null)
    throw Error("OPENCODE_SESSION_BINDING_STATE_CORRUPT");
  const binding=JSON.parse(row.binding_json) as ManagedOpenCodeBinding;
  if(binding.workspaceId!==workspaceId||binding.operationId!==operationId||binding.task.workspaceId!==workspaceId)
    throw Error("OPENCODE_SESSION_BINDING_SCOPE");
  return {...row,binding};
}
export function managedOpenCodeSessionById(db:Database.Database,workspaceId:string,sessionId:string){
  const row=db.prepare("SELECT operation_id FROM coach_opencode_sessions WHERE workspace_id=? AND session_id=?").get(workspaceId,sessionId) as {operation_id:string}|undefined;
  return row?readManagedOpenCodeSession(db,workspaceId,row.operation_id):undefined;
}
export function managedOpenCodeSessionByTask(db:Database.Database,workspaceId:string,task:TaskReference){
  const row=db.prepare("SELECT operation_id FROM coach_opencode_sessions WHERE workspace_id=? "+
    "AND json_extract(binding_json,'$.task.taskId')=? AND json_extract(binding_json,'$.task.sha256')=?")
    .get(workspaceId,task.taskId,task.sha256) as {operation_id:string}|undefined;
  return row?readManagedOpenCodeSession(db,workspaceId,row.operation_id):undefined;
}
export function beginManagedOpenCodeSession(db:Database.Database,binding:ManagedOpenCodeBinding){
  const json=canonicalizeJson(binding),old=readManagedOpenCodeSession(db,binding.workspaceId,binding.operationId);
  if(old){if(canonicalizeJson(old.binding)!==json)throw Error("OPENCODE_SESSION_BINDING_CONFLICT");return;}
  db.prepare("INSERT INTO coach_opencode_sessions VALUES(?,?,?,?,NULL,'CREATING')").run(binding.workspaceId,binding.operationId,json,hash(json));
}
export function acceptManagedOpenCodeSession(db:Database.Database,workspaceId:string,operationId:string,sessionId:string,ready=false){
  const row=readManagedOpenCodeSession(db,workspaceId,operationId);
  if(!row||!/^ses_[A-Za-z0-9]+$/.test(sessionId)||row.session_id&&row.session_id!==sessionId)throw Error("OPENCODE_SESSION_ACCEPTANCE_SCOPE");
  db.prepare("UPDATE coach_opencode_sessions SET session_id=?,state=? WHERE workspace_id=? AND operation_id=?")
    .run(sessionId,ready||row.state==="READY"?"READY":"UNCERTAIN",workspaceId,operationId);
}
export function markManagedOpenCodeSessionUncertain(db:Database.Database,workspaceId:string,operationId:string){
  db.prepare("UPDATE coach_opencode_sessions SET state='UNCERTAIN' "+
    "WHERE workspace_id=? AND operation_id=? AND state='CREATING'").run(workspaceId,operationId);
}
