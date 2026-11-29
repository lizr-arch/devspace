import assert from "node:assert/strict";
import {exposedToolNames,requiredCapabilityForTool,toolNamesFor} from "./server/server-helpers.js";
import {TOOL_SCHEMA_REVISION} from "./server/server-types.js";
import type {ServerConfig} from "./config.js";
function config(readOnly:boolean):ServerConfig{
 return {readOnly,minimalTools:false,toolNaming:"short",widgets:"off",
   gitRemoteWrite:{enabled:false},godotImport:{enabled:false}} as unknown as ServerConfig;
}
const regular=config(false);
const names=exposedToolNames(regular,toolNamesFor(regular));
assert.equal(names.filter(n=>n==="codex_agent_observe").length,1);
assert.equal(names.filter(n=>n==="codex_task_freeze").length,1);
assert.equal(requiredCapabilityForTool("codex_task_freeze"),"runner.execute");
assert.equal(names.filter(n=>n==="codex_agent_update_config").length,1);
for(const t of ["codex_app_thread_create","codex_app_thread_open","codex_app_thread_bind","codex_app_thread_current","codex_app_turn_receipt","codex_app_thread_send","codex_app_thread_read","codex_app_shared_status","codex_app_review","codex_app_thread_rework","codex_app_native_send","codex_app_native_rework","codex_app_native_receipt"]) assert.equal(names.filter(n=>n===t).length,1);assert.equal(requiredCapabilityForTool("codex_app_thread_send"),"runner.execute");
assert.equal(requiredCapabilityForTool("codex_app_thread_open"),"runner.execute");
assert.equal(requiredCapabilityForTool("codex_app_thread_read"),"workspace.read");
assert.equal(requiredCapabilityForTool("codex_app_review"),"runner.execute");
assert.equal(requiredCapabilityForTool("codex_app_thread_rework"),"runner.execute");
assert.equal(requiredCapabilityForTool("codex_app_native_send"),"runner.execute");
assert.equal(requiredCapabilityForTool("codex_app_native_rework"),"runner.execute");
assert.equal(requiredCapabilityForTool("codex_app_native_receipt"),"workspace.read");
for(const tool of ["coach_realtime_status","coach_realtime_register","coach_realtime_pause","coach_realtime_resume","coach_webgpt_claim_browser_route","coach_webgpt_claim_browser_route_exact","coach_route_state","coach_route_admin"])
 assert.equal(names.filter(n=>n===tool).length,1);
for(const tool of ["coach_realtime_register","coach_realtime_pause","coach_realtime_resume","coach_webgpt_claim_browser_route","coach_webgpt_claim_browser_route_exact","coach_route_admin"])
 assert.equal(requiredCapabilityForTool(tool),"runner.execute");
assert.equal(requiredCapabilityForTool("coach_route_state"),"workspace.read");
assert.equal(requiredCapabilityForTool("coach_realtime_status"),"workspace.read");
assert.equal(names.filter(n=>n==="coach_webgpt_acknowledge_turn").length,1);
assert.equal(requiredCapabilityForTool("coach_webgpt_acknowledge_turn"),"runner.execute");
for(const tool of ["codex_agent_submit_historical_review","codex_agent_historical_reviews"])
 assert.equal(names.filter(n=>n===tool).length,1);
