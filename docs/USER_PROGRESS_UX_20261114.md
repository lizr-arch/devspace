# User progress UX — candidate 0.3.25

This is the earlier UI-only design snapshot. The subsequent implementation adds
the requirement data contract and CLI/App linkage; authoritative current design
and test boundaries: `REQUIREMENT_PROGRESS_20261114.md`.

Development only; not deployed. Reuses the existing read-only messages and scope.
No server change, migration, new authorization, task execution or data mutation.

The popup now links to “我的需求与进度”. First-use guidance explains selecting a
space, reading progress and returning to the original conversation to submit or
clarify requirements. Scope IDs remain visible because the endpoint supplies no
trusted project names; no guessed names or automatic selection are introduced.

Primary cards include recorded progress, next-step advice and a reference ID.
They deliberately say the user-readable requirement name is unavailable. These
are task records, not deduplicated requirements or a complete requirement list.
The UI shows page-local counts, never invented completion percentages. All
historical/local-only and test-only rows remain in collapsed technical details.
Diagnostic filters affect only the diagnostic table, not the primary cards.

APPROVED means this task has a passing review, not full requirement delivery.
REWORK does not imply repairs have started. BLOCKED does not establish that user
authorization is required. RUNNING/COMPLETED/FAILED use actual execution records;
sent/DOM receipts never imply progress. Unknown states remain unknown. Error,
no-selection, empty-page and test-only states provide concrete, cautious guidance.
Refresh errors clear cards rather than retain stale claims. Suggested actions are
advice, not task dispatch buttons or claims of automatic orchestration.

Limit: requirement titles, task-to-requirement links, user action reasons and
delivery summaries are not available from this inventory endpoint. Accurate
requirement-level tracking requires a separate data contract, not cosmetic
inference from operation IDs. This candidate does not claim to solve that layer.

Validation: model tests cover delivery independence, test/local exclusion,
review/historical decisions and execution states. Isolated Chrome rendering
checks default collapsed details, first-use guidance, primary cards, exclusion
of test records, stale-card clearing on failure, narrow layout and existing
preview behavior. This is not production extension E2E.
