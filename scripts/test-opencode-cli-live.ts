/**
 * Explicit local operator live-backend smoke. NOT a Web GPT/browser reviewer.
 * Creates only an isolated runtime/evidence; never changes production pins.
 * Run once with a frozen plan and --execute-native. Any uncertain POST stops.
 */
import assert from "node:assert/strict";
import {readFileSync,writeFileSync,mkdirSync,realpathSync,existsSync} from "node:fs";
import {join,dirname} from "node:path";
import {createHash,randomBytes} from "node:crypto";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {InMemoryTransport} from "@modelcontextprotocol/sdk/inMemory.js";
import {createServer,createMcpServer} from "../src/server.js";
import {loadConfig} from "../src/config.js";
import {OpenCodeSessionAdapter} from "../src/opencode-session-adapter.js";

const args=process.argv.slice(2),index=args.indexOf("--plan");
assert(args.includes("--execute-native")&&index>=0&&args[index+1],
  "Requires --execute-native --plan <frozen local operator plan>");
const planPath=realpathSync(args[index+1]),bytes=readFileSync(planPath),plan=JSON.parse(bytes.toString());
assert.equal(plan.schema,"DEVSPACE_OPENCODE_LIVE_SMOKE_V1");
assert.equal(plan.actor,"local_operator_not_webgpt");
assert.equal(plan.allowNativePrompts,true);
assert.equal(plan.allowBrowserSubmission,false);
assert.equal(plan.allowReviewOrAck,false);
assert.equal(plan.maxNativeTurns,2);
assert(/^ses_[A-Za-z0-9]+$/.test(plan.sessionId));
assert.equal(realpathSync(plan.directory),plan.directory);
assert.equal(plan.model.providerID,"openai");assert.equal(plan.model.id,"gpt-6-luna");
const evidence=dirname(planPath),marker=join(evidence,"started.json");
assert(!existsSync(marker),"Already started: inspect durable operations; NEVER rerun to resend");
writeFileSync(marker,JSON.stringify({at:new Date().toISOString(),planSha256:createHash("sha256").update(bytes).digest("hex")})+"\n",{flag:"wx",mode:0o600});
const save=(name:string,value:unknown)=>writeFileSync(join(evidence,name+".json"),JSON.stringify(value,null,2)+"\n",{mode:0o600});
const config=loadConfig({
  DEVSPACE_CONFIG_DIR:join(evidence,"config"),DEVSPACE_STATE_DIR:join(evidence,"state"),
  DEVSPACE_WORKTREE_ROOT:join(evidence,"worktrees"),DEVSPACE_ALLOWED_ROOTS:plan.directory,
  DEVSPACE_OAUTH_OWNER_TOKEN:randomBytes(32).toString("hex"),DEVSPACE_PUBLIC_BASE_URL:"https://isolated-live-smoke.invalid",
  DEVSPACE_LOG_LEVEL:"silent",DEVSPACE_LOG_REQUESTS:"0",DEVSPACE_LOG_TOOL_CALLS:"0",
  DEVSPACE_TOOL_MODE:"full",DEVSPACE_WIDGETS:"off",DEVSPACE_SKILLS:"false",
});
process.env.DEVSPACE_OPENCODE_TEST_SESSION_ID=plan.sessionId;
process.env.DEVSPACE_OPENCODE_TEST_DIRECTORY=plan.directory;
process.env.DEVSPACE_OPENCODE_TEST_BASE_URL=plan.baseUrl;
let runtime:ReturnType<typeof createServer>|undefined,mcp:ReturnType<typeof createMcpServer>|undefined,client:Client|undefined;
let workspaceId:string|undefined;
const report:Record<string,any>={schema:plan.schema,actor:plan.actor,sessionId:plan.sessionId,directory:plan.directory,
  status:"STARTED",realWebGptAck:false,realBrowserDelivery:false,taskReview:"NOT_RUN_COMMUNICATION_ONLY",nativeTurns:[]};
