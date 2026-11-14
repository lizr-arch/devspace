# OpenCode → requirement progress integration (development)

Status: implemented on the development worktree. Isolated fixture regressions and
authenticated local HTTP MCP → real native model lifecycle passed (see below).
Production 0.3.25 is unchanged. No real Web GPT round, visible TUI acceptance,
Chrome receipt or autonomous wakeup is claimed. Do not run the pinned 0.3.25 deployment script for
this new candidate; it expects a different build delta and table inventory.

## Contract

Use the existing explicit, single-session OpenCode authorization gate and
`WEBGPT_OPENCODE_NATIVE_SESSION_RUNBOOK.md`. Both directory and Session must be
authorized; never discover a send target by recency or reuse historical IDs.

1. Web GPT discovers the actual connected DevSpace service and tools, opens the
   exact approved checkout once and reuses its workspaceId.
2. It registers the real requirement (title, original description, project,
   acceptance criteria and exact required task IDs/names). It writes a complete
   user-approved TASK and freezes it with `codex_task_freeze` (the shared contract
   tool retains its historical name).
3. `opencode_test_session_send` now accepts optional `task` and `stageId` (default
   `opencode`). Task sends verify frozen bytes before POST, prepend the complete
   task/bootstrap/report contract, create a durable native task binding and
   automatically link explicit registered task ownership with source `opencode`.
   Without `task`, the existing communication-only path never advances a requirement.
4. Observe the exact operation with `opencode_session_observe` and
   `query_operation`. ACCEPTED means only native message acceptance. An actual
   assistant message inside the accepted user turn proves work started; otherwise
   progress remains UNKNOWN. Running observations expire after 60 seconds without
   fresh evidence. Read-only requirement GETs never poll native APIs or write state.
5. A correlated terminal assistant freezes `source=opencode`, workspace, operation,
   canonical directory, Session/user/assistant IDs, model, frozen task, request
   hash, report validation and stable workspace fingerprint in the existing
   immutable review evidence store. Native model identity must match acceptance.
   Native completion alone yields awaiting review, **not** task approval.
6. Web GPT explicitly reads `codex_agent_evidence` (shared historical tool name)
   and actual file/diff evidence. It runs only preapproved independent tests with
   `codex_agent_verify_test`, then `codex_agent_submit_review`. The existing
   fingerprint, frozen task, report-ready and independent test gates are reused;
   no new permissive OpenCode review mechanism is introduced.
7. After every required latest attempt is APPROVED, Web GPT records per-criterion
   evidence and explanation through `coach_requirement_update(kind=deliver)`.
   Only then does the requirement become completed. New attempts invalidate the
   old delivery. The browser remains GET-only.

## Safety and recovery

- One shared send lock; unsettled operations prevent subsequent sends even if the
  native Session currently looks idle. Same-ID identical retries cannot POST again.
- PRE-POST binding is conservatively UNCERTAIN. Native acceptance is durably
  recorded in the Operation Registry and native journal; a crash between those
  writes is reconciled from the exact persisted acceptance, never a replacement POST.
- Recovery validates workspace, configured/canonical/accepted directory, Session
  and exact user message ID. A different/missing receipt cannot be adopted.
- Ambiguous boundaries, model changes, unavailable APIs or unstable source capture
  remain unknown/non-resendable. A terminal failure is not a successful requirement.
- Native evidence event and native terminal journal transition are one SQLite
  transaction. A restart cannot replace frozen evidence with a later workspace.
- Exact retries repair the Registry-accepted/journal-not-yet-accepted crash gap.
  If completion evidence committed before Registry success, settlement reuses that
  hashed packet without recapturing changed files. Corrupt durable state fails
  closed without an unhandled background rejection terminating the service.
- Sender is runner.execute, absent in read-only catalogs/registration. Recovery
  does not run in read-only mode. No global permission, allowlist or route-principal
  weakening. No tokens are included in prompts or evidence.
- One additive table: `coach_opencode_task_runs`. Existing tables/records are not
  rewritten during initialization. Requirement links accept source `opencode`.
- Diagnostic backlog labels native evidence `opencode`, not `codex-cli`.

