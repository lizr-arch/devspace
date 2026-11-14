/** Read-only, explicitly scoped inventory. No archival or delivery authority. */
import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { COACH_DELIVERY_SQL, completionDeliveryType } from "./coach-review-events.js";

export function notificationBacklog(database: Database.Database, receipts: Database.Database,
  workspaceId: string, limit: number, offset: number) {
  const routeValid="(json_type(p.packet_json,'$.delivery') IS NULL OR EXISTS (SELECT 1 FROM coach_browser_route_claims b WHERE b.workspace_id=json_extract(p.packet_json,'$.delivery.workspaceId') AND b.nonce=json_extract(p.packet_json,'$.delivery.nonce')))";
  // Same delivery scope and immutable route grant as /events. Execution identity
  // is never rewritten to the delivery workspace.
  const cli=`SELECT cast(e.event_id AS TEXT) AS eventId,e.workspace_id AS workspaceId,
    e.operation_id AS operationId,e.created_at AS createdAt,e.evidence_sha256 AS evidenceSha256,
    CASE WHEN json_extract(p.packet_json,'$.source')='opencode' THEN 'opencode' ELSE 'codex-cli' END AS source,
    CASE WHEN json_extract(p.packet_json,'$.source')='opencode' THEN 'COMPLETED' ELSE a.state END AS executionState,d.decision AS reviewDecision,
    h.decision AS historicalDecision,p.packet_json AS packetJson,
    coalesce(json_extract(p.packet_json,'$.delivery.workspaceId'),e.workspace_id) AS deliveryWorkspaceId,
    CASE WHEN d.event_id IS NULL AND h.event_id IS NULL AND ${COACH_DELIVERY_SQL}
      AND e.event_type='READY_FOR_GPT_REVIEW' THEN 1 ELSE 0 END AS inNotificationQueue
    FROM coach_review_events e LEFT JOIN coach_review_evidence p USING(event_id)
    LEFT JOIN coach_review_decisions d USING(event_id)
    LEFT JOIN coach_historical_reviews h USING(event_id)
    LEFT JOIN coach_agent_runs a ON a.workspace_id=e.workspace_id AND a.operation_id=e.operation_id
    WHERE coalesce(json_extract(p.packet_json,'$.delivery.workspaceId'),e.workspace_id)=? AND ${routeValid}`;
  const app=`SELECT e.event_id AS eventId,e.workspace_id AS workspaceId,e.operation_id AS operationId,
    e.created_at AS createdAt,e.evidence_sha256 AS evidenceSha256,'codex-app' AS source,
    t.state AS executionState,d.decision AS reviewDecision,NULL AS historicalDecision,NULL AS packetJson,
    e.workspace_id AS deliveryWorkspaceId,CASE WHEN d.event_id IS NULL THEN 1 ELSE 0 END AS inNotificationQueue
    FROM codex_app_review_events e LEFT JOIN codex_app_review_decisions d USING(event_id)
    LEFT JOIN codex_app_turns t ON t.workspace_id=e.workspace_id AND t.operation_id=e.operation_id
    WHERE e.workspace_id=?`;
  return database.transaction(()=>{
    const union=`(${cli} UNION ALL ${app})`;
    const total=(database.prepare(`SELECT count(*) n FROM ${union}`).get(workspaceId,workspaceId) as {n:number}).n;
    const raw=database.prepare(`SELECT * FROM ${union} ORDER BY createdAt,eventId LIMIT ? OFFSET ?`)
      .all(workspaceId,workspaceId,limit,offset) as Array<Record<string,any>>;
    const rows=raw.map(({packetJson,...row})=>{
      let testOnly=false;
      let notificationType: string=row.source==='codex-app'?'CODEX_APP_READY_FOR_GPT_REVIEW':'READY_FOR_GPT_REVIEW';
      if(packetJson){
        const {evidenceSha256,...packet}=JSON.parse(packetJson);
        if(evidenceSha256!==row.evidenceSha256 || createHash('sha256').update(JSON.stringify(packet)).digest('hex')!==row.evidenceSha256)
          throw new Error('COACH_EVIDENCE_INTEGRITY_FAILURE');
        notificationType=completionDeliveryType(packet)??'NOT_DELIVERABLE';
        testOnly=packet.workspaceId===row.workspaceId&&packet.operationId===row.operationId&&
          /^NOTIFICATION_SMOKE_TEST_[A-Za-z0-9_-]{1,80}$/.test(row.operationId)&&
          packet.notificationTest?.schema==='DEVSPACE_NOTIFICATION_SMOKE_V1'&&
          packet.notificationTest.testOnly===true&&packet.notificationTest.agentExecuted===false;
      }
      const table=row.source==='codex-app'?'app_delivery_receipts':'delivery_receipts';
      const receipt=receipts.prepare(`SELECT recorded_at FROM ${table} WHERE event_id=? AND workspace_id=? AND operation_id=? AND result='dom_submitted'`)
        .get(row.eventId,row.workspaceId,row.operationId) as {recorded_at:string}|undefined;
      return {...row,testOnly,notificationType,inNotificationQueue:row.inNotificationQueue===1,
        executionState:testOnly?'NOT_EXECUTED':row.executionState??'UNKNOWN',
        domReceiptAt:receipt?.recorded_at??null};
    });
    return {schema:'DEVSPACE_NOTIFICATION_BACKLOG_V1',readOnly:true,workspaceId,
      capturedAt:new Date().toISOString(),total,offset,limit,nextOffset:offset+rows.length<total?offset+rows.length:null,rows};
  })();
}
