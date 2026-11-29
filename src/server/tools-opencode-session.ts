import type {McpServer} from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod/v4";
import {realpath} from "node:fs/promises";
import {computeRequestHash,canonicalizeJson} from "../operation-registry.js";
import {OpenCodeSessionAdapter,matchesOpenCodeModel,matchesOpenCodeSessionSelection,tryAcquireOpenCodeSessionLock} from "../opencode-session-adapter.js";
import type {ServerContext} from "./server-types.js";
import {registerAppTool,textBlock} from "./server-helpers.js";
import {resultOutputSchema} from "./server-types.js";
import {verifyTask,prepareTaskResults,taskBootstrap,taskReferenceSchema} from '../coach-task-contract.js';
import {deliverySchema} from '../coach-delivery-route.js';
import {channelIdSchema} from '../coach-notification-channels.js';
import {isPathInsideRoot} from '../roots.js';
import {configuredOpenCodeTarget,openCodeSendInput} from '../opencode-session-contract.js';
import {checkReport} from '../coach-result-contract.js';
import {captureCodexFingerprint,assertCodexFingerprintCapacity} from '../codex-agent-runner.js';
import {handoffId} from '../coach-work-handoffs.js';

const id=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
export const managedOpenCodeEnabled=()=>process.env.DEVSPACE_OPENCODE_TASK_SESSIONS==="true";

