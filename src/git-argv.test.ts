import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertSafeGitArgv, runGitArgv } from "./git-argv.js";
import { configureIdentity, git, initializeRepository } from "./git-test-helpers.js";

const allowed: string[][] = [
  ["status", "--short"],
  ["log", "--oneline", "-n", "3"],
  ["rev-parse", "--show-toplevel"],
  ["rev-list", "--count", "HEAD"],
  ["diff", "--stat"],
  ["show", "--stat", "HEAD"],
  ["branch", "--all"],
  ["branch", "-vv"],
  ["tag", "--list"],
  ["remote", "-v"],
  ["config", "--get", "user.name"],
  ["stash", "list"],
  ["worktree", "list"],
];
for (const argv of allowed) {
  assert.doesNotThrow(() => assertSafeGitArgv(argv), `expected ${argv.join(" ")} to be allowed`);
}

const rejected: Array<[string[], RegExp]> = [
  [["commit", "-m", "x"], /GIT_SUBCOMMAND_NOT_APPROVED/],
  [["push"], /GIT_SUBCOMMAND_NOT_APPROVED/],
  [["reset", "--hard"], /GIT_SUBCOMMAND_NOT_APPROVED/],
  [["bisect", "run", "sh"], /GIT_SUBCOMMAND_NOT_APPROVED/],
  [["submodule", "foreach", "sh -c id"], /GIT_SUBCOMMAND_NOT_APPROVED/],
  [["difftool"], /GIT_SUBCOMMAND_NOT_APPROVED/],
  [["status; rm -rf /"], /GIT_SUBCOMMAND_NOT_APPROVED/],
  [["-c", "core.fsmonitor=touch /tmp/pwned", "status"], /GIT_ARGV_INVALID/],
  [["--exec-path=/tmp", "status"], /GIT_ARGV_INVALID/],
  [["branch", "-D", "main"], /GIT_ARGUMENT_NOT_APPROVED/],
  [["branch", "new-branch"], /GIT_ARGUMENT_NOT_APPROVED/],
  [["config", "user.name", "x"], /GIT_ARGUMENT_NOT_APPROVED/],
  [["stash", "push"], /GIT_ARGUMENT_NOT_APPROVED/],
  [["status\0"], /GIT_ARGV_INVALID/],
  [[], /GIT_ARGV_INVALID/],
  [Array.from({ length: 65 }, (_, i) => `a${i}`), /GIT_ARGV_INVALID/],
];
for (const [argv, pattern] of rejected) {
  assert.throws(() => assertSafeGitArgv(argv), pattern, `expected ${argv.join(" ")} to be rejected`);
}

const root = await mkdtemp(join(tmpdir(), "devspace-git-argv-"));
try {
  await initializeRepository(root);
  await configureIdentity(root);
  await writeFile(join(root, "a.txt"), "a\n");
  await git(root, ["add", "--", "a.txt"]);
  await git(root, ["commit", "-m", "initial"]);

  const status = await runGitArgv(root, ["status", "--short"]);
  assert.equal(status.exitCode, 0);
  assert.equal(status.stdout.trim(), "");

  const top = await runGitArgv(root, ["rev-parse", "--show-toplevel"]);
  assert.equal(top.exitCode, 0);
  assert.ok(top.stdout.trim().length > 0);

  const log = await runGitArgv(root, ["log", "--oneline", "-n", "1"]);
  assert.match(log.stdout, /initial/);

  // Shell metacharacters are just literal argv elements, never executed.
  await assert.rejects(() => runGitArgv(root, ["status; touch /tmp/devspace-pwned"]), /GIT_SUBCOMMAND_NOT_APPROVED/);

  console.log("git argv tests passed");
} finally {
  await rm(root, { recursive: true, force: true });
}
