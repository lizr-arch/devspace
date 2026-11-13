# Coach 0.3.24 — read-only backlog release

User authorized review, commit, local merge and deployment after the candidate
passed validation. No push, real archival, deletion, notification replay, workspace
scope expansion, branch/worktree cleanup or DSH binding repair is included.

The implementation contract and test boundaries are recorded in
`NOTIFICATION_BACKLOG_PREVIEW_20261113.md` (an implementation-stage snapshot).

## Release plan and evidence

- Pin the release commit on `feat/devspace-notification-backlog-preview`.
- Isolated build using production dependencies; dependency lock/maps unchanged.
- Confirm production `main` is `1009586` with no tracked WIP and the deployed
  0.3.23 file hashes unchanged. Preserve unrelated untracked files by exact hash.
- Fresh idle checks: monitor jobs/in-flight requests, RUNNING Agent records,
  direct service child processes. Never clear historical operations to pass checks.
- Back up the full extension plus old Sidecar source/JS, record absent new helper
  files, and create private consistent event/receipt snapshots (not for restore).
- Merge the pinned candidate; deploy only the compiled Sidecar and new helper.
  Git merge supplies the matching extension and source files.
- Restart normally via launchd only after rechecking idle. Verify health, files,
  unchanged pairing token, and logical fingerprints of event/run/review/evidence/
  receipt/grant stores. No database restore or manual receipt/decision creation.
- Real read-only HTTP checks must then establish authenticated paging, scope
  denial, wrong-Origin/no-auth rejection, no-store, denied POST and unchanged data.

Execution tool: `scripts/deploy-backlog-preview-0324.py --expected-release <SHA>`.
It refuses replay once evidence exists and stops rather than reset Git or restore
database snapshots if an operation has an uncertain outcome.

Authoritative executed commit IDs, file hashes, backup/archive and status:
`/Users/liz/agy/evidence/DEVSPACE_EXTENSION_0324_20261113/deployment.json`.
Security/health/read-only results are recorded separately in the same directory.
The existence of this source document alone is NOT evidence of deployment.

## Browser gate

After deployment is verified, the user must reload the existing production
extension `bapcebjlgncogfpgbhllioaichcldkbl` and confirm v0.3.24. No re-pairing or
re-authorization is expected. Open popup → 通知与审核待办（只读 / 归档预览）.
The page does not choose a workspace automatically and contains no execute button.
Seeing server data plus a preview in the user's browser remains a separate
user-confirmation boundary, not something the isolated renderer tests prove.

## Rollback boundary

Before rollback, inspect deployment status, current file hashes, concurrent WIP
and fresh idle conditions. Restore only extension/Sidecar/helper runtime files
from this release's private backup; new files have `before:null` and may be removed
only if still identical to this deployment and the exact list is approved.
Do not reset/force Git history, remove worktrees, or restore old DB snapshots.
Any rollback leaves a visible source/deployment discrepancy to reconcile explicitly.
Restart safely and reload the browser after code rollback; never replay notifications.

Known unrelated limits remain: DSH exact-binding prefix mismatch and the previously
reproduced external TriaRegna renderer-test baseline failure. Targeted regressions
and rendering are not a claim of complete task-review E2E or full-suite green.
