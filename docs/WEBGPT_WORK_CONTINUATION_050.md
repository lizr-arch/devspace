# Existing-work continuation — extension 0.5.0

## Operator flow

1. Open the **exact new ChatGPT conversation**, then DevSpace → **继续已有工作**.
2. Search by task title, project directory or local Session. Choose **在当前对话继续**.
3. Inspect the source/target URLs and scope, then confirm. This transfers only one
   managed native Session and its tasks, not every task in its notification project.
4. The extension registers an idempotent, hashed handover and sends one handover
   instruction to that exact tab. The original native task keeps running.
5. Web GPT reads `opencode_work_context`, the complete frozen TASK and existing
   receipts, then calls `opencode_work_resume` with the exact packet SHA.
   Only then does the successor become ACTIVE for new notifications/instructions.

No operator needs to type Session or operation IDs. Original packets, report
hashes, history, native Session, model/agent and execution directory are unchanged.
The current owner is stored separately in `coach-delivery-receipts.sqlite`.
An earlier chat retains its historical task view, labeled as replaced.

## Safety and identity boundary

- User consent is from the paired extension page, not webpage content scripts.
- Continuation authority is explicit **local operator** authorization. Neither
  extension notification consent nor an OAuth MCP call proves ChatGPT platform
  conversation ownership. `ownerIdentityVerified` remains false. DSH trusted
  principal enforcement is unchanged and is not bypassed by this feature.
- The MCP resume receipt is distinct from task completion ACK, independent
  tests and formal review. Local tests cannot attest a real receiving GPT turn.
- PENDING handovers stop new Session sends and completion notifications, not
  native execution. Confirming a superseded handover is rejected.
- Exact old delivery arguments cannot dispatch new work after transfer.
  As with other operator-authorized MCP tools, this is not isolation between
  two clients sharing the same OAuth principal: such a client can discover the
  current operator-authorized route. Do not claim stale-chat identity revocation.
- Uncertain browser delivery is never automatically retried. “核实原交接” replays
  the same persisted HTTP request, not a new DOM submission. No completion event
  is replayed just because its destination changed.
- Normal REWORK still requires the same task/stage/Session/directory/model/agent,
  verified parent review and unchanged fingerprint. Only its explicitly authorized
  successor delivery may differ. No old A/B evidence is reconstructed.
- Revoked/expired successor grants fail closed, never falling back to the old chat.

## Local conversation picker

Read-only discovery requires an explicitly selected approved workspace. At most
50 native rows are requested and only exact canonical-directory matches returned.
Titles and project paths are searchable. Managed Sessions link to existing work;
unmanaged Sessions are **read-only**, with no adoption or automatic prompt.
Native outcome is not presented as a live execution or review guarantee.

## Verification

`npm run test:coach:handoffs`, `npm run test:opencode:contract`,
`npm run test:opencode:discovery`, notification/backlog regressions and isolated
Chromium UI/installed-extension tests cover durable CAS/replay, immutable history,
same-Session REWORK, successor projection, no synthetic ACK, scope and revocation.
Installed-extension composers and native completions are fixtures, not live
ChatGPT acceptance.

Deploy backend **and** the unpacked extension sources. Chrome may require a manual
extension reload; file installation alone does not prove the active worker version.
Reconnect/refresh the MCP client catalog to discover the two added tools. A real
new-chat receiving confirmation and live same-Session REWORK remain acceptance
steps, not results that the deployment script may manufacture.
