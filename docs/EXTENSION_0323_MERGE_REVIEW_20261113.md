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
