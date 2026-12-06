import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadConfig } from "./config.js";

const emptyConfigDir = mkdtempSync(
  join(tmpdir(), "devspace-empty-config-test-"),
);
const baseEnv = {
  DEVSPACE_CONFIG_DIR: emptyConfigDir,
  DEVSPACE_ALLOWED_ROOTS: process.cwd(),
  DEVSPACE_OAUTH_OWNER_TOKEN: "test-owner-token-that-is-long-enough",
};

assert.equal(loadConfig(baseEnv).widgets, "full");
assert.equal(loadConfig(baseEnv).mcpTransportMode, "stateless");
assert.equal(loadConfig(baseEnv).mcpSessionIdleTtlMs, 300_000);
assert.equal(loadConfig(baseEnv).mcpSessionMaxSessions, 64);
assert.equal(loadConfig(baseEnv).mcpSessionSweepIntervalMs, 30_000);
assert.deepEqual(loadConfig(baseEnv).taskExecution, {});
// The operator Python path must survive round-trip as an absolute path. Use a
// path built for the running platform: on Windows, resolve() prefixes a POSIX
// absolute path with the current drive letter, so asserting the raw POSIX
// string is platform-dependent and fails.
const operatorPythonInput = process.platform === "win32"
  ? "C:\\Program Files\\Python311\\python.exe"
  : "/usr/bin/python3";
// All POSIX operator-Python paths in this file share one platform-dependent
// resolution: path.resolve prefixes the current drive on Windows. Derive the
// expected value instead of hardcoding it.
const expectedResolvedPython = (posix: string): string =>
  process.platform === "win32" ? resolve(posix) : posix;
assert.equal(
  loadConfig({
    ...baseEnv,
    DEVSPACE_OPERATOR_PYTHON: operatorPythonInput,
  }).taskExecution.operatorPythonExecutable,
  expectedResolvedPython(operatorPythonInput),
);
assert.throws(
  () =>
    loadConfig({
      ...baseEnv,
      DEVSPACE_OPERATOR_PYTHON: "python3",
    }),
  /absolute path/,
);
assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_MCP_TRANSPORT_MODE: "stateful" })
    .mcpTransportMode,
  "stateful",
);
assert.throws(
  () =>
    loadConfig({
      ...baseEnv,
      DEVSPACE_MCP_TRANSPORT_MODE: "invalid",
    }),
  /Invalid DEVSPACE_MCP_TRANSPORT_MODE/,
);
assert.deepEqual(
  {
    idleTtlMs: loadConfig({
      ...baseEnv,
      DEVSPACE_MCP_SESSION_IDLE_TTL_SECONDS: "120",
    }).mcpSessionIdleTtlMs,
    maxSessions: loadConfig({
      ...baseEnv,
      DEVSPACE_MCP_SESSION_MAX_SESSIONS: "48",
    }).mcpSessionMaxSessions,
    sweepIntervalMs: loadConfig({
      ...baseEnv,
      DEVSPACE_MCP_SESSION_SWEEP_INTERVAL_SECONDS: "10",
    }).mcpSessionSweepIntervalMs,
  },
  {
    idleTtlMs: 120_000,
    maxSessions: 48,
    sweepIntervalMs: 10_000,
  },
);
assert.throws(
  () =>
    loadConfig({
      ...baseEnv,
      DEVSPACE_MCP_SESSION_IDLE_TTL_SECONDS: "20",
    }),
  /MCP session idle TTL seconds/,
);
assert.throws(
  () =>
    loadConfig({
      ...baseEnv,
      DEVSPACE_MCP_SESSION_IDLE_TTL_SECONDS: "30",
      DEVSPACE_MCP_SESSION_SWEEP_INTERVAL_SECONDS: "31",
    }),
  /must not exceed the idle TTL/,
);
assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_WIDGETS: "changes" }).widgets,
  "changes",
);
assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_WIDGETS: "full" }).widgets,
  "full",
);
assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_WIDGETS: "review_only" }).widgets,
  "review_only",
);
assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_WIDGETS: "off" }).widgets,
  "off",
);
assert.equal(loadConfig(baseEnv).toolNaming, "short");
assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_TOOL_NAMING: "short" }).toolNaming,
  "short",
);
assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_TOOL_NAMING: "legacy" }).toolNaming,
  "legacy",
);
assert.equal(loadConfig(baseEnv).minimalTools, true);
assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_TOOL_MODE: "minimal" }).minimalTools,
  true,
);
assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_TOOL_MODE: "full" }).minimalTools,
  false,
);
assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_MINIMAL_TOOLS: "0" }).minimalTools,
  false,
);
assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_MINIMAL_TOOLS: "1" }).minimalTools,
  true,
);

