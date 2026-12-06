import { statSync } from "node:fs";
import { loadDevspaceFiles } from "./user-config.js";
import {
  parseGitRemoteWritePolicy,
  type ServerConfig,
} from "./config.js";

/**
 * Last file signature whose policy was successfully applied.
 *
 * Config is normally read once at process start. Git policy, however, changes
 * during normal operation (a new feature branch, a temporary main grant), and
 * every change used to require restarting the agent — which invalidates every
 * MCP session and looks like a disconnect to the client. Re-reading only this
 * section on demand keeps the rest of the startup contract intact.
 */
let appliedSignature: string | undefined;

/**
 * Apply `gitRemoteWrite` from ~/.devspace/config.json if the file changed.
 *
 * Returns true when a new policy was installed. A malformed or half-written
 * file is ignored and the previous policy stays in force: a bad edit must not
 * take a running service down or silently disable its guards.
 */
export function refreshGitRemoteWritePolicy(
  config: ServerConfig,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  try {
    const files = loadDevspaceFiles(env);
    if (!files.configExists) return false;
    const stat = statSync(files.configPath);
    const signature = `${stat.mtimeMs}:${stat.size}`;
    if (signature === appliedSignature) return false;
    const policy = parseGitRemoteWritePolicy(
      env,
      files.config.gitRemoteWrite,
      config.allowedRoots,
    );
    config.gitRemoteWrite = policy;
    appliedSignature = signature;
    return true;
  } catch {
    return false;
  }
}
