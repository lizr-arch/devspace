/** Bounded read model. Execution, DOM submission, ACK and review stay separate. */
import type Database from "better-sqlite3";
import {createHash} from "node:crypto";
import {channelTableExists,type NotificationChannel} from "./coach-notification-channels.js";
import {currentHandoff,checkHandoff} from "./coach-work-handoffs.js";

export function channelTasks(db:Database.Database,receipts:Database.Database,channelId:string,scopes:string[]){
  const channel=channelTableExists(receipts)?receipts.prepare("SELECT * FROM browser_notification_channels WHERE channel_id=?")
    .get(channelId) as NotificationChannel|undefined:undefined;
  if(!channel||!scopes.includes(channel.workspace_id))throw Error("CHANNEL_SCOPE_FORBIDDEN");
  db.function("coach_task_current_channel",(json:unknown)=>{
    try{
      const b=JSON.parse(String(json)),h=currentHandoff(receipts,b.workspaceId,b.sessionId);
      return h?checkHandoff(h).delivery.channelId:b.delivery?.channelId??null;
    }catch{return null;}
  });
  const rows=db.prepare(`SELECT r.*,p.packet_json,p.evidence_sha256,
    d.decision,a.acknowledged_at,t.created_at AS tested_at
    FROM coach_opencode_task_runs r
    LEFT JOIN coach_review_evidence p ON p.event_id=r.event_id
    LEFT JOIN coach_review_decisions d ON d.event_id=r.event_id
    LEFT JOIN coach_webgpt_turn_acks a ON a.event_id=r.event_id
    LEFT JOIN coach_review_test_proofs t ON t.event_id=r.event_id
    WHERE (json_extract(r.binding_json,'$.delivery.channelId')=?
      AND json_extract(r.binding_json,'$.delivery.workspaceId')=?)
      OR coach_task_current_channel(r.binding_json)=?
    ORDER BY r.observed_at DESC,r.operation_id LIMIT 50`).all(channelId,channel.workspace_id,channelId) as Array<Record<string,any>>;
  return {readOnly:true,channelId,limit:50,rows:rows.map(row=>{
    if(createHash("sha256").update(row.binding_json).digest("hex")!==row.binding_sha256)throw Error("CHANNEL_TASK_BINDING_CORRUPT");
    const binding=JSON.parse(row.binding_json);
    const handoff=currentHandoff(receipts,row.workspace_id,binding.sessionId);
    const successor=handoff?checkHandoff(handoff).delivery.channelId:null;
    if(row.packet_json){
      const {evidenceSha256,...packet}=JSON.parse(row.packet_json);
      if(evidenceSha256!==row.evidence_sha256||createHash("sha256").update(JSON.stringify(packet)).digest("hex")!==evidenceSha256)
        throw Error("CHANNEL_TASK_EVIDENCE_CORRUPT");
      if(packet.operationId!==row.operation_id||packet.workspaceId!==row.workspace_id)throw Error("CHANNEL_TASK_SCOPE");
    }
    const dom=row.event_id?receipts.prepare("SELECT recorded_at FROM delivery_receipts WHERE event_id=? AND workspace_id=? AND operation_id=?")
      .get(row.event_id,row.workspace_id,row.operation_id) as {recorded_at:string}|undefined:undefined;
    return {operationId:row.operation_id,workspaceId:row.workspace_id,sessionId:binding.sessionId,
      title:binding.task?.taskId??row.operation_id,source:"opencode",execution:row.state,eventId:row.event_id,
       observedAt:row.observed_at,notification:dom?"DOM_SUBMITTED":"NOT_CONFIRMED",
       handoffState:handoff?.state??null,replaced:Boolean(successor&&successor!==channelId),
       currentChannelId:successor??binding.delivery?.channelId??null,
      acknowledgedAt:row.acknowledged_at??null,testedAt:row.tested_at??null,review:row.decision??"PENDING"};
  })};
}