async function connect(){
  runtime=createServer(config);mcp=createMcpServer(runtime.ctx);
  client=new Client({name:"explicit-local-operator-live-smoke",version:"1"});
  const [a,b]=InMemoryTransport.createLinkedPair();await mcp.connect(b);await client.connect(a);
}
async function disconnect(){
  await client?.close();await mcp?.close();await runtime?.close();client=undefined;mcp=undefined;runtime=undefined;
}
async function call(name:string,input:Record<string,unknown>){
  const result=await client!.callTool({name,arguments:input});
  assert(!result.isError,name+": "+JSON.stringify(result));
  return result.structuredContent as Record<string,any>;
}
async function observe(allowPristine=false){
  const result=await call("opencode_session_observe",{workspaceId,sessionId:plan.sessionId});
  const observation=result.observation;
  assert.equal(observation.sessionId,plan.sessionId);assert.equal(observation.directory,plan.directory);
  assert.equal(observation.agent,plan.agent);
  assert.deepEqual(observation.model,plan.model);
  if(allowPristine&&observation.status==="unknown"&&!observation.latestMessage){
    const adapter=await OpenCodeSessionAdapter.authorize({baseUrl:plan.baseUrl,directory:plan.directory,sessionId:plan.sessionId});
    await adapter.assertSessionIdle();assert.equal((await adapter.messages()).length,0);
    observation.pristineEmptySessionVerified=true; // Do not relabel unknown as idle.
  }else assert.equal(observation.status,"idle","Do not interrupt/overlap a busy or unknown native session");
  return observation;
}
async function complete(operationId:string){
  const deadline=Date.now()+240_000;
  while(Date.now()<deadline){
    // Normal bounded status reconciliation, never another send.
    const operation=runtime!.ctx.operations.getOperation(operationId);
    if(operation?.status==="succeeded"){
      assert(operation.sideEffectApplied);assert.equal(operation.phase,"COMPLETED");
      const queried=await call("query_operation",{operationId});
      save(operationId+"-query",queried);
      const result=(operation.result as any).structuredContent;
      assert.equal(result.sessionId,plan.sessionId);assert.equal(result.receipt,"COMPLETED");
      const assistant=result.assistant;
      const text=(assistant.content??[]).filter((p:any)=>p.type==="text").map((p:any)=>p.text).join("\n");
      const tools=(assistant.content??[]).filter((p:any)=>p.type==="tool");
      assert.equal(tools.length,0,"Communication-only smoke must not invoke tools");
      const receipt={operationId,sessionId:result.sessionId,userMessageId:result.userMessageId,
        assistantMessageId:result.assistantMessageId,model:result.model,text,phase:operation.phase,
        sideEffectApplied:operation.sideEffectApplied,toolCalls:tools.length};
      save(operationId+"-receipt",receipt);return receipt;
    }
    if(operation?.status==="failed")throw Error("Native operation failed; reconcile, never resend: "+operationId);
    await new Promise(resolve=>setTimeout(resolve,1500));
  }
  throw Error("UNCERTAIN_NATIVE_OUTCOME_DO_NOT_RESEND: "+operationId);
}
try{
  await connect();
  const info=await call("devspace_info",{});
  save("discovery",info);
  assert.equal(info.nativeSession.target.sessionId,plan.sessionId);
  assert.equal(info.nativeSession.target.directory,plan.directory);
  assert(info.nativeSession.sendInputSchema.properties.delivery);
  assert(info.nativeSession.sendInputSchema.properties.parentOperationId);
  const opened=await call("open_workspace",{path:plan.directory,mode:"checkout"});
  workspaceId=opened.workspace?.id??opened.workspaceId;
  assert(workspaceId,"Missing isolated exact-directory workspace");report.workspaceId=workspaceId;
  save("workspace",{workspaceId,directory:plan.directory,scope:"isolated runtime only; production workspace untouched"});
  save("native-before",await observe(true));
  const first=plan.operationPrefix+"-one",second=plan.operationPrefix+"-two";
  const prompt="This is an explicitly user-authorized local-operator OpenCode backend communication smoke, NOT Web GPT. "+
    "Do not run tools, read/write files, delegate, change settings, or call MCP. No task/review/browser approval is requested. "+
    "Remember the probe token "+plan.probeToken+" in this Session. Reply with exactly: NATIVE_SMOKE_OK "+plan.probeToken;
  const input={workspaceId,sessionId:plan.sessionId,operationId:first,text:prompt};
  save("first-accepted",await call("opencode_test_session_send",input));
  // Exercise real runtime restart after durable acceptance, not a mock response.
  const accepted=runtime!.ctx.operations.getOperation(first);
  assert((accepted?.accepted as any)?.userMessageId);save("before-restart",{phase:accepted!.phase,accepted:accepted!.accepted});
  await disconnect();await connect();
  report.isolatedRuntimeRestarted=true;
  const receipt1=await complete(first);report.nativeTurns.push(receipt1);
  assert.equal(receipt1.text.trim(),"NATIVE_SMOKE_OK "+plan.probeToken);
  // Exact replay only: a succeeded operation must return the persisted result.
  const beforeReplay=await runtime!.ctx.workspaces.getWorkspace(workspaceId!);
  assert.equal(beforeReplay.root,plan.directory);
  const replay=await call("opencode_test_session_send",input);
  assert.equal(replay.userMessageId,receipt1.userMessageId);save("first-replay",replay);
  save("native-between",await observe());
  await call("opencode_test_session_send",{workspaceId,sessionId:plan.sessionId,operationId:second,
    text:"Second local-operator communication-only smoke. Do not use tools or files. Without receiving the probe token again, "+
      "recall it from my previous message in this Session. Reply with exactly: NATIVE_CONTEXT_OK followed by one space and that token."});
  const receipt2=await complete(second);report.nativeTurns.push(receipt2);
  assert.equal(receipt2.text.trim(),"NATIVE_CONTEXT_OK "+plan.probeToken);
  save("native-after",await observe());
  assert.equal(runtime!.ctx.coachReviewEvents.getEvidence(workspaceId!,first),undefined);
  report.status="LIVE_NATIVE_COMMUNICATION_PASS_BROWSER_REVIEW_NOT_TESTED";
}catch(error){
  report.status="INCOMPLETE_DO_NOT_RESEND";report.error=String(error);process.exitCode=1;
}finally{
  save("completion",report);await disconnect();
  console.log(JSON.stringify({status:report.status,evidence,turns:report.nativeTurns.length,error:report.error}));
}
