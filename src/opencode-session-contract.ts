/** Shared registration/discovery contract. No network calls, prompts or grants. */
import * as z from "zod/v4";
import {realpath} from "node:fs/promises";
import {isAbsolute} from "node:path";
import {isPathInsideRoot} from "./roots.js";
import {taskReferenceSchema} from "./coach-task-contract.js";
import {deliverySchema} from "./coach-delivery-route.js";

const id=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
export const openCodeSendInput={
  workspaceId:id,sessionId:id,operationId:id,text:z.string().min(1).max(20_000),
  task:taskReferenceSchema.optional(),stageId:id.default("opencode"),
  delivery:deliverySchema.optional(),
  parentOperationId:id.optional(),
};
export const nativeSessionDiscoverySchema=z.object({
  schema:z.literal("DEVSPACE_OPENCODE_DISCOVERY_V1"),
  status:z.enum(["UNCONFIGURED","INVALID_CONFIGURATION","TARGET_OUTSIDE_ALLOWLIST","CONFIGURED"]),
  observeToolRegistered:z.boolean(),sendToolRegistered:z.boolean(),
  target:z.object({sessionId:z.string(),directory:z.string()}).optional(),
  nativeIdentityVerified:z.literal(false),tuiVisibility:z.literal("NOT_VERIFIED"),
  sendInputSchema:z.record(z.string(),z.unknown()),
  taskBindingSupported:z.literal(true),
  requirementWorkRequires:z.tuple([z.literal("task"),z.literal("stageId")]),
  nextSafeAction:z.string(),
});

export function configuredOpenCodeTarget(env:NodeJS.ProcessEnv=process.env){
  // Capture once at registration, just like the actual sender. Never export env.
  return {sessionId:env.DEVSPACE_OPENCODE_TEST_SESSION_ID,directory:env.DEVSPACE_OPENCODE_TEST_DIRECTORY,
    baseUrl:env.DEVSPACE_OPENCODE_TEST_BASE_URL??"http://127.0.0.1:49374"};
}
export async function discoverOpenCodeSession(
  target:ReturnType<typeof configuredOpenCodeTarget>,allowedRoots:readonly string[],tools:readonly string[],
):Promise<z.infer<typeof nativeSessionDiscoverySchema>>{
  const base={
    schema:"DEVSPACE_OPENCODE_DISCOVERY_V1" as const,
    observeToolRegistered:tools.includes("opencode_session_observe"),
    sendToolRegistered:tools.includes("opencode_test_session_send"),
    nativeIdentityVerified:false as const,tuiVisibility:"NOT_VERIFIED" as const,
    sendInputSchema:z.toJSONSchema(z.object(openCodeSendInput),{io:"input"}),
    taskBindingSupported:true as const,requirementWorkRequires:["task","stageId"] as ["task","stageId"],
  };
  if(!target.sessionId&&!target.directory)return {...base,status:"UNCONFIGURED",
    nextSafeAction:"No native target configured. Do not discover a send target by recency or send."};
  if(!target.sessionId||!/^ses_[A-Za-z0-9]+$/.test(target.sessionId)||!target.directory||!isAbsolute(target.directory)||
    !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(target.baseUrl))
    return {...base,status:"INVALID_CONFIGURATION",nextSafeAction:"Operator must inspect pinned configuration; no target is disclosed or authorized."};
  const directory=await realpath(target.directory).catch(()=>undefined);
  if(!directory)return {...base,status:"INVALID_CONFIGURATION",nextSafeAction:"Pinned directory cannot be resolved; do not send."};
  const roots=await Promise.all(allowedRoots.map(root=>realpath(root).catch(()=>undefined)));
  if(!roots.some(root=>root&&isPathInsideRoot(directory,root)))
    return {...base,status:"TARGET_OUTSIDE_ALLOWLIST",nextSafeAction:"Pinned target is outside approved roots. Do not expand permissions or send."};
  return {...base,status:"CONFIGURED",target:{sessionId:target.sessionId,directory},
    nextSafeAction:"Configured target only, not native/TUI verification or permission for new work. Open this exact directory once (or reuse its workspaceId), then use opencode_session_observe with this sessionId to verify native identity/model/status. Never substitute another test directory. If tools/list lacks task or stageId compared with sendInputSchema, stop and refresh host tool discovery; do not send through the stale schema."};
}
