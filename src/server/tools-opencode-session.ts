import type {McpServer} from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod/v4";
import {realpath} from "node:fs/promises";
import {computeRequestHash} from "../operation-registry.js";
import {OpenCodeSessionAdapter,tryAcquireOpenCodeSessionLock} from "../opencode-session-adapter.js";
import type {ServerContext} from "./server-types.js";
import {registerAppTool,textBlock} from "./server-helpers.js";
import {resultOutputSchema} from "./server-types.js";
import {taskReferenceSchema,verifyTask,prepareTaskResults,taskBootstrap} from '../coach-task-contract.js';
import {checkReport} from '../coach-result-contract.js';
import {captureCodexFingerprint} from '../codex-agent-runner.js';

const id=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);

/**
 * Explicitly opt-in, single-session local test surface. It is absent from
 * normal DevSpace servers and cannot address arbitrary OpenCode sessions.
 */
export function registerOpenCodeSessionTestTool(server:McpServer,ctx:ServerContext):void{
  const pinnedSession=process.env.DEVSPACE_OPENCODE_TEST_SESSION_ID;
  const pinnedDirectory=process.env.DEVSPACE_OPENCODE_TEST_DIRECTORY;
  const baseUrl=process.env.DEVSPACE_OPENCODE_TEST_BASE_URL??"http://127.0.0.1:49374";
  if(!pinnedSession||!pinnedDirectory)return;
  const sendingSessions=ctx.opencodeSendingSessions;
  const settlingOperations=ctx.opencodeSettlingOperations;

  registerAppTool(server,"opencode_session_observe",{
    title:"Observe the pinned OpenCode session",
    description:"Read-only observation of the explicitly authorized OpenCode Session. Reports native Session status/messages and, optionally, the exact Operation Registry record. It never sends, interrupts, or changes Session state.",
    inputSchema:{workspaceId:id,sessionId:id,operationId:id.optional()},
    outputSchema:resultOutputSchema({observation:z.unknown(),operation:z.unknown().optional()}),
    _meta:{},annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },async({workspaceId,sessionId,operationId})=>{
    if(sessionId!==pinnedSession)throw new Error("OPENCODE_TEST_SESSION_NOT_AUTHORIZED");
    const workspace=ctx.workspaces.getWorkspace(workspaceId);
    const [actualRoot,authorizedRoot]=await Promise.all([realpath(workspace.root),realpath(pinnedDirectory)]);
    if(actualRoot!==authorizedRoot)throw new Error("OPENCODE_TEST_DIRECTORY_NOT_AUTHORIZED");
    const adapter=await OpenCodeSessionAdapter.authorize({baseUrl,directory:authorizedRoot,sessionId:pinnedSession});
    const observation=await adapter.observe();
    let operation;
    if(operationId){
      const candidate=ctx.operations.getOperation(operationId);
     if(candidate&&candidate.workspaceId===workspaceId&&candidate.toolName==="opencode_test_session_send")operation=candidate;
    }
    const operationAssessment=operation?.status==="running"&&!operation.accepted
      ?"UNCERTAIN_NO_NATIVE_ACCEPTANCE_CREDENTIAL_DO_NOT_RESEND"
      :operation?.status==="running"&&["idle","failed"].includes(observation.status)
      ?"RUNNING_REGISTRY_WITH_NATIVE_TERMINAL_SESSION"
      :operation?.status==="running"&&observation.freshnessMs>60_000
        ?"RUNNING_REGISTRY_WITH_STALE_NATIVE_ACTIVITY"
        :operation?.status==="running"?"RUNNING_REGISTRY_WITH_RECENT_NATIVE_ACTIVITY":operation?"REGISTRY_TERMINAL_OR_UNKNOWN":"NOT_REQUESTED_OR_NOT_AUTHORIZED";
    const text=`Pinned OpenCode Session ${sessionId}: native status=${observation.status}; last activity=${observation.lastActivityAt===null?"unknown":new Date(observation.lastActivityAt).toISOString()}; persisted operation phase=${operation?.phase??"not requested"}; read-only assessment=${operationAssessment}.`;
    return {content:[textBlock(text)],_meta:{tool:"opencode_session_observe"},structuredContent:{result:text,observation,...(operation?{operation,persistedPhase:operation.phase,operationAssessment}:{})}};
  });

  if(ctx.config.readOnly)return;
  registerAppTool(server,"opencode_test_session_send",{
    title:"Send one turn to the explicitly authorized OpenCode test session",
     description:"Local opt-in single-session tool. Pins one Session ID, canonical directory and loopback service. For requirement work, supply a verified frozen task and stageId: launches link exact registered task ownership and freeze native completion/report/workspace evidence for the existing independent test and review gates. Without task this is communication only and never advances requirement progress. ACCEPTED is not RUNNING or approval. Reconcile uncertain operations, never resend or overlap turns. Does not create/select sessions or autonomously wake ChatGPT.",
     inputSchema:{workspaceId:id,sessionId:id,operationId:id,text:z.string().min(1).max(20_000),task:taskReferenceSchema.optional(),stageId:id.default('opencode')},
     outputSchema:resultOutputSchema({sessionId:z.string(),userMessageId:z.string(),model:z.unknown(),receipt:z.literal("ACCEPTED").or(z.literal("COMPLETED")),assistantMessageId:z.string().optional(),assistant:z.unknown().optional()}),
    _meta:{},annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
   },async({workspaceId,sessionId,operationId,text,task,stageId})=>{
     if(ctx.config.readOnly)throw new Error('OPENCODE_SEND_READ_ONLY');
    if(sessionId!==pinnedSession)throw new Error("OPENCODE_TEST_SESSION_NOT_AUTHORIZED");
    if(!text.trim())throw new Error("OPENCODE_PROMPT_EMPTY");
    const workspace=ctx.workspaces.getWorkspace(workspaceId);
    const [actualRoot,authorizedRoot]=await Promise.all([realpath(workspace.root),realpath(pinnedDirectory)]);
    if(actualRoot!==authorizedRoot)throw new Error("OPENCODE_TEST_DIRECTORY_NOT_AUTHORIZED");
    const adapter=await OpenCodeSessionAdapter.authorize({baseUrl,directory:authorizedRoot,sessionId:pinnedSession});
    const identity=await adapter.readSession();
     const requestHash=computeRequestHash("opencode_test_session_send",{workspaceId,sessionId,operationId,text,...(task?{task,stageId}:{})});
    const existing=ctx.operations.getOperation(operationId);
    if(existing){
      if(existing.requestHash!==requestHash)throw new Error("OPENCODE_OPERATION_ID_PAYLOAD_MISMATCH");
      if(existing.status==="succeeded")return existing.result as {content:ReturnType<typeof textBlock>[];structuredContent?:Record<string,unknown>};
       if(existing.status==="running"){
          const accepted=existing.accepted as {userMessageId?:string;model?:unknown}|undefined;
           if(accepted?.userMessageId){
             // Reconcile the crash gap between the durable Registry receipt and
             // the task journal without requiring a service restart or new POST.
             if(task)ctx.coachReviewEvents.acceptOpenCodeTask(workspaceId,operationId,accepted.userMessageId);
             void settleOnce(ctx,adapter,operationId,pinnedSession,accepted.userMessageId,accepted.model??identity.model,settlingOperations,()=>ctx.opencodeRecoveryAbort.signal.aborted);
             return acceptedOutput(pinnedSession,{id:accepted.userMessageId},accepted.model??identity.model);
           }
         throw new Error("OPENCODE_OPERATION_UNCERTAIN_DO_NOT_RESEND");
       }
      throw new Error("OPENCODE_OPERATION_PREVIOUS_FAILURE_REQUIRES_RECONCILIATION");
    }
       const releaseSendLock=tryAcquireOpenCodeSessionLock(sendingSessions,pinnedSession);
       if(!releaseSendLock)throw new Error("OPENCODE_SESSION_SEND_BUSY_DO_NOT_SEND");
       let postStarted=false;
       try{
       // Hold the per-session lock across all awaits through POST and durable receipt.
        const preflightIdentity=await adapter.readSession();
        if(task&&(!preflightIdentity.model?.providerID||!preflightIdentity.model.id||!preflightIdentity.agent))
          throw new Error('OPENCODE_TASK_SELECT_AGENT_AND_MODEL_BEFORE_SEND');
        await adapter.assertSessionIdle();
        // A native idle snapshot does not clear an uncertain previous POST.
        if(ctx.operations.findOperationsByTool('opencode_test_session_send').some(r=>r.status==='running'&&
          ((r.accepted as {sessionId?:string}|undefined)?.sessionId===sessionId||r.workspaceId===workspaceId)))
          throw new Error('OPENCODE_PREVIOUS_OPERATION_UNSETTLED_DO_NOT_SEND');
        if(task){verifyTask(workspace.root,workspaceId,task);prepareTaskResults(workspace.root,task);}
        const start=ctx.operations.recordStart(operationId,{workspaceId,toolName:"opencode_test_session_send",requestHash});
      // Defend against concurrent calls even though normal MCP clients serialize
      // one tool call at a time. Never proceed on any non-new registry outcome.
        if(start.status!=="new")throw new Error("OPENCODE_OPERATION_STATE_CHANGED_DO_NOT_RESEND");
        if(task)ctx.coachReviewEvents.beginOpenCodeTask({workspaceId,operationId,sessionId,directory:authorizedRoot,task,stageId,requestHash});
       if(!ctx.operations.recordPostStarted(operationId))throw new Error("OPENCODE_OPERATION_STATE_CHANGED_BEFORE_POST");
         postStarted=true;
         const accepted=await adapter.prompt(task?taskBootstrap(task,operationId,stageId,text):text) as {id?:string};
       if(!accepted?.id)throw new Error("OPENCODE_PROMPT_ACCEPTED_WITHOUT_MESSAGE_ID_UNCERTAIN");
        const acceptedRecord={workspaceId,directory:authorizedRoot,sessionId:pinnedSession,userMessageId:accepted.id,model:preflightIdentity.model};
         if(!ctx.operations.recordAccepted(operationId,acceptedRecord))throw new Error("OPENCODE_ACCEPTANCE_RECEIPT_PERSISTENCE_UNCERTAIN");
         if(task)ctx.coachReviewEvents.acceptOpenCodeTask(workspaceId,operationId,accepted.id);
         void settleOnce(ctx,adapter,operationId,pinnedSession,accepted.id,preflightIdentity.model,settlingOperations,()=>ctx.opencodeRecoveryAbort.signal.aborted);
         return acceptedOutput(pinnedSession,{id:accepted.id},preflightIdentity.model);
     }catch(error){
       const current=ctx.operations.getOperation(operationId);
        // Once POST begins, transport/API failure cannot prove non-delivery.
        // Preserve the durable running record so retries fail closed.
        const definitelyRejected=error instanceof Error&&error.message.startsWith("OPENCODE_PROMPT_REJECTED_HTTP_");
       if((!postStarted||definitelyRejected)&&current?.status==="running"&&!current.accepted)ctx.operations.recordFailure(operationId,error);
       throw error;
      }finally{releaseSendLock();}
  });
}

