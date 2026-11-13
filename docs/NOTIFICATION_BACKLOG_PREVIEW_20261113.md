# Notification / review backlog: read-only candidate 0.3.24

Implementation-stage snapshot (before the subsequent user-approved release;
see `EXTENSION_RELEASE_0324_20261113.md` and its deployment evidence for release status).

Status at this snapshot: implemented and tested in isolated managed worktree; NOT deployed,
committed, merged or pushed. Production remains 0.3.23. No archival protocol or
database schema migration is included. No historical record was changed.

Branch: `feat/devspace-notification-backlog-preview`, based on main `1009586`.
Owner: current user-approved read-only backlog view / archive preview task.

## User entry

Popup → “通知与审核待办（只读 / 归档预览）” → dedicated extension page.
The page first reads local ledger metadata and the existing permitted scope;
it does not automatically select a workspace. Selecting a workspace reads one
server page (50 events). Explicit previous/next controls fetch additional pages.

The table keeps execution, delivery and review separate. Filters distinguish
server pending review, existing decisions, plan conflicts, test-only fixtures,
local pending and local out-of-scope records. All counts identify their source.
Local ledger metadata outside the current scope is visible, but its server
execution/review/receipt state remains UNKNOWN. It is not fetched by bypassing
scope or granting a new workspace. Missing from the current page is not missing
from the server. REWORK/BLOCKED is not task completion. Test-only is not Agent work.

## Read contract

- New GET `/notification-backlog?workspaceId=<exact>&limit=50&offset=0`.
- Existing loopback Host, Origin and bearer checks apply. Missing Origin is
  accepted for authenticated extension-worker GETs; wrong Origin is rejected.
- Requires a paired extension and an explicitly selected authorized workspace.
  Native store + receipt store required; old formats fail closed with 503.
- Strict query keys, no duplicate selectors; limit 1–50, offset 0–999999.
- Projects CLI and App events, immutable evidence hash, real run state or UNKNOWN,
  review/historical decision, and real DOM receipt time as independent metadata.
- Uses the existing event feed's delivery-workspace and immutable route-grant
  checks. Original execution identity is preserved for routed-in notifications.
- Test markers and notification type are projected from hash-verified evidence;
  integrity failure returns no partial page. No packet body, nonce, token,
  guardian metadata or Chat history is returned.
- SELECT-only query path; no new state store, writes, migrations or schema columns.
- `COACH_BACKLOG_LOCAL` reads raw storage directly and exposes only key/state/time/
  receiptState, capped at 1000 with explicit truncation. Counts cover the full ledger.
- New dedicated messages never call autoState (which can reconcile/write), pump,
  native pairing, grant/revoke, DOM injection or task execution.
- Snapshot times describe observational reads, not an atomic cross-store snapshot.

## Preview contract

Checkbox selection + mandatory reason generates local JSON with
`DEVSPACE_ARCHIVE_PREVIEW_V1`, `previewOnly:true`, `changesApplied:false`.
It freezes the selected metadata, exact identity and evidence fingerprint where
known, original states, proposed effect and warnings. Out-of-scope/local-only
records explicitly lack verified server state and fingerprints.

Refreshing, pagination, filtering, selection changes and reason edits invalidate
old previews. There is no execute-archive button, mutation HTTP endpoint, approval,
receipt fabrication, deletion or replay. Future archival requires a separately
reviewed authority/state/idempotency/audit protocol and explicit record-list consent.
Unarchiving must not implicitly authorize resending uncertain/sent notifications.

## Validation

- `npm run test:coach:backlog`: pure projection and preview cases, read-only worker
  messages, actual isolated SQLite + Sidecar HTTP integration.
- HTTP tests cover auth, wrong Origin, scope rejection, strict selectors, denied
  POST, >50 pagination without duplicates, CLI/App, review decisions, independent
  execution/receipt state, PLAN_CONFLICT and test-only identity, valid/stale route
  grants, hash tampering, no packet-body export, and unchanged contents of all
  event/run/review/evidence/receipt/grant tables across GET calls.
- The real worker inventory handlers are also exercised against that real
  isolated HTTP server, including authorized paging and out-of-scope rejection;
  no storage writes, native recovery or browser dispatch is permitted.
- Exact local identities retain App/DSH event namespaces. Ambiguous historical
  flat keys are not allowed to masquerade as a verified CLI delivery state.
- Existing 184 browser test executions passed; existing notification integration,
  Managed Sidecar and all 15 route-principal cases passed.
- Isolated `tsconfig.build.json` compilation and `git diff --check` passed.
- `scripts/test-notification-backlog-ui.mjs`: isolated Chrome 157 renderer,
  mocked extension-message boundary. Tests explicit workspace selection, identity
  rejection, literal unsafe text without HTML injection, test/outside preview,
  reason/selection/filter/page invalidation, server error, offline scope, narrow
  viewport, and only the three read messages. Not production extension E2E.
- Evidence: `/Users/liz/agy/evidence/DEVSPACE_BACKLOG_PREVIEW_20261113/`.
  Browser screenshots: `backlog-preview.png`, `backlog-offline-narrow.png`.

## Release boundary

Production deployment would require review of this candidate, backing up the
extension plus Sidecar source/JS and the new helper source/JS, fresh idle checks,
safe restart, read-only HTTP/security validation, and a user extension reload.
Do not reuse 0.3.23's deployment script unchanged: it does not include this new
helper module or new extension files. No deployment is performed by this task.

Known unrelated limits: DSH exact-binding prefix defect is unchanged; the earlier
full-unit TriaRegna renderer baseline failure is not fixed or reclassified here.
No claim of full unit-suite green or task-review closure is made.
