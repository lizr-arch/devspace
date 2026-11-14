# OpenCode requirement integration — release preparation

**Status: development candidate only; deployment and push are not authorized by
this document.** Keep production 0.3.25 and its existing connection, grants,
credentials, historical records, branches and worktrees unchanged.

## Reviewed scope

- Adds the opt-in native task journal `coach_opencode_task_runs` and `opencode`
  requirement source. No schema rewrite, historical import or sample production
  requirement; no new model runner or permissive review path.
- Requires full frozen TASK for requirement progress. Taskless messages remain
  communication only. ACCEPTED is not RUNNING, completion is not approval, and
  delivery requires independently tested/reviewed latest attempts and explicit
  per-criterion evidence.
- Sender is `runner.execute`, excluded in read-only mode. Recovery never POSTs;
  it validates the pinned directory/session and exact durable acceptance. The
  60-second projection freshness bound prevents indefinite stale RUNNING.
- Review found and hardened the two cross-store persistence gaps: exact retries
  reconcile Registry acceptance into the journal; already-frozen evidence is
  reused after a missing Registry completion even if the workspace has drifted.
  Identity validation precedes cached-evidence return. Background corruption
  stays fail-closed, and settlement checks shutdown before writing after awaits.
- Tests inject these gaps and workspace drift, verify post-commit visibility from
  a separate SQLite reader, replay/overlap denial, independent-test/report gates,
  review/delivery, rework, stale state, corruption and read-only exclusion.
- This is an implementing-agent review, **not** a claimed independent human or
  external-agent approval. No subagent was invoked for this preparation.

## Evidence and limits

Authoritative local evidence directory:
`/Users/liz/agy/evidence/DEVSPACE_OPENCODE_REQUIREMENT_E2E_20261114/`.

- `live-result.json`: actual authenticated local HTTP MCP → native model, RUNNING
  observation, isolated-service restart recovery, one native user prompt despite
  replay, independent tests (2 pass, exit 0), controlling-agent review and final
  COMPLETED requirement revision 2. No Web GPT initiation or TUI visibility claim.
- `release-review/`: final review regression/build logs and validation summary.
  The final crash-gap hardenings were made after the live snapshot; do not rewrite
  that snapshot or its hashes to imply the hardened revision was the live binary.
- Full unit status must preserve any interruption/failure. The existing external
  `tria-task-integration.test.ts:536` renderer assertion fails against the current
  `/Users/liz/agy/TriaRegna/project.godot`; do not modify that project to green this
  release. Any additional failures must be recorded and assessed separately.
- Final sweep found stale doctor schema/catalog pins and an untyped requirement
  task-array projection. Updated explicit writable/read-only tool expectations
  (including denial of requirement mutations in read-only mode) and typed the
  projection input; doctor and full typecheck then passed.
- A final read-only production check found main and tracked files unchanged but
  a different service Boot ID from the original live-test baseline. This session
  did not restart production; the cause is not established. Do not carry forward
  the old live-test boot as current, or claim continuous production uptime. The
  current identity is recorded in the private release-review validation record
  and must be rediscovered before any future deployment.
- Web GPT initiation, visible native window, production browser rendering and
  autonomous wakeup remain unaccepted. No fake REWORK was generated in the live
  happy-path test; rework is tested with isolated fixtures.

## Deployment gate — only after explicit user confirmation

1. Pin the reviewed candidate's full commit SHA and a clean intended source diff.
   Recheck production main rather than trusting historical IDs. Last observed
   production main was `669f6c3ffb9c7f9dbbb6172f36380e363221f6f5`; this is a
   historical comparison point, not permission to reset or overwrite anything.
2. Use a **new**, hash-pinned deployment plan/script. The 0.3.25 deploy script is
   incompatible with this additive table/runtime delta and must not be reused.
   Build to a fresh isolated output directory, compare the full runtime file
   inventory and reject unrelated drift. Preserve user work and untracked files.
3. Obtain fresh idle/concurrency evidence before merging, copying or stopping a
   service: jobs, in-flight MCP/HTTP, native operations/turns, children and locks.
   An unsettled operation or unknown POST is a blocker, never reason to resend.
   Never restart OpenCode, the production tunnel or unrelated sessions.
4. Before any mutation, privately back up exact production runtime/source files,
   extension if applicable, and consistent SQLite snapshots using SQLite backup
   (not copying live WAL files piecemeal). Record hashes and logical row inventories
   of existing events/evidence/reviews/requirements/runs/receipts/pairing/grants.
   Keep credentials out of prompts, public evidence and repository commits.
5. Merge the exact reviewed changes locally only after checking baseline and
   conflicts. No reset, push, branch/worktree deletion or cleanup. Keep the current
   production filesystem allowlist, connection URL, owner credential and grants;
   never copy the test state/credentials/runtime settings into production.
6. Opt-in native sending stays pinned to a freshly confirmed dedicated authorized
   session and canonical directory. Do not copy the isolated test session ID into
   production, select by recency, or expand roots/permissions to make it work. If
   existing authorization does not cover the intended target, stop and ask.
7. After the one approved service restart, verify fresh boot/schema/tool discovery,
   authenticated read-only MCP and HTTP, anonymous denial, Host/origin/security
   behavior, and preserved historical logical rows/grants/pairing. Initialization
   may add only the empty native journal; it must not seed or rewrite history.
8. Run only the explicitly approved real smoke, with independent test/review and
   exact receipts. Coordinate Web GPT host-specific acceptance separately. Release
   notes must distinguish production deployment from outstanding host gates.

## Code rollback — preserve data

- First stop new dispatch and reconcile accepted/unsettled operations. Never use
  old code to forget an uncertain send. Obtain fresh idle checks and authorization
  before a rollback restart; do not automatically retry deployment or model work.
- Restore only the exact backed-up runtime files after verifying no later edits.
  Preserve the additive native journal, all new requirement/evidence/review rows,
  pairing, grants and credential files. **Do not restore an old database snapshot,
  drop tables, reset Git or erase post-deployment work.**
- A rollback to 0.3.25 cannot project the new native requirement source correctly.
  Keep native requirement dispatch disabled and explicitly mark its progress view
  unsupported until the corrected candidate is installed. Do not reinterpret
  native rows as Codex work or report them as approved/completed without proof.
- Record the runtime/source discrepancy, restored hashes, fresh boot and health,
  preserved logical data and any blocked operations. Keep all backups, branches,
  worktrees and test evidence for investigation.

## Operator boundary

`scripts/prepare-opencode-requirement-e2e.py` is a historical one-off fixture
provisioner, **not a deploy/restart/recovery script**. It deliberately refuses the
existing paths. Do not replay it or create another session/tunnel to bypass a
stale connection. Discover current runtime identity and inspect durable evidence.
