# OpenCode CLI task → notification → review → rework

Deployment authority:
`/Users/liz/agy/evidence/DEVSPACE_OPENCODE_MANAGED_RELEASE_20261116/release-completion.json`.
Until that receipt exists and reports a verified deployment, this is an
**undeployed candidate**. Real Web GPT receiving-turn acceptance is separate.
This reuses Codex CLI task/evidence/review delivery. It does not use the DSH
exact-session bridge, nor require the earlier isolated read-pairing prototype.

## Contract

### Managed task Sessions (new opt-in candidate)

With `DEVSPACE_OPENCODE_TASK_SESSIONS=true`, the same shared loop exposes:

- `opencode_task_delivery({workspaceId})`: inspect the **explicit delivery
  workspace's** active grant, exact URL/tab, expiry and delivery reference.
  It neither chooses a chat nor grants owner identity.
- `opencode_task_session_create({workspaceId,operationId,task,delivery,title,agent,model})`:
  create one native root Session for the exact frozen task in the execution
  workspace. `model={providerID,id,variant?}` is explicit. `delivery.source`
  must be `paired_chrome_extension`. No prompt or terminal launch occurs.
- `opencode_task_send`: the shared sender below, restricted to the durable
  READY binding; frozen task, delivery, model/agent and directory must match.
- `opencode_task_session_observe`: read-only exact bound Session observation.
- `opencode_task_session_status({workspaceId,operationId})`: read the exact
  **create** operation's durable binding, even before a Session ID is available.
  Reports registry phase, accepted Session ID, grant validity and recovery
  direction without contacting OpenCode or changing consent. This is distinct
  from native message observation.

One frozen task has one root Session; another create operation cannot bypass
the unique binding. Rework uses the same Session and a **new send operation**,
not another create. Read-only servers expose only delivery/observation.
Existing pinned tools and configuration remain independent and unchanged.

Create replay reconciles a durable accepted Session ID without a second POST.
If the native reply was lost before acceptance persisted, the result remains
uncertain: do not retry with another operation ID or adopt a recent Session.
Inspect `query_operation` first. Only exact durable acceptance can resume.
`READY` means bound, not dispatched, running, reviewed or TUI-visible.
Use `opencode_task_session_status` to distinguish a durable accepted-ID gap
(`REPLAY_EXACT_CREATE_TO_RECONCILE`) from a lost reply without acceptance
(`UNCERTAIN_DO_NOT_CREATE_OR_ADOPT`). The latter remains blocked even with a new
operation ID. A cached successful create is historical; check `deliveryValid`
before a new send. No status read renews a grant or authorizes a chat.

The storage index prevents duplicate task roots across database connections;
bindings use canonical JSON so key order is not a model-selection change.
Late acceptance cannot downgrade READY, and malformed journal state fails closed.
The sender rechecks the selected agent/model after awaited preflight immediately
before dispatch. Managed observation never associates a different Session's
operation with the requested native Session.

### Shared sender and legacy pinned Sessions

`opencode_test_session_send` accepts two new optional inputs:

- `delivery: {workspaceId, nonce}` — an existing exact browser claim. Requires
  a frozen `task`; execution workspace remains unchanged. The route is validated
  before dispatch and included in the request hash, durable task binding and
  immutable completion packet. Changed delivery on replay is a payload conflict.
- `parentOperationId` — explicit OpenCode rework, never automatic dispatch.
  Requires a completed native parent with a matching normal `REWORK` review,
  same frozen task/stage, Session, canonical directory, model/variant, agent
  (when pinned), delivery, and unchanged final workspace fingerprint.
  A new operation ID is mandatory. A parent can have only one durable rework
  child; uncertain/failed children are not replaced automatically.

Without those inputs existing task and communication-only calls remain valid.
No historical journal or unresolved operation is replayed or migrated.

Completion continues through the shared immutable event store. The Sidecar
projects `source=opencode`, `native_session_id` and evidence SHA; it never sends
the native answer or source code to the browser feed. The extension's existing
exact-tab ledger and receipts remain responsible for submission/deduplication.
OpenCode instructions use:

1. `codex_agent_evidence` — shared reader despite the historical name.
2. `coach_webgpt_acknowledge_turn` — only in the actual receiving Web GPT turn
   after reading evidence; the existing authenticated DOM receipt is required.
3. `codex_agent_verify_test` and `codex_agent_submit_review` — shared gates.
4. On `REWORK`, use the packet's `sendTool` (`opencode_task_send` for managed
   tasks, otherwise `opencode_test_session_send`) with the parent ID and
   preserved native scope. `codex_agent_start_rework` rejects OpenCode packets.
   Codex realtime plans are not an OpenCode scheduler.

