# Extension 0.3.23 — truthful notification smoke support

Status: deployed; user confirmed browser reload; one live smoke event has a real
browser DOM-submission receipt and a user-confirmed GPT response.

## Changes and evidence boundary

- Adds a fixed TEST_ONLY instruction for hash-verified administrative fixtures
  with `DEVSPACE_NOTIFICATION_SMOKE_V1`, `testOnly:true`, `agentExecuted:false`,
  matching workspace/operation identity and `NOTIFICATION_SMOKE_TEST_*` operation.
- Does not claim Codex execution, request task execution or request review decisions.
- Retains existing content-script validation and durable delivery/deduplication.
- Corrects scope-list text: readability is not authorization of every listed workspace.
- No DSH binding fix is included; the previously documented prefix defect remains.

## Validation and narrow deployment

- 184 browser-related test executions passed (some suites reuse common tests).
- Codex notification HTTP integration and Managed Sidecar tests passed.
- Isolated `tsconfig.build.json` compilation passed.
- Production originals matched the prior 0.3.22 deployment hashes before replacement.
- Fresh idle checks: no active jobs, MCP/HTTP requests, RUNNING agent runs or service children.
- Replaced only extension auto-worker, popup script, manifest, Sidecar source and compiled JS.
- Boot: `7300cdeb-6d6f-4f17-9a3f-73437ef94415`; tools: 109.
- Local/public health and authentication/Origin negative checks passed.
- Existing one grant, 23 CLI receipts and four App receipts remained unchanged.
- Backup, release artifact, per-file hashes and health/security results:
  `/Users/liz/agy/evidence/DEVSPACE_EXTENSION_0323_20261113/`.

## Authorized live target and next gate

Workspace: `ws_cd623960-4ee6-4a31-a74a-28a7ea025527`.
Chat: `https://chatgpt.com/c/6af6d26c-6734-83ea-aecf-33ba8dccf2c2`.
Production extension: `bapcebjlgncogfpgbhllioaichcldkbl`.

User must reload this existing extension and confirm v0.3.23 before any test
fixture is enqueued. Re-pairing/re-authorizing is not presently required.
Then recheck exact grant and empty test workspace, persist one bounded local
notification-check result as TEST_ONLY evidence using the existing store APIs,
and inspect the browser-created receipt without manufacturing or replaying it.
DOM submission, user-observed GPT response and MCP review closure are separate
claims; the initial deployment alone demonstrated none of them. The subsequent
live result below establishes only the browser DOM-submission receipt.

### Live smoke result

After the user confirmed reloading, `scripts/run-notification-smoke-0323.mjs`
rechecked exact Chat/tab consent and an empty test queue, recorded a bounded local
preflight (no Agent execution), and enqueued exactly one administrative fixture:

- Event `258`, operation `NOTIFICATION_SMOKE_TEST_0323_single`.
- Created `2026-11-13T10:24:54.328Z`.
- Browser-created `dom_submitted` receipt `2026-11-13T10:24:55.078Z`.
- Test workspace: one event, zero Agent runs, zero review decisions.
- Production event feed unchanged before/after.
- Evidence: `live-notification-smoke.json` in the 0.3.23 evidence directory.

No receipt was manually inserted. No resend was attempted. The single durable
receipt does not by itself prove the browser never showed a duplicate; that and
the actual GPT response require user observation. This is not MCP review closure.

The user subsequently reported GPT's exact reply:
“已收到通知链路测试。事件 ID：258”. This establishes user-confirmed response
for this event, not a direct tool read of the Chat. The private evidence report
records this source explicitly. Absence of visible duplicates was not separately
confirmed, and no MCP review closure or approval is claimed.

## Rollback

Use only the 0.3.23 private backup for the five changed files, verify production
still matches this release's hashes, and require fresh idle checks before
restoring/restarting. Do not restore the receipt database or overwrite concurrent
work. Browser reload is required after any extension rollback.
