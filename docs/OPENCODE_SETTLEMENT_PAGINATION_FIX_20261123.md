# OpenCode completion pagination fix

## Verified cause

`TR-EXPERT-AB-001-A-send-20261123-v1` has a durable accepted user
`msg_2073398a0001bTE3tPYpEw8S6e`. The default native message page contained 50
recent messages, including terminal assistant `msg_20740ee61001B7RDLgqCQkeQE0`,
but not the accepted user. The previous adapter discarded response cursors,
so `inspectTurn` returned pending until the settlement window expired.

The native Session succeeded, while the task journal remained UNCERTAIN with
no completion event. This is not Git permission failure. The paired-extension
notification grant is distinct from the legacy trusted-owner route verifier.

## Changes

- Read messages oldest-first in pages of 50, following only native opaque
  `cursor.next` values. Do not combine subsequent cursor requests with `order`.
- Fail closed on page errors, invalid/repeated cursors, overlapping message IDs
  or more than 200 pages. Never accept partial history as completion evidence.
- Use the same exact accepted-user/next-user boundary in `waitForTurn` and
  background settlement. Do not attach a later task's response.
- Preserve existing read-only, bounded recent-message Session observation.
  For a requested accepted operation, additionally report exact turn status,
  task state, completion event ID and `NATIVE_COMPLETED_EVIDENCE_NOT_FROZEN`.
  Observation does not settle, send, write an ACK or create review evidence.
- Report sanitized settlement error codes and window expiry in service logs;
  do not print raw CLI errors or credentials. Repeated identical errors within
  one settlement attempt are suppressed.
- Startup/exact-request recovery must not capture a previously completed turn's
  unfrozen worktree. If native completion predates the recovery observer, retain
  UNCERTAIN and log `OPENCODE_TASK_RECOVERY_REQUIRES_EVIDENCE_RECONCILIATION`.
  Already-frozen events can reconcile Registry success without recapture;
  still-running native turns can finish under the recovered observer.

## Verification

- `npm run typecheck`
- `npm run test:opencode:discovery`
- `npm run test:opencode:managed`
- `npm run test:opencode:contract`
- `npm run test:opencode:requirements`
- `npm run build`
- `git diff --check`

Adapter regression: 122 messages spanning three pages, opaque cursor encoding,
later-user isolation, interrupted-page errors, repeated cursors, overlaps,
ambiguous turns and incomplete terminal markers.

Managed MCP fixture regression: restart recovery reads a transcript of 112
messages, produces one completion event and frozen evidence, and replays the
original operation without another native POST or replacing evidence.
Fixture review/ACK records are not real Web GPT acceptance.

The fixed adapter was also run read-only against the exact live accepted user
above and returned `completed` with the exact final assistant ID. No native
prompt, task settlement, ACK or production restart was performed by this check.

## Release and old-task recovery boundaries

This document is not a production deployment receipt. Source/test completion
does not mean the already-running DevSpace process loaded the fix.

Before deploying, audit unresolved accepted operations. In particular, this old task has no
frozen completion evidence. A new snapshot of the current worktree must not
be represented as an immutable snapshot captured at native completion time.
Reconcile the actual report, Git state and subsequent activity first. If the
original state cannot be established, retain the gap explicitly; do not forge
an event, replay the task, or silently mark it approved.
The recovery fence above enforces this boundary for already-completed turns;
it does not itself reconcile missing historical evidence.

No automatic indefinite retry, new task-recovery API, permission expansion,
trusted-route verifier, extension delivery or real Web GPT wakeup/ACK acceptance
is claimed by this fix. Existing restart/exact-request recovery now benefits
from correct pagination; the original 30-minute settlement window remains.