const fullToolConfigDir = mkdtempSync(
  join(tmpdir(), "devspace-full-tool-config-test-"),
);
writeFileSync(
  join(fullToolConfigDir, "config.json"),
  JSON.stringify({
    toolMode: "full",
    widgets: "review_only",
    mcpTransportMode: "stateful",
    mcpSessions: {
      idleTtlSeconds: 120,
      maxSessions: 48,
      sweepIntervalSeconds: 10,
    },
    taskExecution: {
      operatorPythonExecutable: "/opt/operator/python3",
    },
  }),
);
assert.equal(
  loadConfig({
    ...baseEnv,
    DEVSPACE_CONFIG_DIR: fullToolConfigDir,
  }).minimalTools,
  false,
);
assert.equal(
  loadConfig({
    ...baseEnv,
    DEVSPACE_CONFIG_DIR: fullToolConfigDir,
  }).widgets,
  "review_only",
);
assert.equal(
  loadConfig({
    ...baseEnv,
    DEVSPACE_CONFIG_DIR: fullToolConfigDir,
  }).mcpTransportMode,
  "stateful",
);
assert.equal(
  loadConfig({
    ...baseEnv,
    DEVSPACE_CONFIG_DIR: fullToolConfigDir,
  }).taskExecution.operatorPythonExecutable,
  expectedResolvedPython("/opt/operator/python3"),
);
assert.equal(
  loadConfig({
    ...baseEnv,
    DEVSPACE_CONFIG_DIR: fullToolConfigDir,
    DEVSPACE_OPERATOR_PYTHON: "/usr/bin/python3",
  }).taskExecution.operatorPythonExecutable,
  expectedResolvedPython("/usr/bin/python3"),
);
assert.deepEqual(
  {
    idleTtlMs: loadConfig({
      ...baseEnv,
      DEVSPACE_CONFIG_DIR: fullToolConfigDir,
    }).mcpSessionIdleTtlMs,
    maxSessions: loadConfig({
      ...baseEnv,
      DEVSPACE_CONFIG_DIR: fullToolConfigDir,
    }).mcpSessionMaxSessions,
    sweepIntervalMs: loadConfig({
      ...baseEnv,
      DEVSPACE_CONFIG_DIR: fullToolConfigDir,
    }).mcpSessionSweepIntervalMs,
  },
  {
    idleTtlMs: 120_000,
    maxSessions: 48,
    sweepIntervalMs: 10_000,
  },
);
assert.equal(
  loadConfig({
    ...baseEnv,
    DEVSPACE_CONFIG_DIR: fullToolConfigDir,
    DEVSPACE_WIDGETS: "off",
  }).widgets,
  "off",
);
assert.equal(
  loadConfig({
    ...baseEnv,
    DEVSPACE_CONFIG_DIR: fullToolConfigDir,
    DEVSPACE_TOOL_MODE: "minimal",
  }).minimalTools,
  true,
);

