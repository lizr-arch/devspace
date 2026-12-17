import {
  execFileSync,
  spawn,
  type ChildProcessByStdio,
} from "node:child_process";
import {
  JobResourceLocks,
  sharedResourceLocks,
} from "./job-resource-locks.js";
import {
  previewJobRetention,
  type JobRetentionPreview,
} from "./job-retention.js";
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, dirname, delimiter } from "node:path";
import type { Readable } from "node:stream";
import {
  createRunnerSpawnSpec,
  DEFAULT_JOB_TIMEOUT_SECONDS,
  MAX_CONCURRENT_JOBS,
  MAX_JOB_OUTPUT_BYTES,
  MAX_JOB_TIMEOUT_SECONDS,
  RUNNER_NAMES,
  RunnerRegistry,
  validateRunnerArguments,
  type RunnerName,
} from "./runner-registry.js";
import { ArtifactLedger, type ArtifactBaseline } from "./artifact-ledger.js";
import { validateGodotEditorImportArguments } from "./runner-validation.js";

import {
  JOB_RUNNERS,
  type JobRunner,
  DEFAULT_POLL_BYTES,
  MAX_POLL_BYTES,
  DEFAULT_WAIT_SECONDS,
  MAX_WAIT_SECONDS,
  DEFAULT_WAIT_OUTPUT_BYTES,
  MAX_WAIT_OUTPUT_BYTES,
  DEFAULT_LIST_JOBS_LIMIT,
  MAX_LIST_JOBS_LIMIT,
  VENV_CANDIDATES,
  type WorkspacePytestInvocation,
  resolveWorkspacePytestInvocation,
  type JobStatus,
  type JobArtifactStatus,
  type JobErrorCode,
  type PersistedJob,
  type LiveJob,
  type StartJobInput,
  type JobSnapshot,
  type ListJobsOptions,
  type BackgroundJobMonitorSnapshot,
  failureCode,
  validatedJobEnvironment,
  isTerminal,
  isSettled,
  validateWaitArguments,
  encodeOutputCursor,
  decodeOutputCursor,
  processSignalTarget,
  processGroupContainsToken,
  isPermissionError,
  validateJobId,
} from "./background-jobs-types.js";

export {
  JOB_RUNNERS,
  type JobRunner,
  DEFAULT_JOB_TIMEOUT_SECONDS,
  MAX_CONCURRENT_JOBS,
  MAX_JOB_OUTPUT_BYTES,
  MAX_JOB_TIMEOUT_SECONDS,
  DEFAULT_POLL_BYTES,
  MAX_POLL_BYTES,
  DEFAULT_WAIT_SECONDS,
  MAX_WAIT_SECONDS,
  DEFAULT_WAIT_OUTPUT_BYTES,
  MAX_WAIT_OUTPUT_BYTES,
  DEFAULT_LIST_JOBS_LIMIT,
  MAX_LIST_JOBS_LIMIT,
  type WorkspacePytestInvocation,
  resolveWorkspacePytestInvocation,
  type JobStatus,
  type JobArtifactStatus,
  type JobErrorCode,
  type StartJobInput,
  type JobSnapshot,
  type ListJobsOptions,
  type BackgroundJobMonitorSnapshot,
};

/**
 * Upper bound on settled (succeeded) job records kept in memory.
 *
 * Job metadata must survive restarts, but an unbounded in-memory registry grows
 * with the lifetime of the installation. Records that need recovery (running,
 * cancelling, cleanup-pending, artifact-pending) and every non-succeeded record
 * are always loaded; only the newest settled successes are subject to this cap.
 * Older records stay on disk and remain visible to the retention preview.
 */
const MAX_LOADED_SETTLED_JOBS = 500;

export class BackgroundJobManager {
  private readonly jobs = new Map<string, LiveJob>();
  private readonly waiters = new Map<string, Set<() => void>>();
  private readonly jobsDir: string;
  // Shared with the declared-task path so a project_task build cannot race a
  // background job in the same workspace.
  private readonly resourceLocks = sharedResourceLocks;
  private initialized = false;
  private closed = false;

  constructor(
    private readonly stateDir: string,
    private readonly runners = new RunnerRegistry(),
    private readonly artifacts = new ArtifactLedger(stateDir),
  ) {
    this.jobsDir = join(stateDir, "jobs");
  }