/** Explicitly enabled task workflow; no legacy global pin is repointed. */
export function registerManagedOpenCodeTools(server:McpServer,ctx:ServerContext):void{
  if(!managedOpenCodeEnabled())return;
  registerAppTool(server,"opencode_work_context",{
    title:"Read existing OpenCode work and its handover package",
    description:"Read-only existing managed work in an exact open execution workspace. Reuse original Session and task, never redispatch accepted operations. A handover package is local operator consent, NOT platform chat identity, completion ACK or review approval.",
    inputSchema:{workspaceId:id,sessionId:id.optional()},outputSchema:resultOutputSchema({works:z.unknown()}),
    _meta:{},annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },async({workspaceId,sessionId})=>{
    const workspace=ctx.workspaces.getWorkspace(workspaceId),root=await realpath(workspace.root);
    await assertManagedDirectory(ctx,root);
    const works=ctx.coachReviewEvents.openCodeWorks([workspaceId]).filter(w=>w.workspaceId===workspaceId&&w.directory===root&&(!sessionId||w.sessionId===sessionId))
      .map(w=>({...w,handoff:ctx.coachReviewEvents.workHandoff(workspaceId,w.sessionId!)}));
    return {content:[textBlock("Existing work only. Read its full TASK and current operation receipts; do not launch a duplicate task.")],structuredContent:{result:"ok",works}};
  });
  if(!ctx.config.readOnly)registerAppTool(server,"opencode_work_resume",{
    title:"Confirm receipt of an explicitly authorized work handover",
    description:"After reading opencode_work_context and the full frozen TASK, confirm the exact handover package SHA. Enables its user-selected notification destination without sending any native instruction, ACK or review. This is an OAuth operator workflow receipt, not verified ChatGPT conversation ownership.",
    inputSchema:{workspaceId:id,sessionId:id,handoffId,packetSha256:z.string().regex(/^[a-f0-9]{64}$/)},
    outputSchema:resultOutputSchema({handoff:z.unknown()}),_meta:{},
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },async({workspaceId,sessionId,handoffId,packetSha256})=>{
    const workspace=ctx.workspaces.getWorkspace(workspaceId);
    const binding=ctx.coachReviewEvents.managedOpenCodeSessionById(workspaceId,sessionId);
    if(!binding||binding.state!=="READY"||await realpath(workspace.root)!==binding.binding.directory)throw Error("WORK_SCOPE_FORBIDDEN");
    await assertManagedDirectory(ctx,binding.binding.directory);
    const handoff=ctx.coachReviewEvents.confirmWorkHandoff(workspaceId,sessionId,handoffId,packetSha256);
    if(!handoff)throw Error("WORK_HANDOFF_UNAVAILABLE");
    return {content:[textBlock("Work handover receipt confirmed; no native prompt sent and no completion/review approved.")],structuredContent:{result:"ok",handoff}};
  });
  registerAppTool(server,"opencode_task_channels",{
    title:"List explicitly authorized notification channels for one workspace",
    description:"Read-only discovery of active paired-extension channels for the exact open workspace. No automatic selection by recency, binding, renewal or owner authority. Match the intended exact ChatGPT URL, then call opencode_task_delivery with workspaceId and channelId. Multiple matching channels are ambiguity: stop and ask the user.",
    inputSchema:{workspaceId:id},outputSchema:resultOutputSchema({channels:z.unknown()}),
    _meta:{},annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },async({workspaceId})=>{
    ctx.workspaces.getWorkspace(workspaceId);
    return {content:[textBlock("Existing notification channels only; no authority created.")],
      structuredContent:{result:"ok",channels:ctx.coachReviewEvents.notificationChannels(workspaceId)}};
  });
  registerAppTool(server,"opencode_task_delivery",{
    title:"Inspect one existing OpenCode notification destination",
    description:"Read the active paired-extension notification grant for the explicitly selected delivery workspace and optional exact channelId. With channelId returns a versioned independent notification channel; without it reads only the legacy workspace grant, never selects a channel. Returns exact chat/tab, expiry and delivery reference, never bearer credentials. Does not bind/rebind, grant owner identity, create consent, or select by recency. Compare the exact chat URL before dispatch.",
    inputSchema:{workspaceId:id,channelId:channelIdSchema.optional()},outputSchema:resultOutputSchema({destination:z.unknown()}),
    _meta:{},annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },async({workspaceId,channelId})=>{
    ctx.workspaces.getWorkspace(workspaceId);
    return {content:[textBlock("Existing exact notification destination; no authority created.")],
      structuredContent:{result:"ok",destination:ctx.coachReviewEvents.notificationDelivery(workspaceId,channelId)}};
  });
  registerAppTool(server,"opencode_task_session_status",{
    title:"Inspect the durable OpenCode task Session binding",
    description:"Read-only recovery by exact workspace and create operation ID, including a lost native-create reply. Reports the persisted binding/acceptance and current delivery validity; never creates, adopts or sends to a Session, renews consent, or selects a recent chat. A missing accepted ID is uncertainty, not permission to retry with a new operation ID.",
    inputSchema:{workspaceId:id,operationId:id},outputSchema:resultOutputSchema({binding:z.unknown()}),
    _meta:{},annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },async({workspaceId,operationId})=>{
    const workspace=ctx.workspaces.getWorkspace(workspaceId);
    const row=ctx.coachReviewEvents.getManagedOpenCodeSession(workspaceId,operationId);
    if(!row)throw Error("OPENCODE_TASK_SESSION_BINDING_NOT_FOUND");
    if(await realpath(workspace.root)!==row.binding.directory)throw Error("OPENCODE_TASK_SESSION_BINDING_SCOPE");
    await assertManagedDirectory(ctx,row.binding.directory);
    const operation=ctx.operations.getOperation(operationId);
    if(!operation||operation.workspaceId!==workspaceId||operation.toolName!=="opencode_task_session_create"||
      operation.requestHash!==row.binding.requestHash)throw Error("OPENCODE_TASK_SESSION_REGISTRY_SCOPE");
    const accepted=operation.accepted as {workspaceId?:string;directory?:string;sessionId?:string}|undefined;
    const acceptedSessionId=accepted?.workspaceId===workspaceId&&accepted.directory===row.binding.directory&&
      /^ses_[A-Za-z0-9]+$/.test(accepted.sessionId??"")?accepted.sessionId:null;
    if(row.session_id&&acceptedSessionId&&row.session_id!==acceptedSessionId)throw Error("OPENCODE_SESSION_ACCEPTANCE_SCOPE");
    let deliveryValid=false,currentDelivery;
    try{
      currentDelivery=row.session_id?ctx.coachReviewEvents.effectiveOpenCodeDelivery(workspaceId,row.session_id,row.binding.delivery):row.binding.delivery;
      ctx.coachReviewEvents.assertDeliveryRoute(currentDelivery!);deliveryValid=true;
    }catch{/* Report only; never restore expired grants or unconfirmed handovers. */}
    const recovery=row.state==="READY"&&operation.status==="succeeded"?"BOUND_DO_NOT_CREATE_ANOTHER_SESSION":
      acceptedSessionId?"REPLAY_EXACT_CREATE_TO_RECONCILE":
      operation.status==="failed"?"FAILED_BEFORE_CREATE_REQUIRES_OPERATOR_RECONCILIATION":"UNCERTAIN_DO_NOT_CREATE_OR_ADOPT";
    return {content:[textBlock("Persisted task Session status only; no native request or consent change.")],
      structuredContent:{result:"ok",binding:{
        ...row.binding,sessionId:row.session_id,acceptedSessionId,state:row.state,
         registryStatus:operation.status,registryPhase:operation.phase,deliveryValid,recovery,
         currentDelivery:currentDelivery??null,handoff:row.session_id?ctx.coachReviewEvents.workHandoff(workspaceId,row.session_id)??null:null,
        ownerIdentityVerified:false,tuiVisibility:"NOT_VERIFIED",
      }}};
  });
  if(!ctx.config.readOnly)registerAppTool(server,"opencode_task_session_create",{
    title:"Create and bind an OpenCode task session",
    description:"Create exactly one native root Session for a frozen task in the exact open workspace, bound to an existing paired Chrome review-notification grant. Does NOT send the developer prompt or open a terminal window. Explicit model/agent required. Duplicate operation IDs never create another Session; uncertain creation must be reconciled, never resent. No arbitrary session adoption, global permission changes or owner impersonation.",
    inputSchema:{workspaceId:id,operationId:id,task:taskReferenceSchema,
      delivery:deliverySchema.safeExtend({source:z.literal("paired_chrome_extension")}),
      title:z.string().min(1).max(200),agent:id,
      model:z.object({providerID:id,id:id,variant:id.optional()}).strict()},
    outputSchema:resultOutputSchema({session:z.unknown()}),
    _meta:{},annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },async(input)=>{
    const {workspaceId,operationId,task,delivery,title,agent,model}=input;
    const workspace=ctx.workspaces.getWorkspace(workspaceId),directory=await realpath(workspace.root);
    await assertManagedDirectory(ctx,directory);
    const baseUrl=configuredOpenCodeTarget().baseUrl;
    const requestHash=computeRequestHash("opencode_task_session_create",{...input,directory,baseUrl});
    const complete=async(sessionId:string)=>{
      const binding=ctx.coachReviewEvents.getManagedOpenCodeSession(workspaceId,operationId);
      if(!binding||binding.binding.requestHash!==requestHash)throw Error("OPENCODE_SESSION_BINDING_SCOPE");
      const adapter=await OpenCodeSessionAdapter.authorize({baseUrl,directory,sessionId});
      const identity=await adapter.readSession();
      if(!matchesOpenCodeSessionSelection(identity,{agent,model}))throw Error("OPENCODE_SESSION_SELECTION_MISMATCH");
      ctx.coachReviewEvents.assertDeliveryRoute(delivery);verifyTask(directory,workspaceId,task);
      ctx.coachReviewEvents.acceptManagedOpenCodeSession(workspaceId,operationId,sessionId,true);
      const result={content:[textBlock("OpenCode task Session created and bound; no developer prompt sent. TUI visibility NOT_VERIFIED.")],
        structuredContent:{result:"READY",session:{sessionId,workspaceId,directory,task,delivery,agent,model,tuiVisibility:"NOT_VERIFIED"}}};
      ctx.operations.recordSuccess(operationId,result);
      return result;
    };
    const old=ctx.operations.getOperation(operationId);
    if(old){
      if(old.requestHash!==requestHash)throw Error("OPENCODE_OPERATION_ID_PAYLOAD_MISMATCH");
      if(old.status==="succeeded")return old.result as any;
      const accepted=old.accepted as {sessionId?:string;workspaceId?:string;directory?:string}|undefined;
      if(old.status==="running"&&accepted?.sessionId&&accepted.workspaceId===workspaceId&&accepted.directory===directory)
        return complete(accepted.sessionId);
      throw Error("OPENCODE_SESSION_CREATION_UNCERTAIN_DO_NOT_RESEND");
    }
    verifyTask(directory,workspaceId,task);assertCodexFingerprintCapacity(directory);
    ctx.coachReviewEvents.assertDeliveryRoute(delivery);
    if(ctx.coachReviewEvents.managedOpenCodeSessionByTask(workspaceId,task))
      throw Error("OPENCODE_TASK_ALREADY_HAS_SESSION_BINDING_USE_ORIGINAL_CREATE_OPERATION");
    const started=ctx.operations.recordStart(operationId,{workspaceId,toolName:"opencode_task_session_create",requestHash});
    if(started.status!=="new")throw Error("OPENCODE_SESSION_CREATION_STATE_CHANGED");
    let postStarted=false;
    try{
      ctx.coachReviewEvents.beginManagedOpenCodeSession({workspaceId,operationId,directory,baseUrl,requestHash,task,delivery,agent,model});
      if(!ctx.operations.recordPostStarted(operationId))throw Error("OPENCODE_SESSION_CREATION_STATE_CHANGED");
      // No automatic retry after this point, including lost API replies.
      postStarted=true;
      const session=await OpenCodeSessionAdapter.createTaskSession({baseUrl,directory,title,agent,model});
      if(!session?.id||!/^ses_[A-Za-z0-9]+$/.test(session.id))throw Error("OPENCODE_SESSION_CREATION_MISSING_ID");
      if(!ctx.operations.recordAccepted(operationId,{workspaceId,directory,sessionId:session.id}))throw Error("OPENCODE_SESSION_RECEIPT_PERSISTENCE_UNCERTAIN");
      ctx.coachReviewEvents.acceptManagedOpenCodeSession(workspaceId,operationId,session.id);
      return await complete(session.id);
    }catch(error){
      if(postStarted)ctx.coachReviewEvents.markManagedOpenCodeSessionUncertain(workspaceId,operationId);
      else ctx.operations.recordFailure(operationId,error);
      throw error;
    }
  });
  registerOpenCodeSessionTestTool(server,ctx,true);
}