assert.equal(requiredCapabilityForTool("codex_agent_submit_historical_review"),"runner.execute");
assert.equal(requiredCapabilityForTool("codex_agent_historical_reviews"),"workspace.read");
assert.equal(requiredCapabilityForTool("codex_agent_update_config"),"runner.execute");
assert.equal(requiredCapabilityForTool("codex_agent_observe"),"workspace.read");
const readOnly=config(true);
const ro=exposedToolNames(readOnly,toolNamesFor(readOnly));
assert.ok(ro.includes("codex_agent_observe"));
assert.ok(ro.includes("coach_realtime_status"));
assert.ok(!ro.includes("coach_realtime_register"));
assert.ok(!ro.includes("coach_realtime_pause"));
assert.ok(!ro.includes("coach_realtime_resume"));
assert.ok(!ro.includes("coach_webgpt_claim_browser_route"));
assert.ok(!ro.includes("coach_webgpt_claim_browser_route_exact"));
assert.ok(!ro.includes("coach_route_admin"));
assert.ok(ro.includes("coach_route_state"));
assert.ok(!ro.includes("coach_webgpt_acknowledge_turn"));
assert.ok(!ro.includes("codex_agent_update_config"));
assert.ok(!ro.includes("codex_agent_start"));
assert.ok(ro.includes("codex_app_thread_read"));
assert.ok(ro.includes("codex_app_thread_current"));
assert.ok(ro.includes("codex_app_turn_receipt"));
assert.ok(ro.includes("codex_app_shared_status"));
assert.ok(!ro.includes("codex_app_review"));
assert.ok(!ro.includes("codex_app_thread_rework"));
assert.ok(!ro.includes("codex_app_thread_create"));
assert.ok(!ro.includes("codex_app_thread_open"));
assert.ok(!ro.includes("codex_app_thread_bind"));
assert.ok(!ro.includes("codex_app_thread_send"));
assert.ok(ro.includes("codex_app_native_receipt"));
assert.ok(!ro.includes("codex_app_native_send"));
assert.ok(!ro.includes("codex_app_native_rework"));
assert.ok(!ro.includes("codex_task_freeze"));
assert.ok(!ro.includes("codex_agent_submit_historical_review"));
assert.ok(ro.includes("codex_agent_historical_reviews"));
assert.match(TOOL_SCHEMA_REVISION,/coach-webgpt-loop-001\+delivery-receipt-001\+coach-tool-catalog-v037\+coach-sidecar-scope-v1\+coach-oneclick-v0310\+coach-contract-001\+codex-app-shared-001\+coach-multiroute-v1\+codex-app-autowake-001\+native-outbound-001\+cli-delivery-scope-v1\+coach-historical-review-001\+workspace-checkout-existing-dir-v1$/);
assert.match(TOOL_SCHEMA_REVISION,/^opencode-work-handoff-v1\+opencode-managed-task-sessions-v1\+native-session-discovery-v1\+user-requirement-progress-v1\+/);
const previousManaged=process.env.DEVSPACE_OPENCODE_TASK_SESSIONS;
try{
 process.env.DEVSPACE_OPENCODE_TASK_SESSIONS='true';
 const managed=exposedToolNames(regular,toolNamesFor(regular)),managedRo=exposedToolNames(readOnly,toolNamesFor(readOnly));
 for(const tool of ['opencode_task_channels','opencode_task_delivery','opencode_task_session_observe','opencode_task_session_status']){
  assert(managed.includes(tool));assert(managedRo.includes(tool));assert.equal(requiredCapabilityForTool(tool),'workspace.read');
 }
 for(const tool of ['opencode_task_session_create','opencode_task_send']){
  assert(managed.includes(tool));assert(!managedRo.includes(tool));assert.equal(requiredCapabilityForTool(tool),'runner.execute');
 }
}finally{if(previousManaged===undefined)delete process.env.DEVSPACE_OPENCODE_TASK_SESSIONS;else process.env.DEVSPACE_OPENCODE_TASK_SESSIONS=previousManaged;}
for(const tool of ['coach_requirement_register','coach_requirement_update','coach_requirement_progress'])assert.equal(names.filter(n=>n===tool).length,1);
for(const tool of ['coach_requirement_register','coach_requirement_update']){assert.equal(requiredCapabilityForTool(tool),'workspace.write');assert.ok(!ro.includes(tool));}
assert.equal(requiredCapabilityForTool('coach_requirement_progress'),'workspace.read');assert.ok(ro.includes('coach_requirement_progress'));
console.log("COACH_PUBLIC_TOOL_CATALOG_V2_PASS",names.length,"tools");
