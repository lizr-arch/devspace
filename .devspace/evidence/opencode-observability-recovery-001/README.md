# OpenCode Native Observability Recovery — Evidence

Date: 2026-11-12. Branch: `feat/devspace-opencode-observability-recovery-001`.

## P0 read-only reconciliation

- Pinned Session: `ses_e345c917effegyKUaz2PNDWyYJ`, directory `/Users/liz/agy/projects/DEVSPACE-OPENCODE-NATIVE-SESSION-001`, model `openai/gpt-6-luna/medium`.
- Original task user message: `msg_1cdd4835b001EP4xPudFowj4Oq`.
- Final assistant response: `msg_1cdd727aa001nCQajmckL80tFW`, native `finish=stop`, no error; final text reported `P0 状态：BLOCKED` because required trusted route-principal verification was not configured.
- Native idle event: `msg_1cdd747c0001O5DRynFu3WdoR6` at `1794454800320` ms (2026-11-12 03:40:00 UTC). Session outcome was `succeeded`.
- Matching DevSpace Registry operation: `webgpt-dispatch-devspace-mcp-events-p0-001-20261112`, status `running`, `side_effect_applied=0`, `completed_at=NULL`; user message was nonetheless present in the native Session. No resend was performed.
- Classification: **C — native Agent completed, durable DevSpace operation receipt was not settled**. The evidence establishes the state mismatch; the synchronous `waitForTurn()` timeout path and the lack of an independent reconciliation/finalization path explain how the Registry can remain running. `side_effect_applied=false` is not evidence of non-delivery.

## Implementation and tests

- Added opt-in `opencode_session_observe` to the existing pinned-session test surface. Reads native Session identity, active status, recent messages and tool parts; returns bounded summaries, source and freshness. It does not mutate Session or Registry.
- Send now rejects native `busy`/`retry` Session state before POST and serializes sends to the pinned Session in this server process.
- Adapter test covers native status/message parsing, model and tool action, read-only observation (no POST), wrong directory, and rejecting a busy Session.
- `npx tsx src/opencode-session-adapter.test.ts`: PASS.
- `npx tsc --noEmit -p tsconfig.json`: PASS.
- `npm test`: FAIL at existing unrelated `src/tria-task-integration.test.ts:536` assertion, `the repository default renderer must stay Compatibility` (`true !== false`). Tests through that point passed; full suite is not a pass.
- Real local OpenCode 2.2.7 API adapter smoke (not a DevSpace MCP client E2E) observed the pinned Session as `idle`, model `openai/gpt-6-luna/medium`, last native event `msg_1cdd747c0001O5DRynFu3WdoR6`, source `session.get` + `session.active` + `session.messages`. Freshness was 6,974,833 ms at observation; the old activity timestamp is correctly reported as stale.

## Acceptance boundary

No real long-running task was dispatched for this verification. A true in-progress two-observation Web GPT MCP E2E, fast enqueue, background Registry settlement/recovery, and receiving staged progress while the original synchronous tool call is outstanding remain unverified/unimplemented. Status: **BLOCKED**, not `OPENCODE_NATIVE_OBSERVABILITY_READY_FOR_WEBGPT_REVIEW`.