async function assertManagedDirectory(ctx:ServerContext,directory:string){
  const roots=await Promise.all(ctx.config.allowedRoots.map(root=>realpath(root)));
  if(!roots.some(root=>isPathInsideRoot(directory,root)))throw Error("OPENCODE_TASK_DIRECTORY_NOT_ALLOWED");
}

/**
 * Explicitly opt-in, single-session local test surface. It is absent from
 * normal DevSpace servers and cannot address arbitrary OpenCode sessions.
 */
export function registerOpenCodeSessionTestTool(server:McpServer,ctx:ServerContext,managed=false):void{
  const {sessionId:pinnedSession,directory:pinnedDirectory,baseUrl}=configuredOpenCodeTarget();
  if(!managed&&(!pinnedSession||!pinnedDirectory))return;
  const sendTool=managed?"opencode_task_send":"opencode_test_session_send";
  const observeTool=managed?"opencode_task_session_observe":"opencode_session_observe";
  const target=async(workspaceId:string,sessionId:string)=>{
    if(managed){
      const row=ctx.coachReviewEvents.managedOpenCodeSessionById(workspaceId,sessionId);
      if(!row||row.state!=="READY"||row.binding.baseUrl!==baseUrl)throw Error("OPENCODE_TASK_SESSION_NOT_BOUND");
      await assertManagedDirectory(ctx,row.binding.directory);
      return row.binding;
    }
    if(sessionId!==pinnedSession)throw Error("OPENCODE_TEST_SESSION_NOT_AUTHORIZED");
    return {directory:pinnedDirectory!,task:undefined,delivery:undefined,model:undefined,agent:undefined};
  };
  const sendingSessions=ctx.opencodeSendingSessions;
  const settlingOperations=ctx.opencodeSettlingOperations;

  registerAppTool(server,observeTool,{
    title:managed?"Observe the bound OpenCode task Session":"Observe the pinned OpenCode session",
    description:"Read-only observation of the explicitly authorized OpenCode Session. Reports native Session status/messages and, optionally, the exact Operation Registry record. It never sends, interrupts, or changes Session state.",
    inputSchema:{workspaceId:id,sessionId:id,operationId:id.optional()},
     outputSchema:resultOutputSchema({observation:z.unknown(),operation:z.unknown().optional(),settlement:z.unknown().optional()}),
    _meta:{},annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },async({workspaceId,sessionId,operationId})=>{
    const binding=await target(workspaceId,sessionId);
    const workspace=ctx.workspaces.getWorkspace(workspaceId);
    const [actualRoot,authorizedRoot]=await Promise.all([realpath(workspace.root),realpath(binding.directory)]);
    if(actualRoot!==authorizedRoot)throw new Error("OPENCODE_TEST_DIRECTORY_NOT_AUTHORIZED");
    const adapter=await OpenCodeSessionAdapter.authorize({baseUrl,directory:authorizedRoot,sessionId});
    const observation=await adapter.observe();
    let operation;
    if(operationId){
      const candidate=ctx.operations.getOperation(operationId);
     if(candidate&&candidate.workspaceId===workspaceId&&candidate.toolName===sendTool&&
       (!managed||ctx.coachReviewEvents.getOpenCodeTask(workspaceId,operationId)?.binding.sessionId===sessionId))operation=candidate;
    }
    const operationAssessment=operation?.status==="running"&&!operation.accepted
      ?"UNCERTAIN_NO_NATIVE_ACCEPTANCE_CREDENTIAL_DO_NOT_RESEND"
      :operation?.status==="running"&&["idle","failed"].includes(observation.status)
      ?"RUNNING_REGISTRY_WITH_NATIVE_TERMINAL_SESSION"
      :operation?.status==="running"&&observation.freshnessMs>60_000
        ?"RUNNING_REGISTRY_WITH_STALE_NATIVE_ACTIVITY"
        :operation?.status==="running"?"RUNNING_REGISTRY_WITH_RECENT_NATIVE_ACTIVITY":operation?"REGISTRY_TERMINAL_OR_UNKNOWN":"NOT_REQUESTED_OR_NOT_AUTHORIZED";
     let settlement;
     const accepted=operation?.accepted as {userMessageId?:string}|undefined;
     if(operation?.status==="running"&&accepted?.userMessageId){
       try{
         const turn=await adapter.inspectTurn(accepted.userMessageId);
         const native=ctx.coachReviewEvents.getOpenCodeTask(workspaceId,operationId!);
          settlement={nativeTurn:turn.status,taskState:native?.state??null,eventId:native?.event_id??null,
            ...(native?.settlementDiagnostic?{diagnostic:native.settlementDiagnostic}:{}),
           assessment:turn.status==="completed"&&!native?.event_id?"NATIVE_COMPLETED_EVIDENCE_NOT_FROZEN":
             turn.status==="ambiguous"?"TURN_ASSOCIATION_AMBIGUOUS_DO_NOT_RESEND":"AWAITING_SETTLEMENT",
           ...(turn.status==="completed"?{assistantMessageId:turn.assistant.id}:{}),
           readOnly:true};
       }catch(error){
         settlement={assessment:"NATIVE_INSPECTION_FAILED",code:settlementErrorCode(error),readOnly:true};
       }
     }
     const text=`Authorized OpenCode Session ${sessionId}: native status=${observation.status}; last activity=${observation.lastActivityAt===null?"unknown":new Date(observation.lastActivityAt).toISOString()}; persisted operation phase=${operation?.phase??"not requested"}; read-only assessment=${operationAssessment}.${settlement?` Settlement: ${settlement.assessment}.`:""}`;
     return {content:[textBlock(text)],_meta:{tool:observeTool},structuredContent:{result:text,observation,...(operation?{operation,persistedPhase:operation.phase,operationAssessment}:{}),...(settlement?{settlement}:{})}};
  });

  if(ctx.config.readOnly)return;
  registerAppTool(server,sendTool,{
    title:managed?"Send one turn to the bound OpenCode task Session":"Send one turn to the explicitly authorized OpenCode test session",
     description:(managed?"Managed task sender. Requires the exact READY binding from opencode_task_session_create and its frozen task/delivery; never uses the legacy global Session pin. ":"Local opt-in single-session tool. Pins one Session ID, canonical directory and loopback service. ")+
       "Supply a frozen task and stageId for requirement work. Optional delivery freezes a previously authorized workspace/nonce and requires task. For verified REWORK use a new operationId plus parentOperationId, preserving exact task/stage/Session/directory/model/agent/delivery and unchanged workspace. Freezes native completion/report/workspace evidence for shared independent test and review gates. Without task this is communication only on the legacy sender. ACCEPTED is not RUNNING or approval. Reconcile uncertain operations; never resend or overlap turns. Does not create/select sessions or autonomously wake ChatGPT.",
      inputSchema:openCodeSendInput,
     outputSchema:resultOutputSchema({sessionId:z.string(),userMessageId:z.string(),model:z.unknown(),receipt:z.literal("ACCEPTED").or(z.literal("COMPLETED")),assistantMessageId:z.string().optional(),assistant:z.unknown().optional()}),
    _meta:{},annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    },async({workspaceId,sessionId,operationId,text,task,stageId,delivery,parentOperationId})=>{
     if(ctx.config.readOnly)throw new Error('OPENCODE_SEND_READ_ONLY');
    const binding=await target(workspaceId,sessionId);
    if(managed&&(canonicalizeJson(binding.task)!==canonicalizeJson(task)||canonicalizeJson(ctx.coachReviewEvents.effectiveOpenCodeDelivery(workspaceId,sessionId,binding.delivery))!==canonicalizeJson(delivery)))
      throw Error("OPENCODE_TASK_SESSION_SCOPE_MISMATCH");
     if(!text.trim())throw new Error("OPENCODE_PROMPT_EMPTY");
     if((delivery||parentOperationId)&&!task)throw new Error("OPENCODE_DELIVERY_FROZEN_TASK_REQUIRED");
    const workspace=ctx.workspaces.getWorkspace(workspaceId);
    const [actualRoot,authorizedRoot]=await Promise.all([realpath(workspace.root),realpath(binding.directory)]);
    if(actualRoot!==authorizedRoot)throw new Error("OPENCODE_TEST_DIRECTORY_NOT_AUTHORIZED");
    const adapter=await OpenCodeSessionAdapter.authorize({baseUrl,directory:authorizedRoot,sessionId});
    const identity=await adapter.readSession();
      const requestHash=computeRequestHash(sendTool,{workspaceId,sessionId,operationId,text,...(task?{task,stageId}:{}),...(delivery?{delivery}:{}),...(parentOperationId?{parentOperationId}:{})});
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
              void settleOnce(ctx,adapter,operationId,sessionId,accepted.userMessageId,accepted.model??identity.model,settlingOperations,()=>ctx.opencodeRecoveryAbort.signal.aborted,Date.now());
              return acceptedOutput(sessionId,{id:accepted.userMessageId},accepted.model??identity.model,observeTool);
           }
         throw new Error("OPENCODE_OPERATION_UNCERTAIN_DO_NOT_RESEND");
       }
      throw new Error("OPENCODE_OPERATION_PREVIOUS_FAILURE_REQUIRES_RECONCILIATION");
    }
       const releaseSendLock=tryAcquireOpenCodeSessionLock(sendingSessions,sessionId);
       if(!releaseSendLock)throw new Error("OPENCODE_SESSION_SEND_BUSY_DO_NOT_SEND");
       let postStarted=false;
       try{
       // Hold the per-session lock across all awaits through POST and durable receipt.
         const preflightIdentity=await adapter.readSession();
         if(managed&&!matchesOpenCodeSessionSelection(preflightIdentity,{agent:binding.agent,model:binding.model}))
           throw Error("OPENCODE_TASK_SESSION_SELECTION_CHANGED");
        if(task&&(!preflightIdentity.model?.providerID||!preflightIdentity.model.id||!preflightIdentity.agent))
          throw new Error('OPENCODE_TASK_SELECT_AGENT_AND_MODEL_BEFORE_SEND');
        await adapter.assertSessionIdle();
        // A native idle snapshot does not clear an uncertain previous POST.
        if(['opencode_test_session_send','opencode_task_send'].flatMap(tool=>ctx.operations.findOperationsByTool(tool)).some(r=>r.status==='running'&&
          ((r.accepted as {sessionId?:string}|undefined)?.sessionId===sessionId||r.workspaceId===workspaceId)))
          throw new Error('OPENCODE_PREVIOUS_OPERATION_UNSETTLED_DO_NOT_SEND');
         if(delivery)ctx.coachReviewEvents.assertDeliveryRoute(delivery);
         if(parentOperationId){
           const review=ctx.coachReviewEvents.getReview(workspaceId,parentOperationId);
           const parent=ctx.coachReviewEvents.getOpenCodeTask(workspaceId,parentOperationId);
           const packet=ctx.coachReviewEvents.getEvidence(workspaceId,parentOperationId) as Record<string,any>|undefined;
           if(parentOperationId===operationId||!parent||parent.state!=="COMPLETED"||!review||review.decision!=="REWORK"||
             !packet||packet.source!=="opencode"||packet.evidenceSha256!==review.evidence_sha256||parent.event_id!==review.event_id)
             throw new Error("OPENCODE_REWORK_PARENT_NOT_VERIFIED");
           if(parent.binding.sessionId!==sessionId||parent.binding.directory!==authorizedRoot||
              canonicalizeJson(parent.binding.task)!==canonicalizeJson(task)||parent.binding.stageId!==stageId||
               canonicalizeJson(ctx.coachReviewEvents.effectiveOpenCodeDelivery(workspaceId,sessionId,parent.binding.delivery))!==canonicalizeJson(delivery)||
              canonicalizeJson(packet.model)!==canonicalizeJson(preflightIdentity.model)||
             (parent.binding.agent&&parent.binding.agent!==preflightIdentity.agent))
             throw new Error("OPENCODE_REWORK_SCOPE_MISMATCH");
           if((await captureCodexFingerprint(workspace.root)).sha!==packet.finalFingerprint)
             throw new Error("OPENCODE_REWORK_STALE_WORKTREE");
         }
          if(task){
            verifyTask(workspace.root,workspaceId,task);
            assertCodexFingerprintCapacity(workspace.root);
            prepareTaskResults(workspace.root,task);
            const finalIdentity=await adapter.readSession();
            if(finalIdentity.agent!==preflightIdentity.agent||canonicalizeJson(finalIdentity.model)!==canonicalizeJson(preflightIdentity.model))
              throw Error("OPENCODE_TASK_SESSION_SELECTION_CHANGED");
            verifyTask(workspace.root,workspaceId,task);
          }
          if(delivery)ctx.coachReviewEvents.assertDeliveryRoute(delivery);
          if(managed&&canonicalizeJson(ctx.coachReviewEvents.effectiveOpenCodeDelivery(workspaceId,sessionId,binding.delivery))!==canonicalizeJson(delivery))
            throw Error("OPENCODE_WORK_HANDOFF_CHANGED");
        const start=ctx.operations.recordStart(operationId,{workspaceId,toolName:sendTool,requestHash});
      // Defend against concurrent calls even though normal MCP clients serialize
      // one tool call at a time. Never proceed on any non-new registry outcome.
        if(start.status!=="new")throw new Error("OPENCODE_OPERATION_STATE_CHANGED_DO_NOT_RESEND");
          if(task)ctx.coachReviewEvents.beginOpenCodeTask({workspaceId,operationId,sessionId,directory:authorizedRoot,task,stageId,requestHash,
            model:preflightIdentity.model,agent:preflightIdentity.agent,...(managed?{sendTool:"opencode_task_send" as const}:{}),...(delivery?{delivery}:{}),...(parentOperationId?{parentOperationId}:{})});
       if(!ctx.operations.recordPostStarted(operationId))throw new Error("OPENCODE_OPERATION_STATE_CHANGED_BEFORE_POST");
         postStarted=true;
         const accepted=await adapter.prompt(task?taskBootstrap(task,operationId,stageId,text):text) as {id?:string};
       if(!accepted?.id)throw new Error("OPENCODE_PROMPT_ACCEPTED_WITHOUT_MESSAGE_ID_UNCERTAIN");
        const acceptedRecord={workspaceId,directory:authorizedRoot,sessionId,userMessageId:accepted.id,model:preflightIdentity.model};
         if(!ctx.operations.recordAccepted(operationId,acceptedRecord))throw new Error("OPENCODE_ACCEPTANCE_RECEIPT_PERSISTENCE_UNCERTAIN");
         if(task)ctx.coachReviewEvents.acceptOpenCodeTask(workspaceId,operationId,accepted.id);
         void settleOnce(ctx,adapter,operationId,sessionId,accepted.id,preflightIdentity.model,settlingOperations,()=>ctx.opencodeRecoveryAbort.signal.aborted);
          return acceptedOutput(sessionId,{id:accepted.id},preflightIdentity.model,observeTool);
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
  if((!sessionId||!configuredDirectory)&&!managedOpenCodeEnabled())return()=>{};
  let stopped=ctx.opencodeRecoveryAbort.signal.aborted;
  const recoveryStartedAt=Date.now();
  const recovery=(async()=>{
     const canonicalConfigured=configuredDirectory?await realpath(configuredDirectory).catch(()=>undefined):undefined;
    const records=["opencode_test_session_send",...(managedOpenCodeEnabled()?["opencode_task_send"]:[])].flatMap(tool=>ctx.operations.findOperationsByTool(tool));
    for(const record of records){
      if(stopped)break;
      if(record.status!=="running"||!record.workspaceId)continue;
      const accepted=record.accepted as {workspaceId?:string;directory?:string;sessionId?:string;userMessageId?:string;model?:unknown}|undefined;
      if(!accepted?.userMessageId||accepted.workspaceId!==record.workspaceId||!accepted.sessionId)continue;
      try{
        const workspace=ctx.workspaces.getWorkspace(record.workspaceId);
        const [workspaceRoot,storedRoot]=await Promise.all([realpath(workspace.root),realpath(accepted.directory??"").catch(()=>"")]);
        if(record.toolName==="opencode_task_send"){
          const binding=ctx.coachReviewEvents.managedOpenCodeSessionById(record.workspaceId,accepted.sessionId);
          if(binding?.state!=="READY"||binding.binding.directory!==workspaceRoot||storedRoot!==workspaceRoot||binding.binding.baseUrl!==baseUrl)continue;
          await assertManagedDirectory(ctx,workspaceRoot);
        }else if(accepted.sessionId!==sessionId||workspaceRoot!==canonicalConfigured||storedRoot!==canonicalConfigured)continue;
        const adapter=await OpenCodeSessionAdapter.authorize({baseUrl,directory:workspaceRoot,sessionId:accepted.sessionId});
        const identity=await adapter.readSession();
        if(identity.id!==accepted.sessionId)continue;
        if(ctx.coachReviewEvents.getOpenCodeTask(record.workspaceId,record.operationId))
          ctx.coachReviewEvents.acceptOpenCodeTask(record.workspaceId,record.operationId,accepted.userMessageId);
         void settleOnce(ctx,adapter,record.operationId,accepted.sessionId,accepted.userMessageId,accepted.model,ctx.opencodeSettlingOperations,()=>stopped||ctx.opencodeRecoveryAbort.signal.aborted,recoveryStartedAt);
      }catch{/* One malformed/stale workspace must not prevent recovery of other exact acceptances. */}
    }
  })().catch(()=>{/* Keep unverified receipts uncertain; do not retry delivery. */});
  void recovery;
  return()=>{stopped=true;};
}

