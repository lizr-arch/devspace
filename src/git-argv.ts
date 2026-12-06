/**
 * A constrained `git` runner: fixed executable, argv passed directly to
 * `spawn` (never through a shell), and a subcommand allowlist limited to
 * read-only queries.
 *
 * Why argv and not a command string: `git status; rm -rf /` starts with "git"
 * and would pass any prefix check. Without a shell there is no `;`, `&&`,
 * `$(...)`, backtick or pipe to exploit.
 *
 * Why read-only only: Git itself can execute programs without a shell —
 * `git -c core.fsmonitor=<cmd>`, `git bisect run`, `git rebase --exec`,
 * `git submodule foreach`, `git difftool`, `git filter-branch --tree-filter`,
 * and `!command` aliases. Rather than trying to blacklist those, the allowlist
 * only contains subcommands that cannot run anything.
 */
import { spawn } from "node:child_process";

export const MAX_GIT_ARGV = 64;
export const MAX_GIT_ARG_LENGTH = 512;
export const GIT_ARGV_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 256 * 1024;

/** Subcommands that only query the repository and never run a program. */
const READ_ONLY_SUBCOMMANDS = new Set([
  "status",
  "log",
  "show",
  "diff",
  "rev-parse",
  "rev-list",
  "merge-base",
  "name-rev",
  "describe",
  "ls-files",
  "ls-tree",
  "cat-file",
  "for-each-ref",
  "shortlog",
  "blame",
  "reflog",
  "count-objects",
  "check-ignore",
  "check-attr",
  "var",
]);

/** Read/write subcommands accepted only with strictly list/query arguments. */
const GUARDED_SUBCOMMANDS: Record<string, (args: string[]) => boolean> = {
  branch: (args) => args.every((arg) => arg.startsWith("-")),
  remote: (args) => args.every((arg) => arg.startsWith("-") || arg === "show"),
  tag: (args) => args.every((arg) => arg.startsWith("-")),
  stash: (args) => args[0] === "list",
  worktree: (args) => args[0] === "list",
  config: (args) =>
    args.every(
      (arg) =>
        !/^--(add|replace-all|unset|unset-all|rename-section|remove-section|edit|global|system|file)$/.test(
          arg,
        ) && arg !== "--local",
    ) && args.some((arg) => /^--(get|get-regexp|get-all|list|show-origin|show-scope)$/.test(arg)),
  "symbolic-ref": (args) =>
    args.every((arg) => arg.startsWith("-")) ||
    args.filter((arg) => !arg.startsWith("-")).length <= 1,
};

/** Options that let Git execute or redirect somewhere outside the workspace. */
const FORBIDDEN_ARG = /^(-c$|--exec-path|--upload-pack|--receive-pack|--exec=|--ext-diff|--no-index|--git-dir|--work-tree|--namespace|--config-env|--super-prefix)/;

export function assertSafeGitArgv(args: readonly string[]): void {
  if (args.length === 0) {
    throw new Error("GIT_ARGV_INVALID: Provide at least one git argument.");
  }
  if (args.length > MAX_GIT_ARGV) {
    throw new Error(`GIT_ARGV_INVALID: At most ${MAX_GIT_ARGV} arguments are allowed.`);
  }
  for (const arg of args) {
    if (typeof arg !== "string" || arg.length === 0 || arg.length > MAX_GIT_ARG_LENGTH) {
      throw new Error("GIT_ARGV_INVALID: Every argument must be a non-empty string under 512 characters.");
    }
    if (/[\0\r\n]/.test(arg)) {
      throw new Error("GIT_ARGV_INVALID: Arguments must not contain control characters.");
    }
    if (FORBIDDEN_ARG.test(arg)) {
      throw new Error(`GIT_ARGV_INVALID: Option ${arg} is not allowed.`);
    }
  }

  const [subcommand, ...rest] = args;
  if (READ_ONLY_SUBCOMMANDS.has(subcommand!)) return;
  const guard = GUARDED_SUBCOMMANDS[subcommand!];
  if (guard && guard(rest)) return;
  if (!guard && !READ_ONLY_SUBCOMMANDS.has(subcommand!)) {
    throw new Error(
      `GIT_SUBCOMMAND_NOT_APPROVED: ${subcommand} is not available through git_run. Use the guarded git tools for writes.`,
    );
  }
  throw new Error(
    `GIT_ARGUMENT_NOT_APPROVED: ${subcommand} was called with arguments that could modify the repository.`,
  );
}

export interface GitArgvResult {
  argv: string[];
  exitCode?: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

/**
 * Execute a validated argv. `git` is resolved from PATH, `--no-pager` is forced,
 * and the repository is pinned with `-C` so no caller-supplied path can redirect
 * the command outside the workspace.
 */
export async function runGitArgv(
  root: string,
  args: readonly string[],
  timeoutMs: number = GIT_ARGV_TIMEOUT_MS,
): Promise<GitArgvResult> {
  assertSafeGitArgv(args);

  return await new Promise<GitArgvResult>((resolve, reject) => {
    const child = spawn("git", ["--no-pager", "-C", root, ...args], {
      cwd: root,
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: process.env.HOME ?? "",
        LANG: process.env.LANG ?? "C",
        GIT_TERMINAL_PROMPT: "0",
        GIT_OPTIONAL_LOCKS: "0",
        GIT_CONFIG_NOSYSTEM: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let bytes = 0;
    let truncated = false;
    const collect = (chunk: Buffer, target: "stdout" | "stderr") => {
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT_BYTES) {
        truncated = true;
        return;
      }
      if (target === "stdout") stdout += chunk.toString("utf8");
      else stderr += chunk.toString("utf8");
    };
    child.stdout.on("data", (chunk: Buffer) => collect(chunk, "stdout"));
    child.stderr.on("data", (chunk: Buffer) => collect(chunk, "stderr"));

    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
      reject(new Error("GIT_TIMEOUT: git command exceeded its time limit."));
    }, timeoutMs);
    timer.unref?.();

    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        argv: [...args],
        exitCode: code ?? undefined,
        stdout,
        stderr,
        truncated,
      });
    });
  });
}
