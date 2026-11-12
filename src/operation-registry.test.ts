import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  OperationRegistry,
  canonicalizeJson,
  computeRequestHash,
} from "./operation-registry.js";

test("OperationRegistry idempotency lifecycle", async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "devspace-op-test-"));
  const registry = new OperationRegistry(stateDir);

  t.after(() => {
    registry.close();
    rmSync(stateDir, { recursive: true, force: true });
  });

  await t.test("canonicalizeJson and computeRequestHash are deterministic", () => {
    const objA = { b: 2, a: 1, nested: { y: "hello", x: [1, 2] } };
    const objB = { nested: { x: [1, 2], y: "hello" }, a: 1, b: 2 };
    assert.equal(canonicalizeJson(objA), canonicalizeJson(objB));
    assert.equal(
      computeRequestHash("write_file", objA),
      computeRequestHash("write_file", objB),
    );
  });

  await t.test("records new operation and allows replay on success", () => {
    const opId = "op-test-123";
    const reqHash = computeRequestHash("write_file", { path: "a.txt" });

    const outcome1 = registry.recordStart(opId, {
      workspaceId: "ws-1",
      toolName: "write_file",
      requestHash: reqHash,
    });
    assert.equal(outcome1.status, "new");

    const inProgress = registry.recordStart(opId, {
      workspaceId: "ws-1",
      toolName: "write_file",
      requestHash: reqHash,
    });
    assert.equal(inProgress.status, "in_progress");

    const successResult = { written: true, bytes: 42 };
    registry.recordSuccess(opId, successResult, true);

    const outcome2 = registry.recordStart(opId, {
      workspaceId: "ws-1",
      toolName: "write_file",
      requestHash: reqHash,
    });
    assert.equal(outcome2.status, "replay");
    if (outcome2.status === "replay") {
      assert.deepEqual(outcome2.result, successResult);
      assert.equal(outcome2.record.sideEffectApplied, true);
    }
  });

  await t.test("persists exact native acceptance without marking completion", () => {
    const opId = "op-native-accepted";
    registry.recordStart(opId, { workspaceId: "ws-1", toolName: "opencode_test_session_send", requestHash: "hash" });
    assert.equal(registry.getOperation(opId)?.phase, "CREATED");
    assert.equal(registry.recordPostStarted(opId), true);
    assert.equal(registry.getOperation(opId)?.phase, "UNCERTAIN");
    assert.equal(registry.recordAccepted(opId, { workspaceId: "ws-1", directory: "/authorized", sessionId: "ses_exact", userMessageId: "msg_native_exact", model: { providerID: "openai", id: "gpt-6-luna" } }), true);
    const record = registry.getOperation(opId);
    assert.equal(record?.status, "running");
    assert.equal(record?.sideEffectApplied, true);
    assert.deepEqual(record?.accepted, { workspaceId: "ws-1", directory: "/authorized", sessionId: "ses_exact", userMessageId: "msg_native_exact", model: { providerID: "openai", id: "gpt-6-luna" } });
    assert.equal(record?.phase, "ACCEPTED");
    assert.equal(registry.recordAccepted(opId, { userMessageId: "duplicate" }), false, "acceptance can only be recorded once from CREATED");
    assert.equal(registry.recordTurnSuccess(opId, "wrong_message", { done: true }), false, "terminal receipt must match exact accepted native ID");
    assert.equal(registry.recordTurnSuccess(opId, "msg_native_exact", { assistantMessageId: "msg_assistant_exact" }), true);
    assert.equal(registry.recordTurnFailure(opId, "msg_native_exact", { code: "late" }), false, "duplicate/late settlement cannot overwrite terminal state");
    assert.deepEqual(registry.getOperation(opId)?.result, { assistantMessageId: "msg_assistant_exact" });
    assert.equal(registry.getOperation(opId)?.phase, "COMPLETED");
  });

  await t.test("reopens exact accepted message and model identity after registry restart", () => {
    const durableDir = mkdtempSync(join(tmpdir(), "devspace-op-restart-"));
    const before = new OperationRegistry(durableDir);
    before.recordStart("op-restart-exact", { workspaceId: "ws-restart", toolName: "opencode_test_session_send", requestHash: "hash" });
    before.recordPostStarted("op-restart-exact");
    before.recordAccepted("op-restart-exact", { workspaceId: "ws-restart", directory: "/authorized", sessionId: "ses_restart", userMessageId: "msg_restart_exact", model: { providerID: "openai", id: "gpt-6-luna", variant: "medium" } });
    before.close();
    const after = new OperationRegistry(durableDir);
    try {
      assert.equal(after.getOperation("op-restart-exact")?.phase, "ACCEPTED");
      assert.deepEqual(after.getOperation("op-restart-exact")?.accepted, { workspaceId: "ws-restart", directory: "/authorized", sessionId: "ses_restart", userMessageId: "msg_restart_exact", model: { providerID: "openai", id: "gpt-6-luna", variant: "medium" } });
      assert.equal(after.recordTurnSuccess("op-restart-exact", "msg_restart_exact", { assistantMessageId: "msg_restart_reply" }), true);
      assert.equal(after.getOperation("op-restart-exact")?.phase, "COMPLETED");
    } finally {
      after.close();
      rmSync(durableDir, { recursive: true, force: true });
    }
  });

  await t.test("handles failure and allows retry", () => {
    const opId = "op-fail-456";
    const reqHash = computeRequestHash("git_commit", { message: "test" });

    registry.recordStart(opId, {
      workspaceId: "ws-1",
      toolName: "git_commit",
      requestHash: reqHash,
    });

    registry.recordFailure(opId, new Error("Git lock failed"));

    const retrieved = registry.getOperation(opId);
    assert.equal(retrieved?.status, "failed");
    assert.equal(
      (retrieved?.error as { message: string })?.message,
      "Git lock failed",
    );

    const retryOutcome = registry.recordStart(opId, {
      workspaceId: "ws-1",
      toolName: "git_commit",
      requestHash: reqHash,
    });
    assert.equal(retryOutcome.status, "retry_previous_failure");
  });

  await t.test("findRecentOperations lists recent records", () => {
    const recent = registry.findRecentOperations("ws-1", 10);
    assert.equal(recent.length >= 2, true);
  });
});
