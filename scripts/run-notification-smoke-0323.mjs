// User-authorized administrative fixture. Never a Codex execution or review.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import Database from 'better-sqlite3';
import {CoachReviewEventStore} from '/Users/liz/agy/devspace/dist/coach-review-events.js';

const state='/Users/liz/.local/share/devspace';
const evidence='/Users/liz/agy/evidence/DEVSPACE_EXTENSION_0323_20261113';
const reportPath=evidence+'/live-notification-smoke.json';
const workspaceId='ws_cd623960-4ee6-4a31-a74a-28a7ea025527';
const chatUrl='https://chatgpt.com/c/6af6d26c-6734-83ea-aecf-33ba8dccf2c2';
const operationId='NOTIFICATION_SMOKE_TEST_0323_single';
assert(!existsSync(reportPath),'Prior attempt exists: inspect, never replay');
assert.equal(JSON.parse(readFileSync('/Users/liz/agy/devspace/coach-browser-extension/manifest.json','utf8')).version,'0.3.23');
const pair=JSON.parse(readFileSync(state+'/coach-current-pairing.json','utf8'));
const get=async path=>{
 const r=await fetch('http://127.0.0.1:'+pair.port+path,{headers:{Authorization:'Bearer '+pair.token},signal:AbortSignal.timeout(5000)});
 assert(r.ok,'Sidecar HTTP '+r.status);return r.json();
};
const receipts=new Database(state+'/coach-delivery-receipts.sqlite',{readonly:true});
const journal=new Database(state+'/coach-review-events.sqlite',{readonly:true});
const report={workspaceId,operationId,chatUrl,testOnly:true,agentExecuted:false,status:'PREFLIGHT',gptResponseVerified:false};
let store;
const save=()=>writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n',{mode:0o600});
try {
 const grant=receipts.prepare('SELECT workspace_id,chat_url,tab_id,consent_revision,expires_at,revoked_at,source,permission FROM browser_notification_grants WHERE workspace_id=?').get(workspaceId);
 assert(grant);assert.equal(grant.chat_url,chatUrl);assert.equal(grant.tab_id,335738667);
 assert.equal(grant.revoked_at,null);assert(grant.expires_at>Date.now());
 assert.equal(grant.source,'paired_chrome_extension');assert.equal(grant.permission,'review_notification_only');
 assert.equal(journal.prepare('SELECT count(*) n FROM coach_review_events WHERE workspace_id=?').get(workspaceId).n,0);
 assert.equal(journal.prepare('SELECT count(*) n FROM coach_agent_runs WHERE workspace_id=?').get(workspaceId).n,0);
 const testFeed=await get('/events?workspaceId='+workspaceId+'&limit=50');
 assert.equal(testFeed.events.length,0);assert.equal(testFeed.pending_count,0);
 const productionId='ws_9adc027a-b6e2-4003-8e5c-31c1e8840ed4';
 report.productionFeedBefore=await get('/events?workspaceId='+productionId+'&limit=50');
 report.grant=grant;
 const check={checkedAt:new Date().toISOString(),exactGrantValid:true,testFeedEmpty:true,testAgentRunCount:0,
  scope:'bounded local notification fixture preflight, not Agent execution'};
 const packet={workspaceId,operationId,notificationTest:{schema:'DEVSPACE_NOTIFICATION_SMOKE_V1',testOnly:true,agentExecuted:false},
  provenance:'user-authorized local administrative notification smoke',localCheck:check};
 const evidenceSha256=createHash('sha256').update(JSON.stringify(packet)).digest('hex');
 report.status='PREFLIGHT_PASSED_ENQUEUE_ATTEMPT';save();
 store=new CoachReviewEventStore(state);
 const event=store.recordCompletedWithEvidence({workspaceId,operationId,evidenceSha256,packetJson:JSON.stringify({...packet,evidenceSha256})});
 report.event=event;report.status='ENQUEUED_WAITING_FOR_REAL_BROWSER_RECEIPT';save();
 const projected=await get('/events?workspaceId='+workspaceId+'&limit=50');
 assert.equal(projected.events.find(e=>e.event_id===event.event_id)?.notification_test,'DEVSPACE_NOTIFICATION_SMOKE_V1');
 for(let i=0;i<45;i++) {
  const receipt=receipts.prepare('SELECT * FROM delivery_receipts WHERE event_id=?').get(event.event_id);
  if(receipt){assert.equal(receipt.workspace_id,workspaceId);assert.equal(receipt.operation_id,operationId);report.receipt=receipt;break;}
  await new Promise(resolve=>setTimeout(resolve,2000));
 }
 report.status=report.receipt?'REAL_DOM_RECEIPT_RECORDED_GPT_RESPONSE_UNVERIFIED':'NO_RECEIPT_WITHIN_90_SECONDS_DO_NOT_RESEND';
 report.productionFeedAfter=await get('/events?workspaceId='+productionId+'&limit=50');
 report.productionFeedUnchanged=JSON.stringify(report.productionFeedBefore)===JSON.stringify(report.productionFeedAfter);
 assert(report.productionFeedUnchanged,'Production feed changed: inspect, do not clear');
 report.testEventCount=journal.prepare('SELECT count(*) n FROM coach_review_events WHERE workspace_id=?').get(workspaceId).n;
 report.testAgentRunCount=journal.prepare('SELECT count(*) n FROM coach_agent_runs WHERE workspace_id=?').get(workspaceId).n;
 report.testReviewDecisionCount=journal.prepare('SELECT count(*) n FROM coach_review_decisions WHERE event_id=?').get(event.event_id).n;
 save();
 console.log(JSON.stringify({status:report.status,event:report.event,receipt:report.receipt,productionFeedUnchanged:report.productionFeedUnchanged,testEventCount:report.testEventCount,testAgentRunCount:report.testAgentRunCount,testReviewDecisionCount:report.testReviewDecisionCount},null,2));
} catch(error) {
 report.status='INCOMPLETE_INSPECT_BEFORE_ANY_RETRY';report.error=error.message;save();throw error;
} finally {store?.close();receipts.close();journal.close();}