/** Service-lifecycle recovery: invoked once by createServer, not per MCP connection. */
export function startOpenCodeSessionRecovery(ctx:ServerContext):()=>void{
  if(ctx.config.readOnly)return()=>{};
  const sessionId=process.env.DEVSPACE_OPENCODE_TEST_SESSION_ID;
  const configuredDirectory=process.env.DEVSPACE_OPENCODE_TEST_DIRECTORY;
  const baseUrl=process.env.DEVSPACE_OPENCODE_TEST_BASE_URL??"http://127.0.0.1:49374";
  if(!sessionId||!configuredDirectory)return()=>{};
  let stopped=ctx.opencodeRecoveryAbort.signal.aborted;
  const recovery=(async()=>{
    const canonicalConfigured=await realpath(configuredDirectory);
    for(const record of ctx.operations.findOperationsByTool("opencode_test_session_send")){
      if(stopped)break;
      if(record.toolName!=="opencode_test_session_send"||record.status!=="running"||!record.workspaceId)continue;
      const accepted=record.accepted as {workspaceId?:string;directory?:string;sessionId?:string;userMessageId?:string;model?:unknown}|undefined;
      if(!accepted?.userMessageId||accepted.workspaceId!==record.workspaceId||accepted.sessionId!==sessionId)continue;
      try{
        const workspace=ctx.workspaces.getWorkspace(record.workspaceId);
        const [workspaceRoot,storedRoot]=await Promise.all([realpath(workspace.root),realpath(accepted.directory??"").catch(()=>"")]);
        if(workspaceRoot!==canonicalConfigured||storedRoot!==canonicalConfigured)continue;
        const adapter=await OpenCodeSessionAdapter.authorize({baseUrl,directory:workspaceRoot,sessionId});
        const identity=await adapter.readSession();
        if(identity.id!==accepted.sessionId)continue;
        if(ctx.coachReviewEvents.getOpenCodeTask(record.workspaceId,record.operationId))
          ctx.coachReviewEvents.acceptOpenCodeTask(record.workspaceId,record.operationId,accepted.userMessageId);
        void settleOnce(ctx,adapter,record.operationId,sessionId,accepted.userMessageId,accepted.model,ctx.opencodeSettlingOperations,()=>stopped||ctx.opencodeRecoveryAbort.signal.aborted);
      }catch{/* One malformed/stale workspace must not prevent recovery of other exact acceptances. */}
    }
  })().catch(()=>{/* Keep unverified receipts uncertain; do not retry delivery. */});
  void recovery;
  return()=>{stopped=true;};
}

