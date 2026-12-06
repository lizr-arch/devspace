import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_MAX_OUTPUT_BYTES,
  MAX_SHELL_TIMEOUT_SECONDS,
  runShellCommand,
  shellEnvironment,
} from "./shell-exec.js";

const root = await mkdtemp(join(tmpdir(), "devspace-shell-exec-"));

try {
  // 1. Credentials are stripped; ordinary variables survive.
  process.env.DEVSPACE_TEST_SECRET_TOKEN = "super-secret";
  process.env.OPENAI_API_KEY = "sk-should-not-leak";
  process.env.DEVSPACE_TEST_PASSTHROUGH = "visible";

  const scrubbed = shellEnvironment(process.env, ["DEVSPACE_TEST_PASSTHROUGH"]);
  assert.equal(scrubbed.DEVSPACE_TEST_SECRET_TOKEN, undefined);
  assert.equal(scrubbed.OPENAI_API_KEY, undefined);
  assert.equal(scrubbed.DEVSPACE_TEST_PASSTHROUGH, "visible");
  assert.ok(scrubbed.PATH, "PATH must always be present");

  const envProbe = await runShellCommand({
    command:
      'echo "secret=${DEVSPACE_TEST_SECRET_TOKEN:-missing} openai=${OPENAI_API_KEY:-missing} pass=${DEVSPACE_TEST_PASSTHROUGH:-missing}"',
    cwd: root,
    envPassThrough: ["DEVSPACE_TEST_PASSTHROUGH"],
  });
  assert.match(
    envProbe.output,
    /secret=missing openai=missing pass=visible/,
    "shell must not inherit credential-like variables",
  );

  // 2. workingDirectory is honoured.
  const nested = join(root, "a", "b");
  await mkdir(nested, { recursive: true });
  const cwdProbe = await runShellCommand({ command: "pwd -P", cwd: nested });
  assert.equal(cwdProbe.output.trim(), await realpath(nested));
  assert.equal(cwdProbe.exitCode, 0);

  // 3. A timeout kills the command instead of waiting for it.
  const startedAt = Date.now();
  const timedOut = await runShellCommand({
    command: "sleep 10",
    cwd: root,
    timeoutSeconds: 1,
  });
  const elapsedMs = Date.now() - startedAt;
  assert.equal(timedOut.timedOut, true);
  assert.ok(elapsedMs < 5_000, `timeout took ${elapsedMs}ms`);

  // 4. Output over the cap is truncated head+tail and logged to a file.
  const big = await runShellCommand({
    command: "yes devspace | head -c 300000",
    cwd: root,
    maxOutputBytes: 2_000,
  });
  assert.equal(big.truncated, true);
  assert.match(big.output, /middle of output omitted/);
  assert.ok(big.fullOutputPath, "a full log path must be returned");
  const full = await readFile(big.fullOutputPath!, "utf8");
  assert.equal(full.length, 300000);

  // 5. Non-zero exit is reported, not swallowed.
  const failed = await runShellCommand({ command: "exit 7", cwd: root });
  assert.equal(failed.exitCode, 7);

  // 6. Constants stay within their documented bounds.
  assert.equal(MAX_SHELL_TIMEOUT_SECONDS, 300);
  assert.equal(DEFAULT_MAX_OUTPUT_BYTES, 64 * 1024);

  console.log("shell exec tests passed");
} finally {
  delete process.env.DEVSPACE_TEST_SECRET_TOKEN;
  delete process.env.OPENAI_API_KEY;
  delete process.env.DEVSPACE_TEST_PASSTHROUGH;
  await rm(root, { recursive: true, force: true });
}
