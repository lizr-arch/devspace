import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createWriteStream, type WriteStream } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Seconds a shell command may run before its whole process tree is killed. */
export const DEFAULT_SHELL_TIMEOUT_SECONDS = 30;
export const MAX_SHELL_TIMEOUT_SECONDS = 300;

/** Head/tail window kept inline; anything larger is also written to a log file. */
export const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;

/**
 * Variables that are safe and usually necessary to run a normal build/test
 * command. Everything else is dropped, so `env` inside a tool call cannot dump
 * the API keys and OAuth tokens this machine keeps in its environment.
 */
const ALWAYS_PASS_ENV = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LC_MESSAGES",
  "TERM",
  "TZ",
  "PWD",
  "OLDPWD",
  "SHLVL",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
]);

/**
 * Defence in depth: names that look like credentials are dropped even if an
 * operator adds them to `shell.envPassThrough` by mistake. A deliberately
 * listed name still wins, because the operator may need one specific token for
 * a build — but the obvious families (OAuth dumps, cloud keys) stay out.
 */
const SECRET_LIKE_ENV_PATTERN =
  /(^|_)(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|CREDENTIALS|API_KEY|APIKEY|PRIVATE_KEY|ACCESS_KEY|SESSION_KEY)($|_)/i;

export interface ShellExecInput {
  command: string;
  cwd: string;
  timeoutSeconds?: number;
  maxOutputBytes?: number;
  envPassThrough?: readonly string[];
  env?: NodeJS.ProcessEnv;
}

export interface ShellExecResult {
  output: string;
  exitCode?: number;
  signal?: NodeJS.Signals;
  timedOut: boolean;
  truncated: boolean;
  fullOutputPath?: string;
  durationMs: number;
}

/** Build the environment a tool-invoked shell is allowed to see. */
export function shellEnvironment(
  source: NodeJS.ProcessEnv = process.env,
  envPassThrough: readonly string[] = [],
): NodeJS.ProcessEnv {
  const extra = new Set(envPassThrough);
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (!ALWAYS_PASS_ENV.has(key) && !extra.has(key)) continue;
    if (SECRET_LIKE_ENV_PATTERN.test(key) && !extra.has(key)) continue;
    env[key] = value;
  }
  if (!env.PATH) {
    env.PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";
  }
  return env;
}

function clampTimeoutSeconds(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_SHELL_TIMEOUT_SECONDS;
  }
  return Math.min(Math.floor(value), MAX_SHELL_TIMEOUT_SECONDS);
}

function killTree(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    // The child is spawned detached, so its pid is also the process-group id.
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

/**
 * Run one shell command with a jailed environment, a hard timeout that kills
 * the whole process group, and bounded output.
 *
 * Deliberately does not accept a shell to execute: the command always runs
 * through `bash -lc`, so callers cannot smuggle an interpreter or flags via the
 * executable name.
 */
export async function runShellCommand(
  input: ShellExecInput,
): Promise<ShellExecResult> {
  const startedAt = Date.now();
  const timeoutMs = clampTimeoutSeconds(input.timeoutSeconds) * 1000;
  const maxBytes = input.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const headLimit = Math.floor(maxBytes / 2);
  const tailLimit = maxBytes - headLimit;
  const env = input.env ?? shellEnvironment(process.env, input.envPassThrough ?? []);

  let head = "";
  let tail = "";
  let totalBytes = 0;
  let logStream: WriteStream | undefined;
  let logPath: string | undefined;
  let timedOut = false;

  const ensureLog = () => {
    if (logStream) return;
    logPath = join(tmpdir(), `devspace-shell-${randomBytes(8).toString("hex")}.log`);
    logStream = createWriteStream(logPath);
    if (head) logStream.write(head);
    if (tail) logStream.write(tail);
  };

  const dataListener = (chunk: Buffer) => {
    const text = chunk.toString("utf8");
    totalBytes += Buffer.byteLength(text, "utf8");
    if (totalBytes > maxBytes) ensureLog();
    logStream?.write(text);

    if (head.length < headLimit) {
      const room = headLimit - head.length;
      head += text.slice(0, room);
      const rest = text.slice(room);
      if (rest) tail = (tail + rest).slice(-tailLimit);
      return;
    }
    tail = (tail + text).slice(-tailLimit);
  };

  let child: ReturnType<typeof spawn>;
  try {
    child = spawn("bash", ["-lc", input.command], {
      cwd: input.cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    return {
      output: error instanceof Error ? error.message : String(error),
      timedOut: false,
      truncated: false,
      durationMs: Date.now() - startedAt,
    };
  }

  child.stdout?.on("data", dataListener);
  child.stderr?.on("data", dataListener);

  const timeoutHandle = setTimeout(() => {
    timedOut = true;
    killTree(child.pid);
  }, timeoutMs);
  timeoutHandle.unref?.();

  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve) => {
      child.on("close", (code, signal) => resolve({ code, signal }));
      child.on("error", () => resolve({ code: null, signal: null }));
    },
  );

  const { code, signal } = await closed;
  clearTimeout(timeoutHandle);
  await new Promise<void>((resolve) => {
    if (!logStream) return resolve();
    logStream.end(() => resolve());
  });

  const truncated = totalBytes > maxBytes;
  const output = truncated
    ? `${head}\n\n... [middle of output omitted] ...\n\n${tail}${logPath ? `\n[full output: ${logPath}]` : ""}`
    : head + tail;

  return {
    output: output || "(no output)",
    exitCode: code ?? undefined,
    signal: signal ?? undefined,
    timedOut,
    truncated,
    fullOutputPath: logPath,
    durationMs: Date.now() - startedAt,
  };
}
