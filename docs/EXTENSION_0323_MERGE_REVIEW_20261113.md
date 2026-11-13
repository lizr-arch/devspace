# 0.3.23 scoped merge review

Owner: current chat-first notification release task. User authorized review,
commit and local merge; no push, backlog mutation or worktree cleanup authorized.

## Scope decision

The task branch also contains earlier dependency upgrades and an unused native
identity utility. Its dependency report explicitly retains unresolved release
blockers. Do not merge the entire task branch or implicitly accept that risk.

Prepare a platform-managed release worktree from current `main` (`d2bf1e3`),
cherry-pick only notification commits `4a71cc6` and `78e1d54`, then the current
0.3.23 UI/smoke/tests/docs/scripts commit. Preserve excluded commits on the
original feature branch. The release must leave package dependencies and lockfile
identical to main; adding the notification test command is in scope.

## Review findings

- Scope GET remains bearer authenticated; omitted Origin is allowed only for
  this read endpoint. Wrong Origin and Origin-less grant writes remain denied.
- Local consent is workspace/Chat/tab/nonce/revision/expiry scoped and checked
  before dispatch. Notification consent is not review approval.
- Management requires explicit route selection; refresh does not pump; destructive
  local controls disclose their effects and require confirmation.
- TEST_ONLY fixtures require hash-verified matching evidence. They attest to no
  Agent execution and request no review decision. Receipt state is never forged.
- DSH exact-binding prefix mismatch is known and disclosed, not repaired here.
- Historical feed and extension ledger are different sets. No deletion, replay,
  automatic approval or archival is included.

## Production integration safety

Production contains eight tracked deployment modifications owned by this task,
plus unrelated untracked `.devspace/` files that must remain untouched. Verify
every owned file against the 0.3.23 deployment manifest, record those exact files
in a production commit, then merge the scoped release. No stash/reset is needed.
The merge must not change deployed extension/Sidecar bytes or restart the service.
Compare deployed compiled Sidecar against an isolated build of the release tree.

Live smoke evidence is event 258 plus a real DOM receipt and the user's reported
GPT reply. This is not an independent agent review or an MCP review closure.

## Scoped release validation

Release branch: `release/devspace-coach-0323`, platform-managed worktree
`/Users/liz/.local/share/opencode/worktree/c16468/devspace-coach-0323-release`.
The three scoped cherry-picks are `e77a7a9`, `817bc23`, `c77d9ec`.
The second carries historical dependency-audit documents as well as notification
code; these are snapshots of the earlier feature tree, not an audit of unchanged
main dependencies. No dependency upgrade or risk acceptance is included.

- 184 browser test executions passed.
- Notification HTTP integration, Managed Sidecar, event-store and all 15 trusted
  route-principal cases passed with production node_modules.
- Isolated TypeScript build passed; compiled Sidecar and every extension file
  match the 0.3.23 deployment manifest byte-for-byte.
- `package-lock.json` is identical to pre-merge main; dependency and devDependency
  maps in package.json are also identical. Only a test command is added.
- Full unit command stopped at the external TriaRegna manifest test: “the repository
  default renderer must stay Compatibility” at `tria-task-integration.test.ts:536`.
  The same test failed identically against pre-merge production main. This release
  changes neither that test nor the external project. All 18 subsequent unit
  commands were run separately and passed. Full-suite green is NOT claimed.
- Evidence logs: `merge-browser-tests.log`, `merge-unit-tests.log`,
  `main-baseline-tria-test.log`, `merge-unit-remainder.log`,
  `merge-unit-remainder-results.json`, `merge-artifact-verification.json` under
  `/Users/liz/agy/evidence/DEVSPACE_EXTENSION_0323_20261113/`.

No backlog-management code was implemented or old notification state mutated.