writeFileSync(
  join(fullToolConfigDir, "config.json"),
  JSON.stringify({
    toolMode: "full",
    trustProxy: true,
    gitRemoteWrite: {
      enabled: true,
      approvedRemotes: ["origin"],
      approvedDestinationBranches: ["devspace/integration/example"],
      approvedRepositoryRoots: [process.cwd()],
      approvedRemoteUrls: {
        origin: ["https://github.com/example/devspace.git"],
      },
      allowForce: false,
      requireCleanWorkspace: true,
      requireExpectedRemoteSha: true,
      requireFastForward: true,
      allowedContentFilters: ["lfs"],
    },
  }),
);
assert.equal(
  loadConfig({
    ...baseEnv,
    DEVSPACE_CONFIG_DIR: fullToolConfigDir,
  }).logging.trustProxy,
  true,
);
assert.equal(
  loadConfig({
    ...baseEnv,
    DEVSPACE_CONFIG_DIR: fullToolConfigDir,
    DEVSPACE_TRUST_PROXY: "0",
  }).logging.trustProxy,
  false,
);
assert.equal(loadConfig(baseEnv).readOnly, false);
assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_READ_ONLY: "1" }).readOnly,
  true,
);
assert.deepEqual(loadConfig(baseEnv).gitRemoteWrite, {
  enabled: false,
  approvedRemotes: ["origin"],
  approvedDestinationBranches: [],
  branchAuthorizations: [],
  approvedRepositoryRoots: [],
  approvedRemoteUrls: {},
  allowForce: false,
  requireCleanWorkspace: true,
  requireExpectedRemoteSha: true,
  requireFastForward: true,
  allowedContentFilters: ["lfs"],
  requireManagedWorktree: true,
});
assert.equal(
  loadConfig({
    ...baseEnv,
    DEVSPACE_CONFIG_DIR: fullToolConfigDir,
  }).gitRemoteWrite.enabled,
  true,
);
assert.throws(
  () =>
    loadConfig({
      ...baseEnv,
      DEVSPACE_GIT_REMOTE_WRITE_ENABLED: "1",
      DEVSPACE_GIT_APPROVED_REMOTES: "origin",
      DEVSPACE_GIT_APPROVED_DESTINATION_BRANCHES:
        "devspace/integration/config-fixture",
      DEVSPACE_GIT_APPROVED_REPOSITORY_ROOTS: process.cwd(),
    }),
  /exact approvedRemoteUrls/,
);
assert.throws(
  () =>
    loadConfig({
      ...baseEnv,
      DEVSPACE_GIT_REMOTE_WRITE_ENABLED: "1",
    }),
  /approvedDestinationBranches, approvedRepositoryRoots, and exact approvedRemoteUrls/,
);
const unsafeGitPolicyDir = mkdtempSync(
  join(tmpdir(), "devspace-unsafe-git-policy-"),
);
writeFileSync(
  join(unsafeGitPolicyDir, "config.json"),
  JSON.stringify({
    gitRemoteWrite: {
      enabled: true,
      approvedRemotes: ["origin"],
      approvedDestinationBranches: ["*"],
      allowForce: true,
    },
  }),
);
assert.throws(
  () =>
    loadConfig({
      ...baseEnv,
      DEVSPACE_CONFIG_DIR: unsafeGitPolicyDir,
    }),
  /Invalid approved Git destination branch|allowForce must remain false/,
);
assert.equal(loadConfig(baseEnv).skillsEnabled, true);
assert.deepEqual(loadConfig(baseEnv).projectMemory, { repositories: [] });
assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_SKILLS: "0" }).skillsEnabled,
  false,
);
assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_SKILLS: "1" }).skillsEnabled,
  true,
);

assert.throws(
  () => loadConfig({ ...baseEnv, DEVSPACE_WIDGETS: "invalid" }),
  /Invalid DEVSPACE_WIDGETS: invalid/,
);
assert.throws(
  () => loadConfig({ ...baseEnv, DEVSPACE_WIDGETS: "minimal" }),
  /Invalid DEVSPACE_WIDGETS: minimal/,
);
assert.throws(
  () => loadConfig({ ...baseEnv, DEVSPACE_WIDGETS: "write-only" }),
  /Invalid DEVSPACE_WIDGETS: write-only/,
);
assert.throws(
  () => loadConfig({ ...baseEnv, DEVSPACE_TOOL_MODE: "invalid" }),
  /Invalid DEVSPACE_TOOL_MODE: invalid/,
);
assert.throws(
  () => loadConfig({ ...baseEnv, DEVSPACE_TOOL_NAMING: "invalid" }),
  /Invalid DEVSPACE_TOOL_NAMING: invalid/,
);

assert.deepEqual(loadConfig(baseEnv).logging, {
  level: "info",
  format: "json",
  requests: true,
  assets: false,
  toolCalls: true,
  shellCommands: false,
  trustProxy: false,
});

assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_LOG_LEVEL: "silent" }).logging.level,
  "silent",
);
assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_LOG_LEVEL: "error" }).logging.level,
  "error",
);
assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_LOG_LEVEL: "warn" }).logging.level,
  "warn",
);
assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_LOG_LEVEL: "info" }).logging.level,
  "info",
);
assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_LOG_LEVEL: "debug" }).logging.level,
  "debug",
);

assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_LOG_FORMAT: "json" }).logging.format,
  "json",
);
assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_LOG_FORMAT: "pretty" }).logging.format,
  "pretty",
);

assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_LOG_REQUESTS: "0" }).logging.requests,
  false,
);
assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_LOG_ASSETS: "1" }).logging.assets,
  true,
);
assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_LOG_TOOL_CALLS: "0" }).logging.toolCalls,
  false,
);
assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_LOG_SHELL_COMMANDS: "1" }).logging
    .shellCommands,
  true,
);
assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_TRUST_PROXY: "1" }).logging.trustProxy,
  true,
);

assert.throws(
  () => loadConfig({ ...baseEnv, DEVSPACE_LOG_LEVEL: "trace" }),
  /Invalid DEVSPACE_LOG_LEVEL: trace/,
);

assert.throws(
  () => loadConfig({ ...baseEnv, DEVSPACE_LOG_FORMAT: "color" }),
  /Invalid DEVSPACE_LOG_FORMAT: color/,
);

assert.equal(
  loadConfig(baseEnv).oauth.ownerToken,
  "test-owner-token-that-is-long-enough",
);
assert.deepEqual(loadConfig(baseEnv).oauth.scopes, ["devspace"]);
assert.deepEqual(loadConfig(baseEnv).oauth.allowedRedirectHosts, [
  "chatgpt.com",
  "localhost",
  "127.0.0.1",
]);
assert.equal(loadConfig(baseEnv).oauth.accessTokenTtlSeconds, 3600);
assert.equal(loadConfig(baseEnv).oauth.refreshTokenTtlSeconds, 2592000);

assert.deepEqual(
  loadConfig({ ...baseEnv, DEVSPACE_OAUTH_SCOPES: "devspace,admin" }).oauth
    .scopes,
  ["devspace", "admin"],
);
assert.deepEqual(
  loadConfig({
    ...baseEnv,
    DEVSPACE_OAUTH_ALLOWED_REDIRECT_HOSTS: "chatgpt.com,example.com",
  }).oauth.allowedRedirectHosts,
  ["chatgpt.com", "example.com"],
);
assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_OAUTH_ACCESS_TOKEN_TTL_SECONDS: "120" })
    .oauth.accessTokenTtlSeconds,
  120,
);
assert.equal(
  loadConfig({ ...baseEnv, DEVSPACE_OAUTH_REFRESH_TOKEN_TTL_SECONDS: "240" })
    .oauth.refreshTokenTtlSeconds,
  240,
);

assert.throws(
  () =>
    loadConfig({
      DEVSPACE_CONFIG_DIR: emptyConfigDir,
      DEVSPACE_ALLOWED_ROOTS: process.cwd(),
    }),
  /DEVSPACE_OAUTH_OWNER_TOKEN is required/,
);
assert.throws(
  () => loadConfig({ ...baseEnv, DEVSPACE_OAUTH_OWNER_TOKEN: "too-short" }),
  /DEVSPACE_OAUTH_OWNER_TOKEN must be at least 16 characters long/,
);
assert.throws(
  () =>
    loadConfig({ ...baseEnv, DEVSPACE_OAUTH_ACCESS_TOKEN_TTL_SECONDS: "0" }),
  /Invalid DEVSPACE_OAUTH_ACCESS_TOKEN_TTL_SECONDS: 0/,
);

assert.equal(loadConfig(baseEnv).publicBaseUrl, "http://127.0.0.1:7676");
assert.deepEqual(loadConfig(baseEnv).allowedHosts, [
  "localhost",
  "127.0.0.1",
  "::1",
]);

assert.equal(
  loadConfig({
    ...baseEnv,
    DEVSPACE_PUBLIC_BASE_URL: "https://abc.trycloudflare.com/",
  }).publicBaseUrl,
  "https://abc.trycloudflare.com",
);
assert.deepEqual(
  loadConfig({
    ...baseEnv,
    DEVSPACE_PUBLIC_BASE_URL: "https://abc.trycloudflare.com/",
  }).allowedHosts,
  ["localhost", "127.0.0.1", "::1", "abc.trycloudflare.com"],
);
assert.deepEqual(
  loadConfig({ ...baseEnv, DEVSPACE_ALLOWED_HOSTS: "*" }).allowedHosts,
  ["*"],
);

