# Requirement progress — candidate 0.3.25

Status: development and isolated validation. Not merged, deployed or verified in
the user's production browser. Production remains 0.3.24. No production records
have been registered, imported, archived, deleted or replayed by this work.

## User experience

Popup → **我的需求与进度**. Select an authorized project space; no silent selection
or new grants. Cards show the original registered title and description, project
name, real task/review progress, reviewed task results, delivery summary and next
step. Actual requested user actions sort first; completed requirements sort last.
Filters are page-local, clearly labeled, with separate requirement pagination.
Acceptance conditions are available on each card. Technical events and archive
previews are separately paginated inside collapsed diagnostics.
If the original ChatGPT conversation URL was explicitly registered, a “回到需求
对话” link opens it with no opener/referrer. Unknown conversation locations are
not guessed; no links are auto-opened or browser windows controlled.

No registered requirements: explain that the original conversation's assistant
must register the approved requirement. Old notifications do not populate cards.
Read failures clear stale progress and give retry guidance, not execution prompts.
Technical-data failure does not invalidate separately validated requirements.
No user-facing percentages are inferred from task counts or delivery receipts.
Scope selection displays the explicitly registered project name when all
requirements in that scope agree on it. Unregistered or ambiguously named spaces
keep their IDs; names and IDs outside the authorized scope are never exposed.

## Model-facing workflow

1. Read the user's request and clarify scope/acceptance if needed. Call
   `coach_requirement_register(workspaceId, spec)` with:
   - `requirementId`: stable ID, scoped to the workspace;
   - `title`, `description`: user-readable title and original approved requirement;
   - `projectName`: known project name, not inferred from a random directory;
   - optional `conversationUrl`: exact original `https://chatgpt.com/c/...` URL,
     only if known; unsupported/unknown host locations should be omitted;
   - `acceptance`: unique `{id, title}` conditions;
   - `taskIds` and complete `taskNames` mapping: explicitly required frozen-task
     identities and user-readable task names, up to 50.
2. Freeze full TASK documents and launch using existing authorized tools. Native
   CLI launches (including realtime continuation/rework) and shared/native App
   sends/rework automatically attach the operation to the registered task owner.
   A task ID belongs to only one requirement within a workspace. No suffix or
   timestamp heuristics. Registration itself does not start tasks or grant access.
3. Read `coach_requirement_progress(workspaceId, limit, offset)` to obtain current
   `revision` and evidence fingerprints. To explicitly attach a planned or legacy
   operation, use `coach_requirement_update` with `change.kind="link"`, a verified
   frozen `task`, `operationId` and source (`codex-cli` default or `codex-app`).
   Legacy imports require deliberate, evidenced association, never bulk guessing.
4. Only if a concrete user step is needed, record `change.kind="action"` with
   `message` and `reason`. When actually resolved, use `resolve_action` and a real
   resolution explanation. These metadata changes do not click Chrome, grant
   permissions, approve tasks or resume execution.
5. After independent task reviews, explicitly record `change.kind="deliver"`:
   user-readable `summary` plus one proof per acceptance criterion:
   `{criterionId, operationId, evidenceSha256, explanation}`. Each proof must point
   to a current linked passing task. All required tasks must be verified and
   APPROVED; unresolved user actions prevent delivery. This records assistant
   delivery acceptance, **not** fabricated human confirmation. If a condition
   actually needs human validation, request it and do not claim it occurred.

All updates require a stable mutation `operationId` and `expectedRevision`.
Identical retries return the original result; changed payloads or stale revisions
fail. Re-query before resolving conflicts. Requirement specs are immutable;
changed scope needs a separately approved requirement with new task IDs. Keep
previous records and their history rather than overwriting them.

## Progress rules

- No linked operation: not started.
- CLI RUNNING: processing. A running attempt directly following a recorded
  matching REWORK verdict: modifying. Repeated attempts alone do not imply repair.
