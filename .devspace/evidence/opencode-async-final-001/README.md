# OpenCode Async Final 001 — evidence and blockers

**Verdict: BLOCKED.** This is implementation and targeted-test evidence only. No real DevSpace/Web GPT long-task E2E was run or simulated.

## Scope implemented on the task branch

- One shared pinned-session send lock is stored in the service `ServerContext` and acquired before any async preflight check. It remains held through the native POST and durable acceptance receipt.
- Recovery is started once by `createServerWithOwnedState`, not by per-connection `createMcpServer`/tool registration. Its bounded settlement loops stop on server shutdown or after 30 minutes.
- Recovery enumerates relevant operations and validates persisted workspace ID, canonical workspace/configured/accepted directories, pinned Session ID, current native Session identity and exact accepted user message ID. It never sends a prompt.
- Registry phase is persisted in existing operation fields: `CREATED` (no POST marker), `POSTING` (exposed as `UNCERTAIN` until exact acceptance is persisted), `ACCEPTED`, `COMPLETED`, or `FAILED`. An ambiguous boundary remains `ACCEPTED`; observation separately reports a read-only assessment.
- Acceptance persistence includes workspace, canonical directory, Session ID, exact user message ID and model identity. Terminal settlement uses a conditional update matching the exact persisted acceptance and running status; duplicate/late settlement cannot replace a terminal result.
- Transport failure after POST begins does not become `FAILED` and cannot be retried by the same operation ID. Explicit native 400 rejection is terminal; a missing/unknown POST outcome remains non-resendable.
- Equal-timestamp adjacent user messages are treated as ambiguous rather than guessing turn attribution.

## Verification performed

- `npx tsc --noEmit -p tsconfig.json` — PASS.
- `npx tsc --noEmit -p tsconfig.build.json` — PASS.
- `node --import tsx --test src/opencode-session-adapter.test.ts src/operation-registry.test.ts` — PASS, 8 tests, including timestamp/interleaving boundaries, phase transitions, compare-and-set duplicate protection and durable reopen with exact message/model identity.
- `npm run build` — PASS (Vite emitted its existing large-chunk advisory).
- `git diff --check` — PASS.

## Required live E2E — BLOCKED / NOT RUN

This execution host exposes local repository/file/shell tools only; it does not expose a real Web GPT DevSpace MCP connection or its `opencode_test_session_send`, `opencode_session_observe`, and `query_operation` tools. No isolated DevSpace test service credentials/runtime were supplied or started. Production LaunchAgent, Cloudflare, and other worktrees were not touched.

Consequently there is no truthful live `ACCEPTED`/`COMPLETED` receipt, no real intermediate observation, no restart recovery observation, no measured POST/settlement latency, and no live duplicate-delivery count. Message IDs: **N/A (no E2E submitted)**. Duplicate POST: **not tested live**. Web GPT MCP intermediate visibility: **BLOCKED**. Do not treat the local adapter/Registry tests as a substitute for any of these acceptance criteria.

## Final acceptance status

`BLOCKED` until an authorized isolated DevSpace MCP runtime and actual Web GPT host perform the long-task observation and restart-recovery sequence, retain raw request/response/message/Registry evidence, and verify that the same native user message ID is settled without a second POST.