function acceptedOutput(sessionId:string,accepted:{id:string},model:unknown){
  const result=`OpenCode accepted the turn as ${accepted.id}; use opencode_session_observe with this operationId to track completion.`;
  return {content:[textBlock(result)],structuredContent:{result,sessionId,userMessageId:accepted.id,model,receipt:"ACCEPTED" as const}};
}

async function settleOnce(ctx:ServerContext,adapter:OpenCodeSessionAdapter,operationId:string,sessionId:string,userMessageId:string,model:unknown,settling:Set<string>,isStopped=()=>false):Promise<void>{
  if(settling.has(operationId))return;
  settling.add(operationId);
  try{await settleAccepted(ctx,adapter,operationId,sessionId,userMessageId,model,isStopped);}
  catch{/* Corrupt durable state must fail closed, not reject an unawaited worker and crash the service. */}
  finally{settling.delete(operationId);}
}

async function settleAccepted(ctx:ServerContext,adapter:OpenCodeSessionAdapter,operationId:string,sessionId:string,userMessageId:string,model:unknown,isStopped=()=>false):Promise<void>{
  const deadline=Date.now()+30*60_000;
  while(Date.now()<deadline&&!isStopped()){
    try{
      const inspection=await adapter.inspectTurn(userMessageId);
      if(isStopped())return;
       const operation=ctx.operations.getOperation(operationId);
       const workspaceId=operation?.workspaceId;
       const native=workspaceId?ctx.coachReviewEvents.getOpenCodeTask(workspaceId,operationId):null;
       if(inspection.status==="pending"){
         if(native&&inspection.running)ctx.coachReviewEvents.markOpenCodeTaskRunning(workspaceId!,operationId,userMessageId);
         await new Promise(resolve=>setTimeout(resolve,1000));continue;
       }
       if(inspection.status==="ambiguous"){
         if(native)ctx.coachReviewEvents.markOpenCodeTaskUncertain(workspaceId!,operationId);
         return;
       }
       if(inspection.status==="failed"){
         if(native)ctx.coachReviewEvents.finishOpenCodeTask(workspaceId!,operationId,userMessageId,'FAILED');
         ctx.operations.recordTurnFailure(operationId,userMessageId,{code:"OPENCODE_TURN_FAILED",assistant:inspection.assistant});return;
       }
        let assistant=inspection.assistant;
       let reviewEvidence;
       if(native){
         const nativeModel=assistant.model as {providerID?:string;id?:string;variant?:string}|undefined;
         const acceptedModel=model as typeof nativeModel;
         if(!nativeModel||!acceptedModel||nativeModel.providerID!==acceptedModel.providerID||nativeModel.id!==acceptedModel.id||nativeModel.variant!==acceptedModel.variant)
           throw new Error('OPENCODE_TASK_MODEL_MISMATCH');
         const workspace=ctx.workspaces.getWorkspace(workspaceId!);
         if(await realpath(workspace.root)!==native.binding.directory||native.binding.sessionId!==sessionId||native.user_message_id!==userMessageId)
           throw new Error('OPENCODE_TASK_SETTLEMENT_SCOPE');
          if(native.event_id){
            // Evidence may have committed immediately before a process stopped,
            // while Registry success did not. Never recapture a later workspace.
            const frozen=ctx.coachReviewEvents.getEvidenceByEvent(workspaceId!,native.event_id) as Record<string,unknown>|undefined;
            if(!frozen||frozen.assistantMessageId!==assistant.id||frozen.sourceRoot!==native.binding.directory)
              throw new Error('OPENCODE_TASK_FROZEN_EVIDENCE_MISMATCH');
            reviewEvidence=ctx.coachReviewEvents.recordOpenCodeCompletion(workspaceId!,operationId,userMessageId,frozen);
            assistant=frozen.assistant as Record<string,unknown>;
          }else{
          const before=await captureCodexFingerprint(workspace.root);
         const report=checkReport(workspace.root,native.binding.task,operationId,native.binding.stageId);
          const fingerprint=await captureCodexFingerprint(workspace.root);
          if(isStopped())return;
         if(before.sha!==fingerprint.sha)throw new Error('OPENCODE_TASK_WORKSPACE_CHANGED_DURING_CAPTURE');
          reviewEvidence=ctx.coachReviewEvents.recordOpenCodeCompletion(workspaceId!,operationId,userMessageId,{
           source:'opencode',workspaceId,operationId,sourceRoot:native.binding.directory,sessionId,userMessageId,
           assistantMessageId:String(assistant.id),model,assistant,task:native.binding.task,stageId:native.binding.stageId,
           requestHash:native.binding.requestHash,finalFingerprint:fingerprint.sha,report,
          });
          }
       }
       const result={content:[textBlock(`OpenCode turn completed in authorized Session ${sessionId}; completion is not review approval.`)],structuredContent:{result:"OpenCode test Session turn",sessionId,userMessageId,assistantMessageId:String(assistant.id),model,assistant,receipt:"COMPLETED",...(reviewEvidence?{reviewEvidence}:{})}};
      ctx.operations.recordTurnSuccess(operationId,userMessageId,result);
      return;
     }catch{
       if(isStopped())return;
       const record=ctx.operations.getOperation(operationId);
       if(record?.workspaceId)ctx.coachReviewEvents.markOpenCodeTaskUncertain(record.workspaceId,operationId);
      // A temporary API/network failure is not a terminal turn result. Keep
      // checking within the fixed recovery window; never resend the prompt.
      await new Promise(resolve=>setTimeout(resolve,2000));
    }
  }
  // Keep ACCEPTED durable. Expiration is uncertainty, never evidence of failure.
  if(isStopped())return;
  const record=ctx.operations.getOperation(operationId);
  if(record?.workspaceId)ctx.coachReviewEvents.markOpenCodeTaskUncertain(record.workspaceId,operationId);
}