  async start(input: StartJobInput): Promise<JobSnapshot> {
    this.initialize();
    if (this.runningCount() >= MAX_CONCURRENT_JOBS) {
      throw new Error(
        `At most ${MAX_CONCURRENT_JOBS} background jobs may run concurrently.`,
      );
    }
    const definition = this.runners.getDefinition(input.runner);
    if (this.runningCount(input.runner) >= definition.maxConcurrent) {
      throw new Error(
        `At most ${definition.maxConcurrent} ${input.runner} job(s) may run concurrently.`,
      );
    }
    if (input.godotEditorImport === true) {
      if (input.runner !== "godot-mono") {
        throw new Error(
          "RUNNER_ARGUMENT_REJECTED: Godot editor import requires the godot-mono runner.",
        );
      }
      validateGodotEditorImportArguments(input.args, {
        workspaceRoot: input.workspaceRoot,
        workingDirectory: input.workingDirectory,
      });
    } else if (
      input.allowNonHeadlessGodot === true &&
      input.captureProfile !== undefined
    ) {
      /**
       * GPU capture escape hatch.
       *
       * `--headless` makes Godot use the dummy renderer, so a capture profile
       * that must write a PNG can never be headless. The operator opts in via
       * `godotCapture.allowGpuCapture`; `start_capture` is the only caller that
       * sets the flag, and only for a validated workspace-local profile.
       *
       * Everything else in the runner policy still applies: we validate the
       * same argument vector with the headless flag appended, so the
       * no-editor, no-network, workspace-containment and action-policy checks
       * all still run. The spawned process keeps the operator's real argv.
       */
      this.runners.validateArguments(
        input.runner,
        [...input.args, "--headless"],
        {
          workspaceRoot: input.workspaceRoot,
          workingDirectory: input.workingDirectory,
        },
      );
    } else {
      this.runners.validateArguments(input.runner, input.args, {
        workspaceRoot: input.workspaceRoot,
        workingDirectory: input.workingDirectory,
      });
    }
    const timeoutSeconds =
      input.timeoutSeconds ?? definition.defaultTimeoutSeconds;
    if (
      !Number.isInteger(timeoutSeconds) ||
      timeoutSeconds < 1 ||
      timeoutSeconds > definition.maxTimeoutSeconds
    ) {
      throw new Error(
        `timeoutSeconds must be between 1 and ${definition.maxTimeoutSeconds} for ${input.runner}.`,
      );
    }
    if (input.label !== undefined && input.label.length > 200) {
      throw new Error("Job label must be at most 200 characters.");
    }

    const workspacePytest =
      input.runner === "pytest"
        ? resolveWorkspacePytestInvocation(
            input.workspaceRoot,
            process.platform,
          )
        : undefined;
    const resolvedRunner = workspacePytest
      ? await this.runners.resolveExecutable(
          input.runner,
          workspacePytest.executable,
          [...workspacePytest.argsPrefix, "--version"],
        )
      : await this.runners.resolve(input.runner);
    const artifactBaseline = input.artifactRoots
      ? this.artifacts.captureBaseline(input.workspaceRoot, input.artifactRoots)
      : undefined;
    const jobId = `job_${randomUUID()}`;
    const job: LiveJob = {
      jobId,
      workspaceId: input.workspaceId,
      workspaceRoot: input.workspaceRoot,
      workingDirectory: input.workingDirectory,
      runner: input.runner,
      runnerVersion: resolvedRunner.version,
      args: [...input.args],
      label: input.label,
      status: "running",
      startedAt: new Date().toISOString(),
      timeoutSeconds,
      maxOutputBytes: definition.maxOutputBytes,
      outputBytes: 0,
      outputTruncated: false,
      artifactRoots: artifactBaseline?.roots,
      artifactStatus: artifactBaseline ? "pending" : "none",
      artifactCount: 0,
      artifactBaseline,
      captureProfile: input.captureProfile,
    };

    // Take the workspace / Godot-cache locks before the process exists. A
    // rejected acquisition must not leave a half-started job behind.
    const lockRequests = JobResourceLocks.requestsFor({
      runner: input.runner,
      workspaceRoot: input.workspaceRoot,
      godotEditorImport: input.godotEditorImport === true,
    });
    this.resourceLocks.acquire({
      jobId,
      runner: input.runner,
      workspaceRoot: input.workspaceRoot,
      requests: lockRequests,
    });

    writeFileSync(this.logPath(jobId), "", { mode: 0o600 });
    this.jobs.set(jobId, job);
    this.persist(job);

    try {
      const processToken = randomUUID();

      let executable = resolvedRunner.executable;
      let args = input.args;
      const env: Record<string, string> = {
        ...resolvedRunner.environment,
        ...validatedJobEnvironment(input.environment),
        DEVSPACE_JOB_ID: jobId,
        DEVSPACE_PROCESS_TOKEN: processToken,
      };

      if (workspacePytest) {
        executable = workspacePytest.executable;
        args = [...workspacePytest.argsPrefix, ...input.args];
        env.VIRTUAL_ENV = workspacePytest.venvRoot;
        const pathKey =
          Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
        env[pathKey] = [workspacePytest.venvScripts, env[pathKey] ?? ""].join(
          delimiter,
        );
      }

      const invocation = createRunnerSpawnSpec(executable, args);
      const child = spawn(invocation.command, invocation.args, {
        cwd: input.workingDirectory,
        env,
        detached: process.platform !== "win32",
        shell: invocation.shell,
        stdio: ["ignore", "pipe", "pipe"],
      });
      job.child = child;
      if (child.pid) {
        job.processId = child.pid;
        job.processGroupId =
          process.platform === "win32" ? undefined : child.pid;
        job.processPlatform = process.platform;
        job.processToken = processToken;
        job.processCleanupPending = true;
        this.persist(job);
      }
      child.stdout.on("data", (chunk: Buffer | string) =>
        this.appendOutput(job, chunk),
      );
      child.stderr.on("data", (chunk: Buffer | string) =>
        this.appendOutput(job, chunk),
      );
      child.once("error", (error) => {
        job.errorCode = failureCode(job);
        job.error = `${job.errorCode}: ${error.message}`;
        if (!child.pid && !isTerminal(job.status)) {
          this.finalizeSpawnFailure(job);
        }
      });
      child.once("exit", (code, signal) => {
        this.finalize(job, code, signal);
      });
      job.timeoutHandle = setTimeout(() => {
        if (job.status !== "running") return;
        job.timeoutRequested = true;
        job.status = "cancelling";
        this.persist(job);
        this.notifyWaiters(job.jobId);
        this.terminate(job);
      }, timeoutSeconds * 1000);
    } catch (error) {
      job.status = "failed";
      job.endedAt = new Date().toISOString();
      job.errorCode = failureCode(job);
      const reason = error instanceof Error ? error.message : String(error);
      job.error = `${job.errorCode}: ${reason}`;
      this.persist(job);
      void this.finalizeArtifacts(job);
      this.notifyWaiters(job.jobId);
      throw error;
    }

    return snapshotWithCursor(job);
  }