For delivery-bound OpenCode reviews the gate validates the actual completed
native journal's event, accepted user message, Session, directory, request hash,
task and delivery instead of requiring a Codex run/thread. Route freshness,
actual-turn ACK, workspace fingerprint, frozen TASK, valid report and independent
test proof requirements remain in place.

## Trust boundary / live prerequisites

There are two distinct existing browser records:

- `coach_browser_route_claims` in the review event store: the frozen `delivery`
  validator uses this claim/nonce. Its normal MCP claim path remains protected
  by trusted principal verification.
- `browser_notification_grants` in the receipt store: a user-authorized,
  paired-extension `review_notification_only` grant governs exact tab delivery.

They are **not interchangeable**. Legacy delivery without `source` validates
only the first record. Explicit `delivery.source="paired_chrome_extension"`
validates only an active, unrevoked notification-only grant in the receipt DB.
It never falls back to a legacy claim, creates owner authority or rewrites a
historical claim. Managed create requires the explicit namespace. Missing,
expired, rotated or revoked grants fail closed. No global access-control
downgrade or renewal of the expired isolated read consent is permitted.

Also required before live execution:

- rediscover current DevSpace Boot/connection and actual send schema;
- managed execution must use the actual selected project workspace; legacy
  execution must match the explicitly configured directory/Session;
- approved frozen TASK and independently approved test command;
- correct paired extension version and exact target ChatGPT tab;
- actual native completion, actual new Web GPT turn/ACK, normal review and
  same-Session rework receipt. DOM submission alone is insufficient.

See `WEBGPT_OPENCODE_NATIVE_SESSION_RUNBOOK.md` for discovery/recovery.

## Reproducible offline checks

```sh
npm run test:opencode:requirements
npm run test:opencode:managed
npm run test:coach:codex-notification
npm run test:opencode:contract
npm run typecheck
```

The native test uses real in-memory MCP handlers and simulated native API/test
execution. It exercises acceptance/evidence crash gaps, restart/reconciliation,
wrong scope/model/route, ACK/report/test gates, shared review, native rework,
payload replay and Codex rework rejection.

The notification test uses the real HTTP Sidecar and actual extension worker
with simulated Chrome/DOM boundaries. OpenCode event identity/instructions,
receipt, deduplication and worker/Sidecar restart are checked alongside existing
Codex App cases. It does not prove a model ran or a real tab accepted a new turn.

## 2026-11-15 real native backend smoke

The user explicitly authorized unattended testing. Using the selected
`/Users/liz/agy` Session `ses_e223323aaffe4SerjZ4danFD5P`, a fresh isolated
DevSpace runtime completed two actual `build / openai / gpt-6-luna / medium`
communication-only turns via the real registered MCP surface and official
authenticated OpenCode CLI/API. No native API was mocked.

- Actual `devspace_info` → one exact `open_workspace` → observe → send → query.
- Isolated DevSpace runtime restarted after the first durable acceptance;
  recovery completed that same accepted turn without another user message.
- Exact succeeded-request replay returned the original native message IDs.
- The second turn recalled a random token from the first, without resupplying it.
- Native messages independently reconciled: exactly two users, two assistants,
  zero tool parts across all messages.
- Production Boot, code, schema fingerprint and target routing rows unchanged.

Evidence:
`/Users/liz/agy/evidence/DEVSPACE_OPENCODE_CLI_DELIVERY_20261115/live-20261115T164502/verification.json`.
This was a **local operator**, not Web GPT. No review, browser submission, ACK,
frozen-task execution or visible-TUI acceptance is claimed.

The live preflight exposed two real blockers:

1. No target-chat extension notification grant. The workspace's historical
   frozen claim points to another chat; it was not adopted or rewritten.
2. `/Users/liz/agy` is a non-Git umbrella directory. A bounded metadata-only
   inspection exceeded the existing 32 MiB snapshot limit. A frozen-task run
   there would be unable to freeze the required full-root completion evidence.
   New task sends now check non-Git snapshot capacity **before POST**, without
   reading source/asset bytes, excluding projects silently or changing the
   directory. Completion still rechecks actual evidence; capacity preflight
   does not guarantee later task changes will remain within limits.

The second condition requires an explicit, separately designed task-root
contract or an explicitly selected smaller native task directory/Session. Do
not move the user's Session or widen fingerprint limits merely to green tests.

`scripts/test-opencode-cli-live.ts` is an opt-in local-operator runner, not a
unit test. It requires `--execute-native --plan <plan.json>`, a complete explicit
target/model/permission plan, fresh evidence state, and at most two prompts.
It refuses repeat execution after `started.json` exists. After interruption,
inspect persisted operation/native IDs; never remove the marker to replay.
Do not run it as an automatic regression test or reuse this consumed live plan.
