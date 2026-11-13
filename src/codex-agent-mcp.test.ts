import { registerCodexReviewTools } from "./server/tools-codex-review.js";
import { fixtureTask, fixtureReportSource } from "./coach-contract-fixture.js";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CoachReviewEventStore } from "./coach-review-events.js";
import { AgentObserverStore } from "./agent-observer.js";
import { NativeCodexAgentRunner } from "./codex-agent-runner.js";
import { JobResourceLocks } from "./job-resource-locks.js";
import { registerCodexAgentTools } from "./server/tools-codex-agent.js";
import type { ServerContext } from "./server/server-types.js";

const root=mkdtempSync(join(tmpdir(),"coach-b1-mcp-"));
const workspace=join(root,"workspace");
const fs=await import("node:fs");
fs.mkdirSync(workspace);
const fake=join(root,"codex-fixture.cjs");
writeFileSync(fake,[fixtureReportSource,
'let input="";process.stdin.on("data",c=>input+=c);',
'process.stdin.on("end",()=>{ fixtureReport(input);',
' const thread=JSON.stringify({type:"thread.started",thread_id:"11111111-1111-4111-8111-111111111111"});',
' const end=JSON.stringify({type:"turn.completed",usage:{input_tokens:5,output_tokens:2,prompt:"not_a_real_usage_field"}});',
' require("node:fs").writeFileSync("mcp-edit.txt",input);',
' process.stdout.write(thread+"\\n"+end+"\\n");',
'});'
].join("\n"),{mode:0o700});
chmodSync(fake,0o700);
const state=join(root,"state");
const store=new CoachReviewEventStore(state);
const locks=new JobResourceLocks();
const observer=new AgentObserverStore();
const runner=new NativeCodexAgentRunner({
 events:store,observer,nodePath:"/Users/liz/.local/bin/node",codexPath:fake,locks,
 spawn:(file,args,options)=>spawn(file,args,options),
});
function context(readOnly:boolean):ServerContext {
 return {config:{readOnly},workspaces:{
  getWorkspace(id:string){if(id!=="authorized")throw new Error("WORKSPACE_NOT_AUTHORIZED");return {root:workspace};}
 },coachReviewEvents:store,agentObserver:observer,getNativeCodexRunner:()=>runner} as unknown as ServerContext;
}
const mp=new McpServer({name:"native-b1-roundtrip",version:"1.0.0"});
registerCodexAgentTools(mp,context(false));
registerCodexReviewTools(mp,context(false));
const client=new Client({name:"native-b1-test",version:"1.0.0"});
const [a,b]=InMemoryTransport.createLinkedPair();
await mp.connect(b);await client.connect(a);
try {
 const names=(await client.listTools()).tools.map(t=>t.name).sort();
  assert.deepEqual(names,["coach_requirement_register","coach_requirement_update","coach_requirement_progress","codex_agent_start_rework","codex_agent_submit_review","codex_agent_submit_historical_review","codex_agent_historical_reviews","codex_agent_verify_test","codex_task_freeze","codex_agent_clear_quarantine","codex_agent_evidence","codex_agent_observe","codex_agent_quarantine_status","codex_agent_source_diff","codex_agent_start","codex_agent_status","codex_agent_stop","codex_agent_update_config"].sort());
 const denied=await client.callTool({name:"codex_agent_start",arguments:{
  workspaceId:"untrusted",operationId:"denied",prompt:"edit",model:"gpt-6-luna",
  reasoningEffort:"none",sandbox:"workspace-write"
 }});
 assert.equal(denied.isError,true);
 assert.equal(store.listPending("authorized").pending_count,0);
 const noDoc=await client.callTool({name:"codex_agent_start",arguments:{workspaceId:"authorized",operationId:"no-doc",internalReview:true,prompt:"arbitrary",model:"gpt-6-luna",reasoningEffort:"none",sandbox:"workspace-write"}});
 assert.equal(noDoc.isError,true);assert.equal((noDoc.structuredContent as any).error.codex_started,false);
 assert.equal(store.getAgentRun("authorized","no-doc"),undefined);
 const noDocRework=await client.callTool({name:"codex_agent_start_rework",arguments:{workspaceId:"authorized",operationId:"no-doc-rework",parentOperationId:"missing-parent",prompt:"arbitrary",sandbox:"workspace-write"}});
 assert.equal(noDocRework.isError,true);assert.equal((noDocRework.structuredContent as any).error.codex_started,false);
 assert.equal(store.getAgentRun("authorized","no-doc-rework"),undefined);
 const input={task:fixtureTask(workspace,"authorized"),workspaceId:"authorized",operationId:"mcp-real",prompt:"mcp-fixture-edit",
  model:"gpt-6-luna",reasoningEffort:"none",sandbox:"workspace-write"} as const;
 const frozen=await client.callTool({name:"codex_task_freeze",arguments:{workspaceId:"authorized",task:input.task}});
  assert.equal(frozen.isError??false,false,JSON.stringify(frozen));
  const requirementSpec={requirementId:'mcp-requirement',title:'用户可读的需求名称',description:'展示真实执行和审核进展',projectName:'隔离测试项目',taskIds:[input.task.taskId],taskNames:{[input.task.taskId]:'验证任务结果'},acceptance:[{id:'a1',title:'完成结果可查证'}]};
  const deniedRequirement=await client.callTool({name:'coach_requirement_register',arguments:{workspaceId:'untrusted',spec:requirementSpec}});assert.equal(deniedRequirement.isError,true);
  const registered=await client.callTool({name:'coach_requirement_register',arguments:{workspaceId:'authorized',spec:requirementSpec}});assert.equal(registered.isError??false,false,JSON.stringify(registered));
  const actionInput={workspaceId:'authorized',requirementId:'mcp-requirement',operationId:'mcp-action',expectedRevision:0,change:{kind:'action',message:'请确认浏览器已加载',reason:'这是需要用户确认的步骤'}};
  assert.equal((await client.callTool({name:'coach_requirement_update',arguments:actionInput})).isError??false,false);
  assert.equal((await client.callTool({name:'coach_requirement_update',arguments:actionInput})).isError??false,false,'same operation is idempotent');
  const progress=await client.callTool({name:'coach_requirement_progress',arguments:{workspaceId:'authorized'}});
  assert.equal((progress.structuredContent as any).page.rows[0].state,'NEEDS_USER');
  const resolved=await client.callTool({name:'coach_requirement_update',arguments:{...actionInput,operationId:'mcp-resolve',expectedRevision:1,change:{kind:'resolve_action',resolution:'已收到用户确认'}}});assert.equal(resolved.isError??false,false);
 for(const selector of [{taskId:input.task.taskId},{taskPath:input.task.taskPath},{taskId:input.task.taskId,version:1,expectedSha256:input.task.sha256}]){
  const automatic=await client.callTool({name:"codex_task_freeze",arguments:{workspaceId:"authorized",...selector}});
  assert.equal(automatic.isError??false,false,JSON.stringify(automatic));
  assert.deepEqual((automatic.structuredContent as any).task,input.task);
 }
 const wrongHash=await client.callTool({name:"codex_task_freeze",arguments:{workspaceId:"authorized",taskId:input.task.taskId,expectedSha256:"0".repeat(64)}});
 assert.equal(wrongHash.isError,true);assert.equal((wrongHash.structuredContent as any).error.diagnostics[0].code,"TASK_EXPECTED_HASH_MISMATCH");
 const ambiguous=await client.callTool({name:"codex_task_freeze",arguments:{workspaceId:"authorized",task:input.task,taskId:input.task.taskId}});
 assert.equal(ambiguous.isError,true);assert.equal((ambiguous.structuredContent as any).error.diagnostics[0].code,"TASK_FREEZE_INPUT_CONFLICT");
 const initial=await client.callTool({name:"codex_agent_start",arguments:input});
 assert.equal(initial.isError ?? false,false,JSON.stringify(initial));
 assert.equal(JSON.stringify(initial).includes(input.prompt),false,"prompt must not echo");
 const complete=await runner.run({...input,workspaceRoot:workspace});
 assert.equal(complete.state,"COMPLETED");
 assert.equal(complete.report?.status,"READY_FOR_REVIEW");
 assert.equal(store.listPending("authorized").events[0].report?.testsIndependentlyVerified,false);
 const status=await client.callTool({name:"codex_agent_status",
  arguments:{workspaceId:"authorized",operationId:"mcp-real"}});
 assert.equal(status.isError ?? false,false);
 assert.equal(((status.structuredContent as Record<string,unknown> | undefined)?.status as {state:string} | undefined)?.state,"COMPLETED");
 const observation=await client.callTool({name:"codex_agent_observe",arguments:{workspaceId:"authorized",operationId:"mcp-real",cursor:0}});
 assert.equal(observation.isError??false,false,JSON.stringify(observation));
 const observed=(observation.structuredContent as Record<string,unknown>).events as Array<{phase:string}>;
 assert.ok(observed.some(e=>e.phase==="thread.started"));
 assert.ok(observed.some(e=>e.phase==="turn.completed"));
 assert.ok(observed.some(e=>e.phase==="runner.finalized"));
 assert.doesNotMatch(JSON.stringify(observation.structuredContent),/mcp-fixture-edit|not_a_real_usage_field/);
 const continuation=await client.callTool({name:"codex_agent_observe",arguments:{
   workspaceId:"authorized",operationId:"mcp-real",
   cursor:(observation.structuredContent as any).nextCursor}});
 assert.deepEqual((continuation.structuredContent as any).events,[]);
 const queued=await client.callTool({name:"codex_agent_update_config",arguments:{
   workspaceId:"authorized",operationId:"mcp-real",expectedRevision:0,
   model:"gpt-6.1-sol",reasoningEffort:"high"}});
 assert.equal(queued.isError??false,false,JSON.stringify(queued));
 const q=(queued.structuredContent as any).configuration;
 assert.equal(q.active.model,"gpt-6-luna");
 assert.equal(q.next.model,"gpt-6.1-sol");
 assert.equal(q.next.reasoningEffort,"high");
 assert.equal(q.revision,1);
 assert.equal(store.getRunConfig("authorized","mcp-real")?.revision,1);
 const stale=await client.callTool({name:"codex_agent_update_config",arguments:{
   workspaceId:"authorized",operationId:"mcp-real",expectedRevision:0,
   model:"gpt-6-luna",reasoningEffort:"low"}});
 assert.equal(stale.isError,true,"stale update must be rejected");
 const badModel=await client.callTool({name:"codex_agent_start",arguments:{
   workspaceId:"authorized",operationId:"legacy-model-not-allowed",
   prompt:"do not run",model:"gpt-5.6-luna",reasoningEffort:"none",sandbox:"read-only"}});
 assert.equal(badModel.isError,true,"forbidden model must not launch");
 const ev=await client.callTool({name:"codex_agent_evidence",
  arguments:{workspaceId:"authorized",operationId:"mcp-real"}});
 assert.equal(ev.isError ?? false,false);
 const evidence=(ev.structuredContent as Record<string,unknown> | undefined)?.evidence as {operationId:string;evidenceSha256:string}|undefined;
 assert.ok(evidence);
 assert.equal(evidence.operationId,"mcp-real");
 assert.equal(evidence.evidenceSha256,complete.evidenceSha256);
 assert.ok(!JSON.stringify(evidence).includes(input.prompt));
 assert.equal("sourceDiff" in evidence,false,"ordinary evidence must not expose source");
 const diff=await client.callTool({name:"codex_agent_source_diff",arguments:{workspaceId:"authorized",operationId:"mcp-real"}});
 assert.equal(diff.isError??false,false);
 assert.match(String((diff.structuredContent as Record<string,unknown> | undefined)?.sourceDiff),/mcp-fixture-edit/);
 assert.ok(!JSON.stringify(evidence).includes("not_a_real_usage_field"));
 assert.equal(store.listPending("authorized").pending_count,1);
 const nope=await client.callTool({name:"codex_agent_evidence",
  arguments:{workspaceId:"other",operationId:"mcp-real"}});
 assert.equal(nope.isError,true);
 const stopped=await client.callTool({name:"codex_agent_stop",
  arguments:{workspaceId:"authorized",operationId:"mcp-real"}});
 assert.equal(stopped.isError??false,false);
 assert.equal((stopped.structuredContent as Record<string,unknown> | undefined)?.stopped,false);
 const reopened=new CoachReviewEventStore(state);
 try {
  const packet=reopened.getEvidence("authorized","mcp-real") as any;
  assert.equal(packet.evidenceSha256,complete.evidenceSha256,
    "evidence must survive a new SQLite handle / simulated server restart");
  assert.equal(reopened.getEvidence("other","mcp-real"),undefined);
  assert.equal(reopened.getRunConfig("authorized","mcp-real")?.next.model,"gpt-6.1-sol");
  assert.equal(reopened.getRunConfig("authorized","mcp-real")?.revision,1);
 } finally {reopened.close();}
 const readonly=new McpServer({name:"native-b1-ro",version:"1.0.0"});
 registerCodexAgentTools(readonly,context(true));
 const roclient=new Client({name:"native-b1-ro-client",version:"1.0.0"});
 const [ra,rb]=InMemoryTransport.createLinkedPair();
 await readonly.connect(rb);await roclient.connect(ra);
 try {
  assert.deepEqual((await roclient.listTools()).tools.map(x=>x.name).sort(),
     ["coach_requirement_progress","codex_agent_evidence","codex_agent_observe","codex_agent_quarantine_status","codex_agent_source_diff","codex_agent_status"]);
   const page=await roclient.callTool({name:'coach_requirement_progress',arguments:{workspaceId:'authorized'}});assert.equal(page.isError??false,false);assert.equal((page.structuredContent as any).page.rows[0].title,requirementSpec.title);
   assert.equal(store.requirementProgress('authorized').rows[0].tasks[0].attempts>0,true,'real MCP runner automatically links registered task');
 } finally {await roclient.close();await readonly.close();}
 console.log("COACH006B1_MCP_CLIENT_START_STATUS_EVIDENCE_STOP_AND_RESTART_PASS");
} finally {
 await runner.close();await client.close();await mp.close();
 store.close();rmSync(root,{force:true,recursive:true});
}