  poll(
    jobId: string,
    offsetBytes = 0,
    maxBytes = DEFAULT_POLL_BYTES,
  ): JobSnapshot {
    this.initialize();
    validateJobId(jobId);
    if (!Number.isInteger(offsetBytes) || offsetBytes < 0) {
      throw new Error("offsetBytes must be a non-negative integer.");
    }
    if (
      !Number.isInteger(maxBytes) ||
      maxBytes < 1 ||
      maxBytes > MAX_POLL_BYTES
    ) {
      throw new Error(`maxBytes must be between 1 and ${MAX_POLL_BYTES}.`);
    }

    const job = this.getJob(jobId);
    const log = existsSync(this.logPath(jobId))
      ? readFileSync(this.logPath(jobId))
      : Buffer.alloc(0);
    const start = Math.min(offsetBytes, log.length);
    const end = Math.min(start + maxBytes, log.length);

    return {
      ...publicSnapshot(job),
      output: log.subarray(start, end).toString("utf8"),
      outputOffsetBytes: start,
      nextOutputOffsetBytes: end,
      outputCursor: encodeOutputCursor(jobId, end),
      outputMode: "range",
    };
  }

  async wait(
    jobId: string,
    outputCursor?: string,
    waitSeconds = DEFAULT_WAIT_SECONDS,
    maxBytes = DEFAULT_WAIT_OUTPUT_BYTES,
  ): Promise<JobSnapshot> {    this.initialize();
    validateJobId(jobId);
    validateWaitArguments(waitSeconds, maxBytes);

    const initialLogBytes = this.logBytes(jobId);
    const cursorOffset =
      outputCursor === undefined
        ? 0
        : decodeOutputCursor(outputCursor, jobId, initialLogBytes);
    const deadline = Date.now() + waitSeconds * 1000;
    let waitTimedOut = false;

    while (!isSettled(this.getJob(jobId))) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        waitTimedOut = true;
        break;
      }
      if (!(await this.waitForChange(jobId, remainingMs))) {
        waitTimedOut = true;
        break;
      }
    }

    return this.tailSnapshot(
      this.getJob(jobId),
      cursorOffset,
      maxBytes,
      waitTimedOut,
    );
  }

  /**
   * Reads up to `maxBytes` of the persisted job log from the beginning. Used
   * by bounded diagnostics (for example the Godot import error census) that
   * need the whole captured log rather than a tail window.
   */
  readLogFromStart(jobId: string, maxBytes = MAX_JOB_OUTPUT_BYTES): string {
    this.initialize();
    validateJobId(jobId);
    this.getJob(jobId);
    if (!Number.isInteger(maxBytes) || maxBytes < 1) {
      throw new Error("maxBytes must be a positive integer.");
    }
    if (!existsSync(this.logPath(jobId))) return "";
    const log = readFileSync(this.logPath(jobId));
    return log.subarray(0, maxBytes).toString("utf8");
  }

  /**
   * Non-terminal job ids rooted at a workspace. Used by the workspace
   * lifecycle audit so a workspace with work in flight is never reported as
   * reclaimable.
   */
  activeJobIdsForRoot(workspaceRoot: string): string[] {
    this.initialize();
    return [...this.jobs.values()]
      .filter(
        (job) => job.workspaceRoot === workspaceRoot && !isTerminal(job.status),
      )
      .map((job) => job.jobId);
  }

  list(workspaceId: string, options: ListJobsOptions = {}): JobSnapshot[] {
    this.initialize();
    const limit = options.limit ?? DEFAULT_LIST_JOBS_LIMIT;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIST_JOBS_LIMIT) {
      throw new Error(`limit must be between 1 and ${MAX_LIST_JOBS_LIMIT}.`);
    }
    return Array.from(this.jobs.values())
      .filter(
        (job) =>
          job.workspaceId === workspaceId &&
          (!options.activeOnly || !isTerminal(job.status)),
      )
      .sort((left, right) => right.startedAt.localeCompare(left.startedAt))
      .slice(0, limit)
      .map((job) => snapshotWithCursor(job));
  }

  cancel(jobId: string): JobSnapshot {
    this.initialize();
    validateJobId(jobId);
    const job = this.getJob(jobId);
    if (isTerminal(job.status)) return publicSnapshot(job);
    if (!job.child) {
      throw new Error(
        "This job is not attached to the current server process and cannot be cancelled.",
      );
    }

    job.cancelRequested = true;
    job.status = "cancelling";
    this.persist(job);
    this.notifyWaiters(job.jobId);
    this.terminate(job);
    return snapshotWithCursor(job);
  }

  monitorSnapshot(): BackgroundJobMonitorSnapshot {
    this.initialize();
    const byStatus = Object.fromEntries(
      [
        "running",
        "cancelling",
        "succeeded",
        "failed",
        "cancelled",
        "timed_out",
        "interrupted",
      ].map((status) => [status, 0]),
    ) as Record<JobStatus, number>;
    const activeByRunner = Object.fromEntries(
      JOB_RUNNERS.map((runner) => [runner, 0]),
    ) as Record<JobRunner, number>;
    for (const job of this.jobs.values()) {
      byStatus[job.status] += 1;
      if (job.status === "running" || job.status === "cancelling") {
        activeByRunner[job.runner] += 1;
      }
    }
    return {
      total: this.jobs.size,
      active: this.runningCount(),
      maxConcurrent: MAX_CONCURRENT_JOBS,
      byStatus,
      activeByRunner,
      recentFailures: Array.from(this.jobs.values())
        .filter(
          (
            job,
          ): job is LiveJob & {
            endedAt: string;
            status: Extract<
              JobStatus,
              "failed" | "cancelled" | "timed_out" | "interrupted"
            >;
          } =>
            Boolean(job.endedAt) &&
            ["failed", "cancelled", "timed_out", "interrupted"].includes(
              job.status,
            ),
        )
        .sort((left, right) => right.endedAt.localeCompare(left.endedAt))
        .slice(0, 10)
        .map((job) => ({
          endedAt: job.endedAt,
          runner: job.runner,
          status: job.status,
          errorCode: job.errorCode,
        })),
    };
  }

  close(): void {
    this.initialize();
    this.closed = true;
    // Every job is about to become terminal (interrupted), so no lock may
    // outlive this process.
    this.resourceLocks.releaseAll();
    for (const job of this.jobs.values()) {
      if (isTerminal(job.status) && !job.processCleanupPending) continue;
      if (job.timeoutHandle) clearTimeout(job.timeoutHandle);
      if (!isTerminal(job.status)) {
        job.status = "interrupted";
        job.endedAt = new Date().toISOString();
        job.errorCode = "JOB_INTERRUPTED";
        job.error =
          "JOB_INTERRUPTED: DevSpace stopped while the job was running.";
      }
      this.beginProcessCleanup(job);
      this.persist(job);
      this.notifyWaiters(job.jobId);
    }
  }

  private initialize(): void {
    if (this.initialized) return;
    mkdirSync(this.jobsDir, { recursive: true, mode: 0o700 });
    chmodSync(this.jobsDir, 0o700);

    const parsedJobs: LiveJob[] = [];
    for (const entry of readdirSync(this.jobsDir)) {
      if (!entry.endsWith(".json")) continue;
      try {
        const parsed = JSON.parse(
          readFileSync(join(this.jobsDir, entry), "utf8"),
        ) as PersistedJob;
        validateJobId(parsed.jobId);
        parsedJobs.push({
          ...parsed,
          artifactStatus: parsed.artifactStatus ?? "none",
          artifactCount: parsed.artifactCount ?? 0,
        });
      } catch {
        // Ignore malformed state files rather than trusting unvalidated data.
      }
    }

    // Newest first so the settled-success cap keeps the most useful history.
    parsedJobs.sort(
      (left, right) =>
        Date.parse(right.endedAt ?? right.startedAt) -
        Date.parse(left.endedAt ?? left.startedAt),
    );

    const selected = new Set<LiveJob>();
    let settledLoaded = 0;
    for (const job of parsedJobs) {
      const needsRecovery =
        job.status === "running" ||
        job.status === "cancelling" ||
        job.processCleanupPending === true ||
        job.artifactStatus === "pending";
      if (needsRecovery || job.status !== "succeeded") {
        selected.add(job);
        continue;
      }
      if (settledLoaded < MAX_LOADED_SETTLED_JOBS) {
        selected.add(job);
        settledLoaded += 1;
      }
    }

    for (const job of selected) {
      const wasRunning =
        job.status === "running" || job.status === "cancelling";
      if (wasRunning) {
        job.status = "interrupted";
        job.endedAt = new Date().toISOString();
        job.errorCode = "JOB_INTERRUPTED";
        job.error =
          "JOB_INTERRUPTED: DevSpace restarted while the job was running.";
      }
      this.jobs.set(job.jobId, job);
      if (wasRunning || job.processCleanupPending) {
        this.beginProcessCleanup(job);
      }
      // Only rewrite records whose state changed during recovery. Rewriting the
      // whole directory on every boot turned a slow startup into an O(n) write
      // storm that grew with installation age.
      if (wasRunning || job.processCleanupPending) {
        this.persist(job);
      }
      if (
        job.artifactStatus === "pending" &&
        job.artifactBaseline &&
        job.artifactRoots
      ) {
        queueMicrotask(() => {
          void this.finalizeArtifacts(job);
        });
      }
    }
    this.initialized = true;
  }

  private getJob(jobId: string): LiveJob {
    const job = this.jobs.get(jobId);
    if (!job) throw new Error(`Unknown jobId: ${jobId}.`);
    return job;
  }

  private runningCount(runner?: JobRunner): number {
    return Array.from(this.jobs.values()).filter(
      (job) =>
        (!runner || job.runner === runner) &&
        (job.status === "running" || job.status === "cancelling"),
    ).length;
  }

  private appendOutput(job: LiveJob, chunk: Buffer | string): void {
    if (this.closed) return;
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    const remaining =
      (job.maxOutputBytes ?? MAX_JOB_OUTPUT_BYTES) - job.outputBytes;
    if (remaining <= 0) {
      job.outputTruncated = true;
      return;
    }
    const accepted = data.subarray(0, remaining);
    appendFileSync(this.logPath(job.jobId), accepted, { mode: 0o600 });
    job.outputBytes += accepted.length;
    if (accepted.length < data.length) job.outputTruncated = true;
  }

  private terminate(job: LiveJob): void {
    void this.beginProcessCleanup(job);
  }

  // Killing a process tree is asynchronous: on Windows taskkill can take a
  // second or more, and blocking the event loop for that long stalls the
  // health probe the watchdog uses (2.5 s timeout) -> the watchdog concludes
  // the server is hung and kills it. Never await a child process synchronously.
  private async beginProcessCleanup(job: LiveJob): Promise<void> {
    if (!job.processCleanupPending) return;
    if (job.killHandle) clearTimeout(job.killHandle);
    const signaled = await this.signalPersistedProcess(job, "SIGTERM");
    if (!job.processCleanupPending) return;
    if (!signaled) {
      this.completeProcessCleanup(job);
      return;
    }
    job.killHandle = setTimeout(() => {
      job.killHandle = undefined;
      void this.forceProcessCleanup(job, 0);
    }, 3_000);
  }

  private async forceProcessCleanup(
    job: LiveJob,
    attempt: number,
  ): Promise<void> {
    await this.signalPersistedProcess(job, "SIGKILL");
    if (!job.processCleanupPending) return;
    if (!this.persistedProcessAlive(job)) {
      this.completeProcessCleanup(job);
      this.persist(job);
      return;
    }
    if (attempt >= 19) {
      job.error = `${job.error ?? "JOB_INTERRUPTED:"} Process-group cleanup could not be confirmed.`;
      this.persist(job);
      return;
    }
    job.killHandle = setTimeout(() => {
      job.killHandle = undefined;
      void this.forceProcessCleanup(job, attempt + 1);
    }, 50);
  }

  private completeProcessCleanup(job: LiveJob): void {
    if (job.killHandle) clearTimeout(job.killHandle);
    job.killHandle = undefined;
    job.processCleanupPending = false;
    job.processId = undefined;
    job.processGroupId = undefined;
    job.processPlatform = undefined;
    job.processToken = undefined;
  }

  private signalPersistedProcess(
    job: LiveJob,
    signal: NodeJS.Signals,
  ): Promise<boolean> {
    const target = processSignalTarget(job);
    if (target === undefined) return Promise.resolve(false);
    if (process.platform === "win32") {
      // taskkill is spawned asynchronously (never spawnSync): a slow kill of a
      // large process tree must not freeze the event loop and trip the
      // watchdog's 2.5 s health probe into a "hung" restart.
      return new Promise<boolean>((resolve) => {
        let child: ReturnType<typeof spawn>;
        try {
          child = spawn("taskkill.exe", ["/PID", String(target), "/T", "/F"], {
            stdio: "ignore",
            windowsHide: true,
          });
        } catch {
          resolve(false);
          return;
        }
        let settled = false;
        const finish = (ok: boolean): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(ok);
        };
        const timer = setTimeout(() => {
          try {
            child.kill();
          } catch {
            // already gone
          }
          finish(false);
        }, 10_000);
        child.once("error", () => finish(false));
        child.once("exit", (code) => finish(code === 0));
      });
    }
    try {
      process.kill(target, signal);
      return Promise.resolve(true);
    } catch (error) {
      return Promise.resolve(isPermissionError(error));
    }
  }

  private persistedProcessAlive(job: LiveJob): boolean {
    const target = processSignalTarget(job);
    if (target === undefined) return false;
    try {
      process.kill(target, 0);
      return true;
    } catch (error) {
      return isPermissionError(error);
    }
  }

  private finalize(
    job: LiveJob,
    code: number | null,
    signal: NodeJS.Signals | null,
  ): void {
    if (job.timeoutHandle) clearTimeout(job.timeoutHandle);
    job.exitCode = code ?? undefined;
    job.signal = signal ?? undefined;
    job.endedAt = new Date().toISOString();
    if (job.status === "interrupted") {
      job.errorCode = "JOB_INTERRUPTED";
      job.error ??=
        "JOB_INTERRUPTED: DevSpace stopped while the job was running.";
    } else if (job.timeoutRequested) {
      job.status = "timed_out";
      job.errorCode = "JOB_TIMEOUT";
      job.error = `JOB_TIMEOUT: Process exceeded ${job.timeoutSeconds} seconds.`;
    } else if (job.cancelRequested) {
      job.status = "cancelled";
      job.errorCode = "JOB_CANCELLED";
      job.error = "JOB_CANCELLED: Job was cancelled by the client.";
    } else if (code === 0) {
      job.status = "succeeded";
    } else {
      job.status = "failed";
      job.errorCode = failureCode(job);
      if (!job.error) {
        job.error = `${job.errorCode}: Process exited with ${signal ? `signal ${signal}` : `code ${String(code)}`}.`;
      }
    }
    job.child = undefined;
    // The job is terminal at this point: release its resources immediately so a
    // cancelled or timed-out job can never strand a lock.
    this.resourceLocks.release(job.jobId);
    if (this.closed && job.status === "interrupted") {
      this.completeProcessCleanup(job);
      this.notifyWaiters(job.jobId);
      return;
    }
    if (this.persistedProcessAlive(job)) {
      this.beginProcessCleanup(job);
    } else {
      this.completeProcessCleanup(job);
    }
    this.persist(job);
    this.notifyWaiters(job.jobId);
    void this.finalizeArtifacts(job);
  }

  private finalizeSpawnFailure(job: LiveJob): void {
    if (job.timeoutHandle) clearTimeout(job.timeoutHandle);
    job.timeoutHandle = undefined;
    job.status = "failed";
    job.endedAt = new Date().toISOString();
    job.child = undefined;
    this.completeProcessCleanup(job);
    this.resourceLocks.release(job.jobId);
    this.persist(job);
    this.notifyWaiters(job.jobId);
    void this.finalizeArtifacts(job);
  }

  /** Currently held resource locks, for diagnostics and tests. */
  resourceLockSnapshot() {
    return this.resourceLocks.snapshot();
  }

  /**
   * Read-only lifecycle preview for the job store. It classifies every record
   * and reports what a cleanup WOULD consider; it never removes anything.
   */
  jobRetentionPreview(succeededRetentionDays?: number): JobRetentionPreview {
    this.initialize();
    return previewJobRetention({
      jobsDirectory: this.jobsDir,
      liveStatus: (jobId) => this.jobs.get(jobId)?.status,
      needsRecovery: (jobId) => this.jobs.get(jobId)?.processCleanupPending === true,
      succeededRetentionDays,
    });
  }

  private persist(job: LiveJob): void {
    const persisted = {
      ...publicSnapshot(job),
      artifactBaseline: job.artifactBaseline,
      processId: job.processId,
      processGroupId: job.processGroupId,
      processPlatform: job.processPlatform,
      processToken: job.processToken,
      processCleanupPending: job.processCleanupPending,
    };
    const target = this.metadataPath(job.jobId);
    const temporary = `${target}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(persisted, null, 2) + "\n", {
      mode: 0o600,
    });
    renameSync(temporary, target);
  }

  private metadataPath(jobId: string): string {
    return join(this.jobsDir, `${jobId}.json`);
  }

  private logPath(jobId: string): string {
    return join(this.jobsDir, `${jobId}.log`);
  }

  private async finalizeArtifacts(job: LiveJob): Promise<void> {
    if (
      job.artifactFinalizationStarted ||
      job.artifactStatus !== "pending" ||
      !job.artifactBaseline ||
      !job.artifactRoots
    ) {
      return;
    }
    job.artifactFinalizationStarted = true;
    try {
      const discovered = await this.artifacts.discoverArtifacts({
        workspaceId: job.workspaceId,
        workspaceRoot: job.workspaceRoot,
        jobId: job.jobId,
        runner: job.runner,
        runnerVersion: job.runnerVersion,
        status: job.status,
        artifactRoots: job.artifactRoots,
        baseline: job.artifactBaseline,
      });
      job.artifactCount = discovered.artifacts.length;
      job.artifactErrors =
        discovered.errors.length > 0
          ? discovered.errors.slice(0, 20)
          : undefined;
      job.artifactStatus =
        discovered.errors.length > 0
          ? "error"
          : discovered.completion === "complete"
            ? "complete"
            : "incomplete";
    } catch (error) {
      job.artifactStatus = "error";
      job.artifactErrors = [
        error instanceof Error ? error.message : String(error),
      ];
    } finally {
      job.artifactBaseline = undefined;
      this.persist(job);
      this.notifyWaiters(job.jobId);
    }
  }

  private logBytes(jobId: string): number {
    return existsSync(this.logPath(jobId))
      ? statSync(this.logPath(jobId)).size
      : 0;
  }

  private tailSnapshot(
    job: LiveJob,
    cursorOffset: number,
    maxBytes: number,
    waitTimedOut: boolean,
  ): JobSnapshot {
    const log = existsSync(this.logPath(job.jobId))
      ? readFileSync(this.logPath(job.jobId))
      : Buffer.alloc(0);
    const requestedStart = Math.min(cursorOffset, log.length);
    const start = Math.max(requestedStart, log.length - maxBytes);
    return {
      ...publicSnapshot(job),
      output: log.subarray(start).toString("utf8"),
      outputOffsetBytes: start,
      nextOutputOffsetBytes: log.length,
      outputCursor: encodeOutputCursor(job.jobId, log.length),
      outputMode: "tail",
      outputDiscardedBeforeBytes:
        start > requestedStart ? start - requestedStart : undefined,
      waitTimedOut,
    };
  }

  private async waitForChange(
    jobId: string,
    timeoutMs: number,
  ): Promise<boolean> {
    return await new Promise<boolean>((resolvePromise) => {
      let settled = false;
      const listeners = this.waiters.get(jobId) ?? new Set<() => void>();
      let timeout: NodeJS.Timeout;
      const finish = (changed: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        listeners.delete(onChange);
        if (listeners.size === 0) this.waiters.delete(jobId);
        resolvePromise(changed);
      };
      const onChange = () => finish(true);
      listeners.add(onChange);
      this.waiters.set(jobId, listeners);
      timeout = setTimeout(() => finish(false), timeoutMs);
      if (isSettled(this.getJob(jobId))) queueMicrotask(onChange);
    });
  }

  private notifyWaiters(jobId: string): void {
    const listeners = this.waiters.get(jobId);
    if (!listeners) return;
    this.waiters.delete(jobId);
    for (const listener of listeners) listener();
  }
}

export function validateJobArguments(runner: JobRunner, args: string[]): void {
  validateRunnerArguments(runner, args);
}

function publicSnapshot(job: LiveJob): PersistedJob {
  return {
    jobId: job.jobId,
    workspaceId: job.workspaceId,
    workspaceRoot: job.workspaceRoot,
    workingDirectory: job.workingDirectory,
    runner: job.runner,
    runnerVersion: job.runnerVersion,
    args: [...job.args],
    label: job.label,
    status: job.status,
    startedAt: job.startedAt,
    endedAt: job.endedAt,
    timeoutSeconds: job.timeoutSeconds,
    maxOutputBytes: job.maxOutputBytes ?? MAX_JOB_OUTPUT_BYTES,
    exitCode: job.exitCode,
    signal: job.signal,
    outputBytes: job.outputBytes,
    outputTruncated: job.outputTruncated,
    errorCode: job.errorCode,
    error: job.error,
    artifactRoots: job.artifactRoots ? [...job.artifactRoots] : undefined,
    artifactStatus: job.artifactStatus ?? "none",
    artifactCount: job.artifactCount ?? 0,
    artifactErrors: job.artifactErrors ? [...job.artifactErrors] : undefined,
    captureProfile: job.captureProfile,
  };
}

function snapshotWithCursor(job: LiveJob): JobSnapshot {
  return {
    ...publicSnapshot(job),
    outputCursor: encodeOutputCursor(job.jobId, job.outputBytes),
  };
}