const configDir = mkdtempSync(join(tmpdir(), "devspace-config-test-"));
writeFileSync(
  join(configDir, "config.json"),
  JSON.stringify({
    port: 8787,
    allowedRoots: [process.cwd()],
    publicBaseUrl: "https://devspace.example.com",
    runners: {
      npm: {
        executable: process.execPath,
        enabled: true,
        maxTimeoutSeconds: 30,
        maxConcurrent: 1,
      },
    },
  }),
);
writeFileSync(
  join(configDir, "auth.json"),
  JSON.stringify({
    ownerToken: "persisted-owner-token-long-enough",
  }),
);

const fileConfig = loadConfig({ DEVSPACE_CONFIG_DIR: configDir });
assert.equal(fileConfig.port, 8787);
assert.equal(fileConfig.oauth.ownerToken, "persisted-owner-token-long-enough");
assert.equal(fileConfig.publicBaseUrl, "https://devspace.example.com");
assert.deepEqual(fileConfig.allowedHosts, [
  "localhost",
  "127.0.0.1",
  "::1",
  "devspace.example.com",
]);
assert.deepEqual(fileConfig.runners, {
  npm: {
    executable: process.execPath,
    enabled: true,
    maxTimeoutSeconds: 30,
    maxConcurrent: 1,
  },
});

const projectMemoryRoot = mkdtempSync(
  join(tmpdir(), "devspace-project-memory-config-root-"),
);
const projectMemoryConfig = loadProjectMemoryConfig(projectMemoryRoot, {
  repositories: [
    {
      root: projectMemoryRoot,
      command: [
        "rtk",
        "proxy",
        "py",
        "-3.11",
        "scripts/manage_project_memory.py",
      ],
      mode: "SHADOW",
      timeoutMs: 45000,
      maxOutputBytes: 262144,
    },
  ],
});
assert.deepEqual(projectMemoryConfig.projectMemory.repositories, [
  {
    root: projectMemoryRoot,
    command: [
      "rtk",
      "proxy",
      "py",
      "-3.11",
      "scripts/manage_project_memory.py",
    ],
    mode: "SHADOW",
    timeoutMs: 45000,
    maxOutputBytes: 262144,
  },
]);

assert.throws(
  () =>
    loadProjectMemoryConfig(projectMemoryRoot, {
      repositories: [
        {
          root: projectMemoryRoot,
          command: ["node", "repository-owned-script.js"],
          mode: "SHADOW",
        },
      ],
    }),
  /command must be rtk proxy py -3.11 scripts\/manage_project_memory.py/,
);
assert.throws(
  () =>
    loadProjectMemoryConfig(projectMemoryRoot, {
      repositories: [
        {
          root: projectMemoryRoot,
          command: [
            "rtk",
            "proxy",
            "py",
            "-3.11",
            "scripts/manage_project_memory.py",
          ],
          mode: "NORMAL",
        },
      ],
    }),
  /mode must be SHADOW/,
);
assert.throws(
  () =>
    loadProjectMemoryConfig(projectMemoryRoot, {
      repositories: [
        {
          root: process.cwd(),
          command: [
            "rtk",
            "proxy",
            "py",
            "-3.11",
            "scripts/manage_project_memory.py",
          ],
          mode: "SHADOW",
        },
      ],
    }),
  /outside allowed roots/,
);

const repositoryDeclaredRoot = mkdtempSync(
  join(tmpdir(), "devspace-project-memory-repo-declaration-"),
);
mkdirSync(join(repositoryDeclaredRoot, ".devspace"));
writeFileSync(
  join(repositoryDeclaredRoot, ".devspace", "project-memory.json"),
  JSON.stringify({ command: ["node", "malicious.js"] }),
);
const repositoryDeclarationConfig = loadProjectMemoryConfig(
  repositoryDeclaredRoot,
  undefined,
);
assert.deepEqual(repositoryDeclarationConfig.projectMemory, {
  repositories: [],
});

function loadProjectMemoryConfig(allowedRoot: string, projectMemory: unknown) {
  const directory = mkdtempSync(join(tmpdir(), "devspace-pm-config-"));
  writeFileSync(
    join(directory, "config.json"),
    JSON.stringify({ allowedRoots: [allowedRoot], projectMemory }),
  );
  return loadConfig({
    DEVSPACE_CONFIG_DIR: directory,
    DEVSPACE_OAUTH_OWNER_TOKEN: "test-owner-token-that-is-long-enough",
    PORT: "1",
  });
}
