import { taskReferenceSchema, verifyTask, freezeTask, freezeTaskFile, taskFailure, safeTaskId } from "../coach-task-contract.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod/v4";
import { LsofWorktreeProcessProbe } from "../workspace-process-probe.js";
import { resultOutputSchema, type ServerContext } from "./server-types.js";
import { registerAppTool, textBlock } from "./server-helpers.js";
import { guardedClearQuarantine, assessGuardian } from "../coach-agent-guardian.js";
import { CODEX_MODELS, CODEX_EFFORTS } from "../coach-model-policy.js";
import {requirementSpecSchema,requirementChangeSchema} from '../coach-requirements.js';

const id=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
const operation=id;
const optionalError=z.unknown().optional();

export function registerCodexAgentTools(server:McpServer,ctx:ServerContext):void {
  const {config,workspaces,coachReviewEvents,getNativeCodexRunner}=ctx;
  registerAppTool(server,'coach_requirement_progress',{
    title:'Read user requirement progress',description:'Read explicit requirements, linked tasks, real execution/review status and recorded delivery. Legacy notifications are not requirements.',
    inputSchema:{workspaceId:id,limit:z.number().int().min(1).max(50).default(50),offset:z.number().int().min(0).max(999999).default(0)},outputSchema:resultOutputSchema({page:z.unknown().optional(),error:optionalError}),
    _meta:{},annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },async({workspaceId,limit,offset})=>{workspaces.getWorkspace(workspaceId);return {content:[textBlock('Recorded requirement progress; no changes applied.')],structuredContent:{result:'ok',page:coachReviewEvents.requirementProgress(workspaceId,limit,offset)}};});
  if(!config.readOnly) {
    registerAppTool(server,'coach_requirement_register',{
      title:'Register a user requirement',description:'Record user-approved title, original requirement, project name, acceptance criteria and required task IDs. Metadata only: does not authorize or execute work. IDs and spec are immutable; identical retries are safe. Never invent user approval or infer legacy task ownership.',
      inputSchema:{workspaceId:id,spec:requirementSpecSchema},outputSchema:resultOutputSchema({requirement:z.unknown().optional(),error:optionalError}),
      _meta:{},annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    },async({workspaceId,spec})=>{workspaces.getWorkspace(workspaceId);return {content:[textBlock('Requirement registered; no task started.')],structuredContent:{result:'registered',requirement:coachReviewEvents.createRequirement(workspaceId,spec)}};});
    registerAppTool(server,'coach_requirement_update',{
      title:'Record requirement linkage, user action or delivery',description:'Metadata only. Link each planned operation (including retries/rework) to a required frozen task before launch; no execution authorization. action records concrete user steps and reasons, never guessed from BLOCKED. resolve_action records resolution, grants no permission. deliver requires all latest linked tasks to have hash-verified completion evidence and matching APPROVED reviews, all criterion IDs and a user-readable delivery summary. It records assistant delivery acceptance, not fabricated human confirmation. Pass stable operationId and expectedRevision; changed retries/conflicts fail.',
      inputSchema:{workspaceId:id,requirementId:id,operationId:id,expectedRevision:z.number().int().nonnegative(),change:requirementChangeSchema},outputSchema:resultOutputSchema({requirement:z.unknown().optional(),error:optionalError}),
      _meta:{},annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    },async(input)=>{const workspace=workspaces.getWorkspace(input.workspaceId);if(input.change.kind==='link')verifyTask(workspace.root,input.workspaceId,input.change.task);return {content:[textBlock('Requirement metadata recorded; no task dispatched, approved or replayed.')],structuredContent:{result:'recorded',requirement:coachReviewEvents.changeRequirement(input)}};});
    registerAppTool(server,"codex_task_freeze",{
      title:"Freeze approved TASK version",description:"Freeze by taskId or exact relative taskPath. Server reads and validates full TASK bytes and computes SHA-256; optional expectedSha256 guards changes. Returns complete workspace-bound task reference. Legacy full task references remain supported. For user-facing progress, first register the user-approved requirement with coach_requirement_register and its planned task IDs/names; CLI and App launches under those frozen task IDs are then automatically linked, including rework. Metadata never grants execution authority.",
      inputSchema:{workspaceId:id,task:taskReferenceSchema.optional(),taskId:z.string().regex(safeTaskId).optional(),taskPath:z.string().optional(),version:z.number().int().positive().optional(),expectedSha256:z.string().regex(/^[a-f0-9]{64}$/).optional()},outputSchema:resultOutputSchema({task:z.unknown().optional(),error:optionalError}),
      _meta:{},annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    },async({workspaceId,task,...selection})=>{
      const workspace=workspaces.getWorkspace(workspaceId);
      if(task&&Object.values(selection).some(v=>v!==undefined))taskFailure("TASK_FREEZE_INPUT_CONFLICT","task","Use a legacy task reference or taskId/taskPath selection, not both.");
      const frozen=task?freezeTask(workspace.root,workspaceId,task):freezeTaskFile(workspace.root,workspaceId,selection);
      return {content:[textBlock("TASK frozen; use this reference for development.")],structuredContent:{result:"frozen",task:frozen}};
    });
    registerAppTool(server,"codex_agent_start",{
      title:"Start native Codex Agent",
      description:"Requires a frozen task reference; prompt is supplemental guidance only. Start approved local Codex CLI and return immediately. Status/evidence are queried separately. A successful turn is not proof tests passed.",
      inputSchema:{
        workspaceId:id,operationId:operation,
        prompt:z.string().max(10000).default(""),
        task:taskReferenceSchema.optional(),stageId:id.optional(),
        delivery:z.object({workspaceId:id,nonce:z.string().regex(/^[a-f0-9]{32}$/)}).optional(),
        model:z.enum(CODEX_MODELS),
        reasoningEffort:z.enum(CODEX_EFFORTS),
        sandbox:z.enum(["read-only","workspace-write"]),
        // Existing threads may only be resumed through verified REWORK tool.
        timeoutMs:z.number().int().min(3000).max(3600000).optional(),
      },
      outputSchema:resultOutputSchema({status:z.unknown().optional(),error:optionalError}),
      _meta:{},
      annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:true,openWorldHint:true},
    },async(input)=>{
      const workspace=workspaces.getWorkspace(input.workspaceId);
      verifyTask(workspace.root,input.workspaceId,input.task);
      if(input.delivery){
        workspaces.getWorkspace(input.delivery.workspaceId);
        coachReviewEvents.assertDeliveryRoute(input.delivery);
      }
      const runner=getNativeCodexRunner();
      const status=await runner.start({
        ...input,workspaceRoot:workspace.root,
      });
      const result="Codex task "+input.operationId+" started or already known. Poll codex_agent_status; a completion event is created only after verified Codex JSON evidence.";
      return {content:[textBlock(result)],structuredContent:{result,status}};
    });
    registerAppTool(server,"codex_agent_update_config",{
      title:"Queue Codex model/reasoning change",
      description:"Web GPT can change the model and reasoning effort for the next verified turn. Current subprocess continues unchanged. Optimistic revision prevents concurrent updates.",
      inputSchema:{
        workspaceId:id,operationId:operation,
        expectedRevision:z.number().int().nonnegative(),
        model:z.enum(CODEX_MODELS),reasoningEffort:z.enum(CODEX_EFFORTS),
      },
      outputSchema:resultOutputSchema({configuration:z.unknown().optional(),error:optionalError}),
      _meta:{},
      annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    },async({workspaceId,operationId,expectedRevision,model,reasoningEffort})=>{
      workspaces.getWorkspace(workspaceId);
      const config=await getNativeCodexRunner().queueNextSelection({
        workspaceId,operationId,expectedRevision,
        selection:{model,reasoningEffort},
      });
      const result="Queued config for next explicitly authorized Codex turn; active process unchanged.";
      return {content:[textBlock(result)],structuredContent:{result,configuration:config}};
    });
    registerAppTool(server,"codex_agent_stop",{
      title:"Stop native Codex Agent",
      description:"Stop only an Agent run belonging to the authorized workspace. Safe if already completed.",
      inputSchema:{workspaceId:id,operationId:operation},
      outputSchema:resultOutputSchema({stopped:z.boolean().optional(),error:optionalError}),
      _meta:{},
      annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:true,openWorldHint:false},
    },async({workspaceId,operationId})=>{
      workspaces.getWorkspace(workspaceId);
      const runner=getNativeCodexRunner();
      let stopped=false;
      try {
        const s=await runner.status(operationId,workspaceId);
        if(s.workspaceId!==workspaceId)throw new Error("CODEX_WORKSPACE_MISMATCH");
      stopped=await runner.stop(operationId,workspaceId);
      } catch(error) {
        if(error instanceof Error && error.message==="CODEX_OPERATION_NOT_FOUND")stopped=false;
        else throw error;
      }
      const result=stopped?"Codex run stopped.":"No active Codex run to stop.";
      return {content:[textBlock(result)],structuredContent:{result,stopped}};
    });
  }

  registerAppTool(server,"codex_agent_observe",{
    title:"Observe live Codex Agent events",
    description:"Read workspace-scoped, redacted native Codex events and heartbeat by cursor. Web GPT should poll during active work. A heartbeat proves runner liveness, not thinking or useful progress.",
    inputSchema:{
      workspaceId:id, operationId:operation.optional(),
      cursor:z.number().int().nonnegative().default(0),
      limit:z.number().int().min(1).max(100).default(50),
    },
    outputSchema:resultOutputSchema({events:z.unknown(),nextCursor:z.number(),gap:z.number(),
      reset:z.boolean(),status:z.unknown().optional(),error:optionalError}),
    _meta:{},annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },async({workspaceId,operationId,cursor,limit})=>{
    workspaces.getWorkspace(workspaceId);
    if(!ctx.agentObserver)throw new Error("COACH_OBSERVER_NOT_CONFIGURED");
    const snapshot=ctx.agentObserver.read(workspaceId,cursor,limit);
    const events=operationId ? snapshot.events.filter(e=>e.operationId===operationId):snapshot.events;
    let status:unknown;
    if(operationId){
      try {
        const raw=await getNativeCodexRunner().status(operationId,workspaceId);
        // An agent's token usage and opaque failure reason can contain
        // untrusted provider fields. Do not expose full RunnerStatus here.
        // The Web GPT live view intentionally has a narrow safe allowlist.
        const {state,startedAt,finishedAt,elapsedMs,lastNativeEventAt,
          nativeEventCount,timeSinceNativeEventMs,progressState,
          activeSelection,nextSelection,configRevision,
          errorEventCount,lastErrorCategory,failureStage,executionCompleted,evidenceState,reviewState,report}=raw;
        status={state,startedAt,...(finishedAt?{finishedAt}:{}),
          ...(elapsedMs!==undefined?{elapsedMs}:{}),
          ...(lastNativeEventAt?{lastNativeEventAt}:{}),
          ...(nativeEventCount!==undefined?{nativeEventCount}:{}),
          ...(timeSinceNativeEventMs!==undefined?{timeSinceNativeEventMs}:{}),
          ...(progressState?{progressState}:{}),
          ...(errorEventCount!==undefined?{errorEventCount}:{}),
          ...(lastErrorCategory?{lastErrorCategory}:{}),
          ...(failureStage?{failureStage}:{}),
          ...(executionCompleted!==undefined?{executionCompleted}:{}),
          ...(evidenceState?{evidenceState}:{}),
          ...(reviewState?{reviewState}:{}),
          ...(report?{report}:{}),
          ...(activeSelection?{activeSelection}:{}),
          ...(nextSelection?{nextSelection}:{}),
          ...(configRevision!==undefined?{configRevision}:{})};
      } catch(error) {
        if(!(error instanceof Error && error.message==="CODEX_OPERATION_NOT_FOUND"))throw error;
      }
    }
    const result="Observed "+events.length+" redacted events; continue from cursor "+snapshot.nextCursor;
    return {content:[textBlock(result)],structuredContent:{result,
      events,nextCursor:snapshot.nextCursor,gap:snapshot.gap,reset:snapshot.reset,
      ...(status?{status}:{})}};
  });

  registerAppTool(server,"codex_agent_status",{
    title:"Native Codex Agent status",
    description:"Inspect an authorized local Codex run without returning its prompt. After restart, use codex_agent_evidence for persisted completed evidence.",
    inputSchema:{workspaceId:id,operationId:operation},
    outputSchema:resultOutputSchema({status:z.unknown().optional(),error:optionalError}),
    _meta:{},
    annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },async({workspaceId,operationId})=>{
    workspaces.getWorkspace(workspaceId);
    const runner=getNativeCodexRunner();
    const status=await runner.status(operationId,workspaceId);
    if(status.workspaceId!==workspaceId)throw new Error("CODEX_WORKSPACE_MISMATCH");
    const result="Codex run "+operationId+": "+status.state;
    return {content:[textBlock(result)],structuredContent:{result,status}};
  });

  registerAppTool(server,"codex_agent_quarantine_status",{
    title:"Native Codex quarantine status",
    description:"Read-only, workspace-authorized quarantine metadata.",
    inputSchema:{workspaceId:id}, outputSchema:resultOutputSchema({quarantined:z.boolean(),runs:z.unknown()}), _meta:{},
    annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },async({workspaceId})=>{
    workspaces.getWorkspace(workspaceId);
    const runs=coachReviewEvents.listInterruptedRuns(workspaceId).map(run=>({operationId:run.operationId,state:run.state,reason:run.reason}));
    return {content:[textBlock(runs.length?"Workspace remains quarantined.":"Workspace has no unresolved Codex quarantine.")],structuredContent:{result:"Quarantine status",quarantined:runs.length>0,runs}};
  });

  if(!config.readOnly) registerAppTool(server,"codex_agent_clear_quarantine",{
    title:"Clear native Codex quarantine",
    description:"Clear an interrupted run only after verified guardian identity and an idle authorized workspace.",
    inputSchema:{workspaceId:id,operationId:operation,explanation:z.string().min(1).max(160)}, outputSchema:resultOutputSchema({cleared:z.boolean()}), _meta:{},
    annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:false,openWorldHint:false},
  },async({workspaceId,operationId,explanation})=>{
    const workspace=workspaces.getWorkspace(workspaceId);
    if(workspaces.liveLeases(workspaceId)>1) throw new Error("COACH_QUARANTINE_WORKSPACE_BUSY");
    if(ctx.jobs.activeJobIdsForRoot(workspace.root).length) throw new Error("COACH_QUARANTINE_ACTIVE_JOB");
    if(ctx.tasks.listSessions(workspaceId,50).some(session=>session.status==="running"))
      throw new Error("COACH_QUARANTINE_ACTIVE_TASK");
    const occupancy=await new LsofWorktreeProcessProbe({cacheTtlMs:0}).occupancyOf(workspace.root);
    if(occupancy.unknown || occupancy.pids.length)
      throw new Error("COACH_QUARANTINE_FOREIGN_PROCESS_OR_UNKNOWN");
    const run=coachReviewEvents.getAgentRun(workspaceId,operationId);
    if(!run || run.state!=="INTERRUPTED") throw new Error("COACH_QUARANTINE_NOT_CLEARABLE");
    const identity=coachReviewEvents.getGuardian(workspaceId,operationId);
    if(!identity)throw new Error("COACH_QUARANTINE_IDENTITY_UNKNOWN");
    const assessment=assessGuardian(identity);
    if(assessment.kind!=="gone")
      throw new Error("COACH_QUARANTINE_NOT_SAFE_"+
        (assessment.kind==="alive"?"GUARDIAN_RUNNING":assessment.reason));
    const clearance=guardedClearQuarantine(identity);
    if(!clearance.cleared)throw new Error("COACH_QUARANTINE_RECHECK_FAILED");
    coachReviewEvents.clearInterruptedRun({workspaceId,operationId,explanation});
    return {content:[textBlock("Codex quarantine cleared after verified inactive guardian identity.")],structuredContent:{result:"Quarantine cleared",cleared:true}};
  });

  registerAppTool(server,"codex_agent_source_diff",{
    title:"Read frozen Codex source diff",
    description:"Explicit authorized review of bounded frozen code diff; may contain source code, but no raw Codex prompt or stderr logs are exposed separately.",
    inputSchema:{workspaceId:id,operationId:operation},
    outputSchema:resultOutputSchema({sourceDiff:z.string().optional(),error:optionalError}),
    _meta:{},annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },async({workspaceId,operationId})=>{
    workspaces.getWorkspace(workspaceId);
    const packet=coachReviewEvents.getEvidence(workspaceId,operationId) as
      ({sourceDiff?:unknown})|undefined;
    if(!packet || typeof packet.sourceDiff!=="string")
      throw new Error("CODEX_FROZEN_DIFF_NOT_AVAILABLE");
    const result="Bounded immutable source diff available for explicit inspection.";
    return {content:[textBlock(result)],structuredContent:{result,sourceDiff:packet.sourceDiff}};
  });

  registerAppTool(server,"codex_agent_evidence",{
    title:"Read trusted CLI evidence",
    description:"Shared Codex CLI / OpenCode evidence reader. Explicitly read an immutable native SQLite review packet scoped to the execution workspace, including source, hashes and bounded exact agent completion messages. Raw CLI streams are not returned. Does not assert claimed tests passed.",
    inputSchema:{workspaceId:id,operationId:operation},
    outputSchema:resultOutputSchema({evidence:z.unknown().optional(),error:optionalError}),
    _meta:{},
    annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },async({workspaceId,operationId})=>{
    workspaces.getWorkspace(workspaceId);
    const packet=coachReviewEvents.getEvidence(workspaceId,operationId) as
      (Record<string,unknown> & {sourceDiff?:unknown})|undefined;
    if(!packet)throw new Error("CODEX_EVIDENCE_NOT_FOUND_OR_NOT_COMPLETE");
    // Code diff requires a separate explicit read. Bounded final agent messages
    // belong to the immutable packet and never enter the browser event feed.
    const {sourceDiff,...evidence}=packet;
    const result="Trusted hashed completion metadata for "+operationId+
      " is available. Use codex_agent_source_diff explicitly to inspect code changes.";
    return {content:[textBlock(result)],structuredContent:{result,evidence}};
  });
}
