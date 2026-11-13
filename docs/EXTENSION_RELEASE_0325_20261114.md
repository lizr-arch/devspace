# Requirement progress 0.3.25 release

User authorized continuing review, backup, local merge and production deployment.
No push, branch/worktree removal, historical import, archive, delete, replay,
fabricated task execution/review, or permission expansion is authorized here.

Run the pinned `scripts/deploy-requirement-progress-0325.py --expected-release
<full-SHA>` once. It refuses an existing evidence directory. Source main baseline
is `43c3acf195ebc7ef3e944059dbb5e1b0fddf7010`. The full isolated JS build must
match production except exactly eight intended runtime modules. Back up the
extension, each runtime/source file, and consistent private SQLite snapshots.
Recheck idle/jobs/requests/runs/children before merge, runtime changes and restart.

New initialization adds three empty requirement tables and an index. Existing
logical rows must remain identical, including event/review/run/evidence/receipt/
grant data. Pairing and authorized scopes remain unchanged. No sample requirement
is seeded to imply real work occurred. New MCP discovery must add three tools.

Authoritative execution status, pinned commits, hashes and backups:
`/Users/liz/agy/evidence/DEVSPACE_EXTENSION_0325_20261114/deployment.json`.
Candidate tests: `/Users/liz/agy/evidence/DEVSPACE_REQUIREMENT_PROGRESS_20261114/`.
The implementation and honest completion gates are documented in
`REQUIREMENT_PROGRESS_20261114.md`.

After deployment, perform real authenticated read-only HTTP/security/health and
MCP discovery checks, verifying no state mutations. The user then reloads the
existing extension. An empty requirement list is expected until real requirements
are explicitly registered; historical notifications are not inferred requirements.
Real user registration/execution/acceptance remains a distinct production gate.

If incomplete, inspect evidence before any retry. Never reset Git or restore old
DB snapshots. Any code rollback requires fresh idle/concurrency/hash checks and
only the exact backed-up runtime files; retain the additive metadata tables and
all subsequent real records. The source/deployment discrepancy must be recorded.
