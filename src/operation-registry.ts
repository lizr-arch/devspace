import { createHash } from "node:crypto";
import { eq, desc, and, isNull } from "drizzle-orm";
import { openDatabase, type DatabaseHandle, type AppDatabase, type SqliteDatabase } from "./db/client.js";
import { operations, type OperationRow } from "./db/schema.js";

export interface OperationRecord {
  operationId: string;
  workspaceId: string | null;
  toolName: string;
  requestHash: string;
  status: "running" | "succeeded" | "failed";
  sideEffectApplied: boolean;
  result?: unknown;
  error?: unknown;
  accepted?: unknown;
  phase: "CREATED" | "POSTING" | "ACCEPTED" | "COMPLETED" | "FAILED" | "UNCERTAIN";
  createdAt: string;
  completedAt: string | null;
}

export type OperationStartOutcome =
  | { status: "new" }
  | { status: "replay"; result: unknown; record: OperationRecord }
  | { status: "in_progress"; record: OperationRecord }
  | { status: "retry_previous_failure"; record: OperationRecord };

export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalizeJson(v)).join(",")}]`;
  }
  const keys = Object.keys(value as Record<string, unknown>).sort();
  const pairs = keys.map(
    (k) =>
      `${JSON.stringify(k)}:${canonicalizeJson((value as Record<string, unknown>)[k])}`,
  );
  return `{${pairs.join(",")}}`;
}

export function computeRequestHash(toolName: string, input: unknown): string {
  const canonical = canonicalizeJson(input);
  return createHash("sha256")
    .update(`${toolName}:${canonical}`)
    .digest("hex");
}

export class OperationRegistry {
  private readonly handle: DatabaseHandle;
  private readonly db: AppDatabase;
  private readonly sqlite: SqliteDatabase;

  constructor(stateDir: string) {
    this.handle = openDatabase(stateDir);
    this.db = this.handle.db;
    this.sqlite = this.handle.sqlite;
  }

  recordStart(
    operationId: string,
    options: {
      workspaceId?: string;
      toolName: string;
      requestHash: string;
    },
  ): OperationStartOutcome {
    const existing = this.getOperation(operationId);
    if (existing) {
      if (existing.status === "succeeded") {
        return {
          status: "replay",
          result: existing.result,
          record: existing,
        };
      }
      if (existing.status === "running") {
        return {
          status: "in_progress",
          record: existing,
        };
      }
      if (existing.status === "failed") {
        // Reset to running to allow explicit retry
        const now = new Date().toISOString();
        this.db
          .update(operations)
          .set({
            status: "running",
            createdAt: now,
            completedAt: null,
            errorJson: null,
            resultJson: null,
          })
          .where(eq(operations.id, operationId))
          .run();
        return {
          status: "retry_previous_failure",
          record: existing,
        };
      }
    }

    const now = new Date().toISOString();
    this.db
      .insert(operations)
      .values({
        id: operationId,
        workspaceId: options.workspaceId ?? null,
        toolName: options.toolName,
        requestHash: options.requestHash,
        status: "running",
        sideEffectApplied: false,
        createdAt: now,
      })
      .run();

    return { status: "new" };
  }

  recordSuccess(
    operationId: string,
    result: unknown,
    sideEffectApplied = true,
  ): void {
    const now = new Date().toISOString();
    const resultJson = JSON.stringify(result);
    this.db
      .update(operations)
      .set({
        status: "succeeded",
        sideEffectApplied,
        resultJson,
        completedAt: now,
      })
      .where(eq(operations.id, operationId))
      .run();
  }

  recordAccepted(operationId: string, accepted: unknown): boolean {
    const result = this.db.update(operations).set({
      sideEffectApplied: true,
      resultJson: JSON.stringify({ __devspaceAccepted: accepted }),
    }).where(and(eq(operations.id, operationId), eq(operations.status, "running"), eq(operations.resultJson, JSON.stringify({__devspacePhase:"POSTING"})))).run();
    return result.changes === 1;
  }

  recordPostStarted(operationId: string): boolean {
    return this.db.update(operations).set({resultJson:JSON.stringify({__devspacePhase:"POSTING"})})
      .where(and(eq(operations.id,operationId),eq(operations.status,"running"),isNull(operations.resultJson))).run().changes===1;
  }

  recordTurnSuccess(operationId: string, userMessageId: string, result: unknown): boolean {
    return this.recordTurnTerminal(operationId, userMessageId, "succeeded", result, null);
  }

  recordTurnFailure(operationId: string, userMessageId: string, error: unknown): boolean {
    const errorJson = JSON.stringify(error instanceof Error
      ? { message: error.message, name: error.name, stack: error.stack } : error);
    return this.recordTurnTerminal(operationId, userMessageId, "failed", null, errorJson);
  }

  private recordTurnTerminal(operationId: string, userMessageId: string, status: "succeeded" | "failed", result: unknown, errorJson: string | null): boolean {
    const current = this.getOperation(operationId);
    const accepted = current?.accepted as { userMessageId?: string } | undefined;
    if (!current || current.status !== "running" || accepted?.userMessageId !== userMessageId) return false;
    const expectedJson = JSON.stringify({ __devspaceAccepted: current.accepted });
    const now = new Date().toISOString();
    const update = this.db.update(operations).set({
      status,
      resultJson: status === "succeeded" ? JSON.stringify(result) : expectedJson,
      errorJson,
      completedAt: now,
      sideEffectApplied: true,
    }).where(and(eq(operations.id, operationId), eq(operations.status, "running"), eq(operations.resultJson, expectedJson))).run();
    // A prior terminal transition or replacement acceptance wins; stale pollers
    // are never allowed to overwrite it.
    if (update.changes !== 1) return false;
    return true;
  }

  recordFailure(operationId: string, error: unknown): void {
    const now = new Date().toISOString();
    const errorJson = JSON.stringify(
      error instanceof Error
        ? { message: error.message, name: error.name, stack: error.stack }
        : error,
    );
    this.db
      .update(operations)
      .set({
        status: "failed",
        errorJson,
        completedAt: now,
      })
      .where(eq(operations.id, operationId))
      .run();
  }

  getOperation(operationId: string): OperationRecord | null {
    const row = this.db
      .select()
      .from(operations)
      .where(eq(operations.id, operationId))
      .get();

    if (!row) return null;
    return this.mapRow(row);
  }

  findRecentOperations(
    workspaceId?: string,
    limit = 20,
  ): OperationRecord[] {
    const query = workspaceId
      ? this.db
          .select()
          .from(operations)
          .where(eq(operations.workspaceId, workspaceId))
          .orderBy(desc(operations.createdAt))
          .limit(limit)
      : this.db
          .select()
          .from(operations)
          .orderBy(desc(operations.createdAt))
          .limit(limit);

    return query.all().map((row) => this.mapRow(row));
  }

  findOperationsByTool(toolName: string): OperationRecord[] {
    return this.db.select().from(operations).where(eq(operations.toolName, toolName))
      .orderBy(desc(operations.createdAt)).all().map((row) => this.mapRow(row));
  }

  close(): void {
    this.handle.close();
  }

  private mapRow(row: OperationRow): OperationRecord {
    let result: unknown;
    let error: unknown;
    if (row.resultJson) {
      try {
        result = JSON.parse(row.resultJson);
      } catch {
        result = row.resultJson;
      }
    }
    if (row.errorJson) {
      try {
        error = JSON.parse(row.errorJson);
      } catch {
        error = row.errorJson;
      }
    }
    const accepted = result && typeof result === "object" && "__devspaceAccepted" in result
      ? (result as { __devspaceAccepted: unknown }).__devspaceAccepted : undefined;
    const marker=result&&typeof result==="object"?(result as {__devspacePhase?:string}).__devspacePhase:undefined;
    const phase:OperationRecord["phase"]=row.status==="succeeded"?"COMPLETED":row.status==="failed"?"FAILED":accepted?"ACCEPTED":marker==="POSTING"?"UNCERTAIN":row.resultJson===null?"CREATED":"UNCERTAIN";
    return {
      operationId: row.id,
      workspaceId: row.workspaceId,
      toolName: row.toolName,
      requestHash: row.requestHash,
      status: row.status as "running" | "succeeded" | "failed",
      sideEffectApplied: Boolean(row.sideEffectApplied),
      result,
      accepted,
      phase,
      error,
      createdAt: row.createdAt,
      completedAt: row.completedAt,
    };
  }
}
