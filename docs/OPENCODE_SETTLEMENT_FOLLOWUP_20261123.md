# OpenCode settlement follow-up

## Scope and facts

The previously deployed pagination fix addresses accepted user messages falling
outside the default 50-message page. It is not replaced by this patch.

The real A/B accepted and final models both include `variant: "default"`.
Their failures must not be attributed to variant mismatch. Their current
recovery fence remains in force: there is no contemporaneous immutable source
snapshot, so a restart must not fabricate one.

## Changes

- Use one strict model identity predicate in both Session selection and turn
  settlement. Only omitted variant and explicit `default` are equivalent,
  matching the native API behavior already supported by Session creation.
  Provider, model ID, other variants, malformed fields and unknown model fields
  still fail closed. This fixes an independent settlement inconsistency, not
  a newly proven historical A/B cause.
- Persist the first and latest bounded settlement error codes and observation
  times in a separate task-scoped diagnostic table. Never store raw exceptions,
  prompts, CLI output or credentials. Keep existing task rows and bindings
  unchanged by migration; terminal tasks cannot be downgraded or receive late
  diagnostic writes.
- Expose the persisted diagnostic in the existing read-only running-task
  observation. The first failure remains available after a later recovery hold
  or store reopen. These records describe observations made after installation,
  not reconstructed errors from old deployments.
- Keep report validity separate from native completion. A missing or invalid
  report is recorded as a review finding; it must not silently lose a completed
  native turn or turn into review approval.

## Regression coverage

The managed in-memory MCP test exercises native completion across multiple
pages, historical recovery holds, an actual model mismatch followed by an
omitted default variant, event creation despite a missing report, immutable
evidence, store reopen, and no repeated POST. No live browser or Web GPT ACK
is simulated as production evidence.

The diagnostic test starts from the old table schema, repeats initialization,
checks first-error retention, bounded machine codes, workspace isolation,
unchanged binding/acceptance, and terminal immutability. Model predicate tests
cover equivalence in both directions and fail-closed mismatches.

## Explicit non-goals

No DSH verifier, browser grant, consent, ACK, review, A/B report or historical
completion event is changed. This patch does not provide historical evidence
reconciliation, deploy itself or establish live Web GPT notification acceptance.
Deployment requires rebuilding and shipping all changed runtime modules and
the additive diagnostic-table migration; the previous two-file release script
must not be reused for this patch.