## Validation

`npm run test:opencode:requirements`: real MCP Client/InMemoryTransport with an
injected native API fixture, no real model. Covers rejected workspace/stale task,
task bootstrap, acceptance vs actual execution, automatic ownership, no duplicate
or overlapping POST, exact-ID recovery, ambiguous boundaries, completion/report,
independent-test requirement, approval and delivery, missing report rejection,
read-only sender exclusion, native binding corruption and zero-write projections.
Fault injection also covers both persistence gaps, including workspace drift
after immutable completion and before Registry success, and missing agent/model
preflight rejection. These final review hardenings have fixture coverage; the
earlier real-client receipt below remains evidence for its original build snapshot,
not a claim that the live runtime was silently replaced with this revision.
Existing adapter/registry, requirement, backlog and review regressions must remain
green. This is not authenticated remote Web GPT E2E or live Chrome evidence.

## Live test prerequisites / handoff

### 2026-11-14 local real-client result

The user asked the implementing agent to perform feasible testing itself. A
dedicated local MCP client used normal dynamic registration, owner authorization
and S256 PKCE (isolated credentials only), discovered 110 actual tools, called
`devspace_info`, and opened the exact authorized checkout once. This was **local
HTTP MCP**, not Web GPT or a public-endpoint MCP invocation.

- Dedicated session selected `build / openai / gpt-6-luna / medium` using the
  official authenticated OpenCode API, without changing global configuration.
- Registered requirement `opencode-functional-e2e-001`, independently wrote the
  tests/approved fixed manifest, and froze full task `native-sum-001` version 1.
- Operation `native-sum-e2e-001` returned ACCEPTED; the actual requirement read
  subsequently showed RUNNING. Only this one native user prompt was sent.
- Restarted **only the isolated DevSpace** during the operation. After restart,
  the same persisted acceptance remained running, then settled to COMPLETED with
  event 1. Exact operation replay returned the frozen result without a new prompt.
- Actual module and report were inspected. Independent test/manifest hashes
  matched the pre-dispatch authority. Independent approved task completed with
  exit 0, two passing Node tests and zero failures.
- The first post-restart test verification correctly rejected missing in-memory
  manifest approval. After inspecting unchanged hashes, the controlling client
  explicitly reapproved the same fixed task; no safety check was bypassed.
- Controlling-agent review APPROVED followed actual evidence/source inspection
  and independent execution, not developer self-approval. Per-criterion delivery
  was recorded, and the final requirement read was COMPLETED at revision 2.
- Full receipts, native messages, failure/reapproval, hashes and structured result
  live in `/Users/liz/agy/evidence/DEVSPACE_OPENCODE_REQUIREMENT_E2E_20261114/`.
  Credentials are private files and must not be copied into reports or prompts.

This test did not encounter a genuine module defect, so it did not fabricate a
live REWORK verdict; rework is covered by the existing isolated fixture. Actual
Web GPT initiation, visible TUI acceptance, browser rendering and autonomous
wakeup remain separate untested gates. The runtime is still a development
candidate, not a production release.

Before asking the user to send a test message, prepare an authorized isolated
DevSpace runtime containing this build, using its own state and credentials.
Choose a **dedicated, explicitly authorized visible OpenCode Session** and exact
directory. Do not use the active implementation Session as a test receiver. Do not
silently repoint the production connection or extend its roots/permissions.

Only after the isolated endpoint and exact target are verified should the user
open Web GPT and authorize that test connection. The live task must genuinely
register a requirement, freeze TASK, send once, observe a real running native turn,
read the immutable evidence, independently verify/review, and record delivery.
Repeat with REWORK/new attempt, uncertain replay denial, and controlled test-service
restart recovery (never restart OpenCode/production or disturb unrelated work).
Retain actual operation/message IDs and API/tool receipts; no fabricated reviews.

Autonomous wakeup is a separate acceptance gate: trusted exact route principal,
real notification, real new Web GPT turn/ACK and reverse response. This work does
not enable or claim that capability. If trusted principal verification is absent,
stop and report the blocker rather than substituting DOM submission or tool self-report.
