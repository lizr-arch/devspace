/** Explicit local-operator handover. Never a platform conversation-owner claim. */
import Database from "better-sqlite3";
import {createHash} from "node:crypto";
import {existsSync,lstatSync,realpathSync} from "node:fs";
import {dirname,join} from "node:path";
import * as z from "zod/v4";
import {canonicalizeJson} from "./operation-registry.js";
import {managedOpenCodeSessionById,readManagedOpenCodeSession} from "./opencode-managed-sessions.js";
import {readOpenCodeTask} from "./opencode-task-progress.js";
import {channelDelivery,channelIdSchema,type NotificationChannel} from "./coach-notification-channels.js";
import type {CoachDelivery} from "./coach-delivery-route.js";

const id=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
export const handoffId=z.string().regex(/^ho_[a-f0-9]{32}$/);
export const handoffCreateSchema=z.object({
  handoffId,workspaceId:id,sessionId:z.string().regex(/^ses_[A-Za-z0-9]+$/),
  channelId:channelIdSchema,expectedHandoffId:handoffId.nullable(),createdAt:z.number().int().safe(),
}).strict();
const digest=(value:string)=>createHash("sha256").update(value).digest("hex");
export function initializeWorkHandoffs(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS coach_work_handoffs(
    handoff_id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL,session_id TEXT NOT NULL,
    request_sha256 TEXT NOT NULL,packet_json TEXT NOT NULL,packet_sha256 TEXT NOT NULL,
    target_json TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('PENDING','ACTIVE','SUPERSEDED')),
    created_at TEXT NOT NULL,confirmed_at TEXT);
    CREATE TABLE IF NOT EXISTS coach_work_owners(
    workspace_id TEXT NOT NULL,session_id TEXT NOT NULL,handoff_id TEXT NOT NULL UNIQUE,
    PRIMARY KEY(workspace_id,session_id));`);
}
export function handoffsExist(db:Database.Database){
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE name='coach_work_handoffs' AND type='table'").get());
}
type HandoffRow={handoff_id:string;workspace_id:string;session_id:string;request_sha256:string;packet_json:string;packet_sha256:string;target_json:string;state:string;created_at:string;confirmed_at:string|null};
export function currentHandoff(db:Database.Database,workspaceId:string,sessionId:string):HandoffRow|undefined{
  if(!handoffsExist(db))return;
  return db.prepare(`SELECT h.* FROM coach_work_owners o JOIN coach_work_handoffs h ON h.handoff_id=o.handoff_id
    WHERE o.workspace_id=? AND o.session_id=?`).get(workspaceId,sessionId) as HandoffRow|undefined;
}
export function checkHandoff(row:HandoffRow){
  if(digest(row.packet_json)!==row.packet_sha256)throw Error("WORK_HANDOFF_INTEGRITY");
  const packet=JSON.parse(row.packet_json);
  if(packet.workspaceId!==row.workspace_id||packet.sessionId!==row.session_id||packet.handoffId!==row.handoff_id||
    canonicalizeJson(packet.delivery)!==row.target_json)throw Error("WORK_HANDOFF_SCOPE");
  return packet;
}
function activeChannel(db:Database.Database,channelId:string,scopes?:string[]){
  const c=db.prepare("SELECT * FROM browser_notification_channels WHERE channel_id=?").get(channelId) as NotificationChannel|undefined;
  if(!c||c.revoked_at||c.expires_at<=Date.now()||scopes&&!scopes.includes(c.workspace_id))
    throw Error("WORK_CHANNEL_UNAVAILABLE");
  return c;
}
export function handoffTarget(db:Database.Database,row:HandoffRow):CoachDelivery{
  const packet=checkHandoff(row),c=activeChannel(db,packet.delivery.channelId);
  if(canonicalizeJson(channelDelivery(c))!==row.target_json)throw Error("WORK_CHANNEL_CHANGED");
  return packet.delivery;
}
export function effectiveWorkDelivery(receipts:Database.Database,workspaceId:string,sessionId:string,original:CoachDelivery|undefined){
  const current=currentHandoff(receipts,workspaceId,sessionId);
  if(!current)return original;
  if(current.state!=="ACTIVE")throw Error("OPENCODE_WORK_HANDOFF_AWAITING_CONFIRMATION");
  return handoffTarget(receipts,current);
}
export function withWorkReceipts<T>(events:Database.Database,fn:(db:Database.Database)=>T,fallback:T,writable=false):T{
  const path=join(dirname(events.name),"coach-delivery-receipts.sqlite");
  if(!existsSync(path))return fallback;
  if(lstatSync(path).isSymbolicLink()||!lstatSync(path).isFile()||realpathSync(path)!==path)throw Error("WORK_RECEIPTS_UNSAFE");
  const db=new Database(path,{readonly:!writable,fileMustExist:true});
  try{return fn(db);}finally{db.close();}
}
export function effectiveStoredDelivery(events:Database.Database,workspaceId:string,sessionId:string,original:CoachDelivery|undefined){
  return withWorkReceipts(events,r=>effectiveWorkDelivery(r,workspaceId,sessionId,original),original);
}
/** SQL/feed projection only. Invalid/revoked/pending transfers suppress delivery,
 * never fall back to the old conversation. Original packet bytes stay intact. */
export function projectedWorkDelivery(receipts:Database.Database|undefined,packet:Record<string,any>){
  if(packet.source!=="opencode"||!receipts)return packet.delivery;
  try{return effectiveWorkDelivery(receipts,packet.workspaceId,packet.sessionId,packet.delivery);}
  catch{return {};}
}
export function workCatalog(events:Database.Database,receipts:Database.Database,scopes:string[]){
  const rows=events.prepare("SELECT workspace_id,operation_id FROM coach_opencode_sessions WHERE state='READY' ORDER BY workspace_id,operation_id LIMIT 501").all() as {workspace_id:string;operation_id:string}[];
  if(rows.length>500)throw Error("WORK_CATALOG_LIMIT");
  return rows.flatMap(row=>{
    const managed=readManagedOpenCodeSession(events,row.workspace_id,row.operation_id)!;
    if(!scopes.includes(managed.binding.workspaceId)&&!scopes.includes(managed.binding.delivery.workspaceId))return [];
    const h=currentHandoff(receipts,row.workspace_id,managed.session_id!);
    const target=h?checkHandoff(h).delivery:managed.binding.delivery;
    const runs=events.prepare("SELECT operation_id FROM coach_opencode_task_runs WHERE workspace_id=? AND json_extract(binding_json,'$.sessionId')=? ORDER BY observed_at DESC,operation_id LIMIT 20")
      .all(row.workspace_id,managed.session_id) as {operation_id:string}[];
    return [{workspaceId:row.workspace_id,sessionId:managed.session_id,title:managed.binding.task.taskId,
      directory:managed.binding.directory,model:managed.binding.model,agent:managed.binding.agent,
      notificationWorkspaceId:target.workspaceId,channelId:target.channelId??null,
      handoffId:h?.handoff_id??null,handoffState:h?.state??null,confirmedAt:h?.confirmed_at??null,
      tasks:runs.map(r=>{
        const task=readOpenCodeTask(events,row.workspace_id,r.operation_id)!;
        const evidence=task.event_id?events.prepare(`SELECT p.evidence_sha256,p.packet_json,d.decision,a.acknowledged_at
          FROM coach_review_evidence p LEFT JOIN coach_review_decisions d USING(event_id)
          LEFT JOIN coach_webgpt_turn_acks a USING(event_id) WHERE p.event_id=?`).get(task.event_id) as
          {evidence_sha256:string;packet_json:string;decision:string|null;acknowledged_at:string|null}|undefined:undefined;
        let report;
        if(evidence){
          const {evidenceSha256,...packet}=JSON.parse(evidence.packet_json);
          if(evidenceSha256!==evidence.evidence_sha256||digest(JSON.stringify(packet))!==evidenceSha256||
            packet.workspaceId!==row.workspace_id||packet.operationId!==r.operation_id)throw Error("WORK_EVIDENCE_INTEGRITY");
          report=packet.report?{status:packet.report.status??null,reportSha256:packet.report.reportSha256??null,valid:packet.report.valid??null}:null;
        }
        return {operationId:r.operation_id,state:task.state,eventId:task.event_id,observedAt:task.observed_at,
          stageId:task.binding.stageId,userMessageId:task.user_message_id,
          evidenceSha256:evidence?.evidence_sha256??null,report:report??null,
          review:evidence?.decision??null,acknowledgedAt:evidence?.acknowledged_at??null,
          diagnostic:task.settlementDiagnostic??null};
      }),managed:true}];
  });
}
export function createWorkHandoff(events:Database.Database,receipts:Database.Database,input:unknown,scopes:string[]){
  const data=handoffCreateSchema.parse(input),requestHash=digest(canonicalizeJson(data));
  return receipts.transaction(()=>{
    const old=receipts.prepare("SELECT * FROM coach_work_handoffs WHERE handoff_id=?").get(data.handoffId) as HandoffRow|undefined;
    if(old){
      if(old.request_sha256!==requestHash)throw Error("WORK_HANDOFF_PAYLOAD_CONFLICT");
      const target=handoffTarget(receipts,old);
      if(!scopes.includes(target.workspaceId))throw Error("WORK_SCOPE_FORBIDDEN");
      return handoffView(old);
    }
    if(Math.abs(Date.now()-data.createdAt)>120000)throw Error("WORK_HANDOFF_REQUEST_EXPIRED");
    const managed=managedOpenCodeSessionById(events,data.workspaceId,data.sessionId);
    if(!managed||managed.state!=="READY")throw Error("WORK_SESSION_NOT_MANAGED");
    if(!scopes.includes(managed.binding.workspaceId)&&!scopes.includes(managed.binding.delivery.workspaceId))throw Error("WORK_SCOPE_FORBIDDEN");
    const target=activeChannel(receipts,data.channelId,scopes);
    // Keep notification project scope, filesystem identity and frozen task intact.
    if(target.workspace_id!==managed.binding.delivery.workspaceId)throw Error("WORK_PROJECT_MISMATCH");
    const prior=currentHandoff(receipts,data.workspaceId,data.sessionId);
    if((prior?.handoff_id??null)!==data.expectedHandoffId)throw Error("WORK_HANDOFF_STALE");
    const currentDelivery=prior?checkHandoff(prior).delivery:managed.binding.delivery;
    if(canonicalizeJson(currentDelivery)===canonicalizeJson(channelDelivery(target)))throw Error("WORK_ALREADY_CONNECTED");
    const currentCount=(receipts.prepare("SELECT count(*) n FROM coach_work_handoffs").get() as {n:number}).n;
    if(currentCount>=10000)throw Error("WORK_HANDOFF_LIMIT");
    const tasks=workCatalog(events,receipts,scopes).find(r=>r.workspaceId===data.workspaceId&&r.sessionId===data.sessionId)!.tasks;
    const total=(events.prepare("SELECT count(*) n FROM coach_opencode_task_runs WHERE workspace_id=? AND json_extract(binding_json,'$.sessionId')=?")
      .get(data.workspaceId,data.sessionId) as {n:number}).n;
    if(total>tasks.length)throw Error("WORK_HANDOFF_TASK_LIMIT");
    const packet={schema:"DEVSPACE_WORK_HANDOFF_V1",handoffId:data.handoffId,workspaceId:data.workspaceId,sessionId:data.sessionId,
      directory:managed.binding.directory,task:managed.binding.task,model:managed.binding.model,agent:managed.binding.agent,
      delivery:channelDelivery(target),previousDelivery:currentDelivery,previousHandoffId:data.expectedHandoffId,
      tasks,instructions:"接续已有工作，不是新任务。先读取完整 TASK 和现有回执；不重发未结算操作，不把交接确认当完成 ACK 或审核批准。原生正在执行的任务继续运行。历史缺失证据不能补造。",
      authority:"explicit_local_operator_handoff",ownerIdentityVerified:false,createdAt:new Date().toISOString()};
    const json=canonicalizeJson(packet),hash=digest(json);
    if(prior)receipts.prepare("UPDATE coach_work_handoffs SET state='SUPERSEDED' WHERE handoff_id=?").run(prior.handoff_id);
    receipts.prepare("INSERT INTO coach_work_handoffs VALUES(?,?,?,?,?,?,?,'PENDING',?,NULL)")
      .run(data.handoffId,data.workspaceId,data.sessionId,requestHash,json,hash,canonicalizeJson(packet.delivery),packet.createdAt);
    receipts.prepare(`INSERT INTO coach_work_owners VALUES(?,?,?) ON CONFLICT(workspace_id,session_id) DO UPDATE SET handoff_id=excluded.handoff_id`)
      .run(data.workspaceId,data.sessionId,data.handoffId);
    return handoffView(receipts.prepare("SELECT * FROM coach_work_handoffs WHERE handoff_id=?").get(data.handoffId) as HandoffRow);
  }).immediate();
}
export function handoffView(row:HandoffRow){
  return {handoffId:row.handoff_id,workspaceId:row.workspace_id,sessionId:row.session_id,packetSha256:row.packet_sha256,
    state:row.state,createdAt:row.created_at,confirmedAt:row.confirmed_at,packet:checkHandoff(row)};
}
export function confirmWorkHandoff(receipts:Database.Database,workspaceId:string,sessionId:string,id:string,sha:string){
  return receipts.transaction(()=>{
    const row=currentHandoff(receipts,workspaceId,sessionId);
    if(!row||row.handoff_id!==id||row.packet_sha256!==sha||!["PENDING","ACTIVE"].includes(row.state))throw Error("WORK_HANDOFF_STALE");
    handoffTarget(receipts,row);
    if(row.state==="PENDING")receipts.prepare("UPDATE coach_work_handoffs SET state='ACTIVE',confirmed_at=? WHERE handoff_id=?")
      .run(new Date().toISOString(),id);
    return handoffView(currentHandoff(receipts,workspaceId,sessionId)!);
  }).immediate();
}