- App PENDING/UNCERTAIN: unknown execution progress, never “running” from queue
  acceptance alone. Existing verified reply/journal and independent App review
  remain authoritative; no new App dispatch or review policy is introduced.
- Matching completed evidence without review: awaiting review.
- REWORK: revision required, not “currently fixing” until a later run starts.
- BLOCKED/FAILED: blocked; no invented claim that the user must authorize work.
- All tasks APPROVED: awaiting requirement acceptance, not completed.
- Explicit delivery after all gates: completed. Per-criterion explanations can
  be expanded in the card. Any subsequent link/action change
  invalidates that delivery revision. A new launch immediately removes old done.
- Newest **explicit link revision**, not event arrival time, owns each task slot.
  Older delayed results cannot replace a newer attempt. Missing/corrupt proof
  yields UNKNOWN or fails the read closed, never a false completed card.

CLI evidence is rehashed and matched against full workspace/operation/frozen-task
identity. Test-only packets cannot satisfy a task. App event SHA is recomputed
from the durable journal, task hash, exact thread/turn and request identity, and
must match its APPROVED receipt. Raw prompts, thread IDs, private packets, bearer
tokens and grant nonces are not returned. Only curated requirement metadata and
small linked-task state summaries are exposed.

## Storage and security

Three additive tables in the existing native event database:
`coach_requirements`, `coach_requirement_links`, `coach_requirement_changes`.
They do not rewrite historical events, reviews, grants, receipts or runs. Reads
run in SQLite transactions and issue SELECTs only. Writes use immediate
transactions, optimistic revisions and an append-only change journal. Capacity:
500 requirements/workspace and 5000 changes/requirement; no automatic cleanup.
Old runtimes ignore these additional tables; do not restore DB snapshots on
rollback. Metadata changes are workspace.write tools and absent in read-only
mode; progress remains workspace.read. Tool catalog/revision includes all three.

GET `/requirement-progress?workspaceId=<exact>&limit=50&offset=0` shares existing
bearer/Host/Origin and authorized scope enforcement with the backlog route.
Strict keys, duplicate-selector rejection, limits, no-store and denied POST.
Priority sorting occurs before pagination, so actionable requirements do not hide
behind unrelated earlier IDs. Pages are live snapshots, not a frozen cross-page
transaction; changes between page reads can move a requirement. Update progress
to re-read current state. Filter counts are local to the displayed page.
Missing tables fail closed (503); the GET path never initializes/migrates them.
The dedicated worker message `COACH_REQUIREMENT_PAGE` performs authenticated GET
only, with scope/schema/page validation and a bounded response. It never pumps,
reconciles storage, pairs, injects DOM, acknowledges or approves anything.

## Validation and release boundary

- `npm run test:coach:requirements`: model rules plus isolated SQLite lifecycle,
  idempotency/CAS, user actions, per-criterion evidence gates, corruption,
  current-vs-delayed attempts, CLI/App identity, multi-task requirements,
  real runner hook (no model or child), HTTP/worker scope and SELECT-only reads.
- `src/codex-agent-mcp.test.ts`: real MCP Client/InMemoryTransport registration,
  unauthorized workspace denial, idempotent action updates, actual fixture runner
  linkage, read-only catalog and progress persistence.
- Existing backlog and browser, runner, review, realtime and App regressions.
- Isolated Chrome renderer with mocked worker boundary exercises actual DOM,
  guidance, priority, filters, literal unsafe strings, error clearing and preview.
  It is **not** a production Chrome extension E2E result.
- Isolated TypeScript build. No claim of complete full-suite green; the known
  external TriaRegna renderer baseline failure is outside this task.

Release requires a new reviewed deployment, not the pinned 0.3.24 script. Back up
code and private database evidence, check idle, deploy all modified server/tools,
event-store and runner modules with the new helper plus matching extension,
restart safely, verify additive tables and existing logical records, then reload
Chrome. New MCP discovery must show the tools and new schema fingerprint. A real
registered requirement and its progress need production acceptance; no fake
completed requirement should be seeded to make the page appear populated.