function acceptedOutput(sessionId:string,accepted:{id:string},model:unknown,observeTool="opencode_session_observe"){
  const result=`OpenCode accepted the turn as ${accepted.id}; use ${observeTool} with this operationId to track completion.`;
  return {content:[textBlock(result)],structuredContent:{result,sessionId,userMessageId:accepted.id,model,receipt:"ACCEPTED" as const}};
}

async function settleOnce(ctx:ServerContext,adapter:OpenCodeSessionAdapter,operationId:string,sessionId:string,userMessageId:string,model:unknown,settling:Set<string>,isStopped=()=>false,captureNotBefore?:number):Promise<void>{
  if(settling.has(operationId))return;
  settling.add(operationId);
  try{await settleAccepted(ctx,adapter,operationId,sessionId,userMessageId,model,isStopped,captureNotBefore);}
  catch{/* Corrupt durable state must fail closed, not reject an unawaited worker and crash the service. */}
  finally{settling.delete(operationId);}
}

async function settleAccepted(ctx:ServerContext,adapter:OpenCodeSessionAdapter,operationId:string,sessionId:string,userMessageId:string,model:unknown,isStopped=()=>false,captureNotBefore?:number):Promise<void>{
  const deadline=Date.now()+30*60_000;
  let lastErrorCode:string|undefined;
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
          if(!matchesOpenCodeModel(assistant.model,model))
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
           // A fresh/restarted observer cannot reconstruct a worktree snapshot
           // from before it started. Preserve uncertainty instead of silently
           // attributing today's filesystem to an old native completion.
           const completedAt=(assistant.time as {completed?:number}|undefined)?.completed;
           if(captureNotBefore!==undefined&&(typeof completedAt!=="number"||!Number.isFinite(completedAt)||completedAt<captureNotBefore)){
              ctx.coachReviewEvents.markOpenCodeTaskUncertain(workspaceId!,operationId,"OPENCODE_TASK_RECOVERY_REQUIRES_EVIDENCE_RECONCILIATION");
             console.error("OpenCode settlement pending",operationId,"OPENCODE_TASK_RECOVERY_REQUIRES_EVIDENCE_RECONCILIATION");
             return;
           }
           const before=await captureCodexFingerprint(workspace.root);
         const report=checkReport(workspace.root,native.binding.task,operationId,native.binding.stageId);
          const fingerprint=await captureCodexFingerprint(workspace.root);
          if(isStopped())return;
         if(before.sha!==fingerprint.sha)throw new Error('OPENCODE_TASK_WORKSPACE_CHANGED_DURING_CAPTURE');
          reviewEvidence=ctx.coachReviewEvents.recordOpenCodeCompletion(workspaceId!,operationId,userMessageId,{
           source:'opencode',workspaceId,operationId,sourceRoot:native.binding.directory,sessionId,userMessageId,
           assistantMessageId:String(assistant.id),model,assistant,task:native.binding.task,stageId:native.binding.stageId,
            requestHash:native.binding.requestHash,finalFingerprint:fingerprint.sha,report,
            ...(native.binding.delivery?{delivery:native.binding.delivery}:{}),
            ...(native.binding.parentOperationId?{parentOperationId:native.binding.parentOperationId}:{}),
            ...(native.binding.sendTool?{sendTool:native.binding.sendTool}:{}),
          });
          }
       }
       const result={content:[textBlock(`OpenCode turn completed in authorized Session ${sessionId}; completion is not review approval.`)],structuredContent:{result:"OpenCode test Session turn",sessionId,userMessageId,assistantMessageId:String(assistant.id),model,assistant,receipt:"COMPLETED",...(reviewEvidence?{reviewEvidence}:{})}};
      ctx.operations.recordTurnSuccess(operationId,userMessageId,result);
      return;
      }catch(error){
        if(isStopped())return;
        // Report only a bounded machine code, never raw CLI output (may contain
        // prompts or credentials). Keep the original accepted operation intact.
        const code=settlementErrorCode(error);
        if(code!==lastErrorCode)console.error("OpenCode settlement pending",operationId,code);
        lastErrorCode=code;
       const record=ctx.operations.getOperation(operationId);
        if(record?.workspaceId)ctx.coachReviewEvents.markOpenCodeTaskUncertain(record.workspaceId,operationId,code);
      // A temporary API/network failure is not a terminal turn result. Keep
      // checking within the fixed recovery window; never resend the prompt.
      await new Promise(resolve=>setTimeout(resolve,2000));
    }
  }
  // Keep ACCEPTED durable. Expiration is uncertainty, never evidence of failure.
  if(isStopped())return;
  const record=ctx.operations.getOperation(operationId);
  if(record?.workspaceId)ctx.coachReviewEvents.markOpenCodeTaskUncertain(record.workspaceId,operationId,"OPENCODE_SETTLEMENT_WINDOW_EXPIRED_DO_NOT_RESEND");
  console.error("OpenCode settlement pending",operationId,"OPENCODE_SETTLEMENT_WINDOW_EXPIRED_DO_NOT_RESEND");
}

function settlementErrorCode(error:unknown):string{
  return error instanceof Error?error.message.match(/^OPENCODE_[A-Z0-9_]{1,120}(?=$|[^A-Z0-9_])/)?.[0]??"OPENCODE_SETTLEMENT_ERROR":"OPENCODE_SETTLEMENT_ERROR";
}
