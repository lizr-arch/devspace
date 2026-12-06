import { isAbsolute, resolve, sep } from "node:path";
import { access } from "node:fs/promises";
import { realpathSync } from "node:fs";
import {
  type GitWorkspaceStatus,
  type GitFetchResult,
  type GitMergeResult,
  type GitPushResult,
  LOCAL_GIT_TIMEOUT_MS,
  REMOTE_GIT_TIMEOUT_MS,
  MAX_GIT_OUTPUT_BYTES,
} from "./git-types.js";
import {
  inspectGitStatus,
  assertWorkspaceGitRoot,
  runGit,
  withGitMutationLock,
  gitMutationLockKey,
  assertNoExecutableGitFilters,
  assertNoExecutableMergeDrivers,
  GitExecutionError,
} from "./git-tools.js";
import { isApprovedDestinationBranch } from "./git-branch-authorization.js";

export async function fetchGit(input: {
  workspaceRoot: string;
  approvedRemotes: string[];
  approvedRemoteUrls?: Record<string, string[]>;
  remote?: string;
  prune?: boolean;
  expectedHeadSha?: string;
  timeoutMs?: number;
}): Promise<GitFetchResult> {
  const root = await assertWorkspaceGitRoot(input.workspaceRoot);
  const lockKey = await gitMutationLockKey(root);
  return withGitMutationLock(lockKey, () => fetchGitLocked(root, input));
}

export async function mergeGit(input: {
  workspaceRoot: string;
  sourceRef: string;
  mode: "ff_only" | "no_ff";
  expectedHeadSha: string;
  commitMessage?: string;
  expectedSourceSha?: string;
  allowedContentFilters?: readonly string[];
  timeoutMs?: number;
}): Promise<GitMergeResult> {
  const root = await assertWorkspaceGitRoot(input.workspaceRoot);
  const lockKey = await gitMutationLockKey(root);
  return withGitMutationLock(lockKey, async () => {
    const statusBefore = await inspectGitStatus(root);
    assertCleanAttachedWorkspace(statusBefore);
    const staleMergeState = await mergeStateFilesPresent(root);
    if (staleMergeState.length > 0) {
      throw new Error(
        `GIT_REPOSITORY_STATE_INVALID: Stale merge state exists: ${staleMergeState.join(", ")}.`,
      );
    }
    const expectedHeadSha = normalizeExpectedCommitSha(
      input.expectedHeadSha,
      "expectedHeadSha",
    );
    if (statusBefore.headSha !== expectedHeadSha) {
      throw new Error(
        `GIT_EXPECTED_HEAD_MISMATCH: Expected ${expectedHeadSha}, found ${statusBefore.headSha}.`,
      );
    }
    const sourceRef = await normalizeSourceRef(root, input.sourceRef);
    const sourceSha = await resolveCommit(root, sourceRef);
    if (input.expectedSourceSha !== undefined) {
      const expectedSourceSha = normalizeExpectedCommitSha(
        input.expectedSourceSha,
        "expectedSourceSha",
      );
      if (sourceSha !== expectedSourceSha) {
        throw new Error(
          `GIT_SOURCE_SHA_MISMATCH: Expected ${expectedSourceSha}, found ${sourceSha}.`,
        );
      }
    }
    if (input.mode === "no_ff") {
      if (
        !input.commitMessage ||
        input.commitMessage.trim().length === 0 ||
        input.commitMessage.length > 10_000 ||
        input.commitMessage.includes("\0")
      ) {
        throw new Error(
          "GIT_INPUT_INVALID: no_ff requires a non-empty commitMessage.",
        );
      }
    }
    await assertNoExecutableGitFilters(root, input.allowedContentFilters);
    await assertNoExecutableMergeDrivers(root);

    // Untracked files no longer block a merge by themselves, but one that the
    // merge would overwrite still fails halfway through. Detect that up front
    // and name the paths instead of leaving a half-merged checkout behind.
    const mergeChangedPaths = (
      await runGit(root, [
        "diff",
        "--name-only",
        "-z",
        statusBefore.headSha,
        sourceSha,
        "--",
      ])
    ).stdout
      .split("\0")
      .filter(Boolean);
    const untrackedPaths = new Set(statusBefore.untracked);
    const untrackedCollisions = [...new Set(mergeChangedPaths)]
      .filter((path) => untrackedPaths.has(path))
      .sort();
    if (untrackedCollisions.length > 0) {
      const shown = untrackedCollisions.slice(0, 20).join(", ");
      throw new Error(
        `GIT_WORKSPACE_NOT_CLEAN: Untracked paths would be overwritten by this merge: ${shown}${untrackedCollisions.length > 20 ? ", …" : ""}. Move or remove them first.`,
      );
    }

    const mergeBase = (
      await runGit(root, ["merge-base", statusBefore.headSha, sourceSha])
    ).stdout.trim();
    const fastForwardPossible = await isAncestor(
      root,
      statusBefore.headSha,
      sourceSha,
    );
    if (input.mode === "ff_only" && !fastForwardPossible) {
      throw new Error(
        "GIT_FF_NOT_POSSIBLE: Source cannot fast-forward the current HEAD.",
      );
    }

    const args =
      input.mode === "ff_only"
        ? ["merge", "--ff-only", "--no-verify", sourceSha]
        : [
            "merge",
            "--no-ff",
            "--no-verify",
            "--no-gpg-sign",
            sourceSha,
            "-m",
            input.commitMessage!,
          ];
    try {
      await runGit(
        root,
        args,
        MAX_GIT_OUTPUT_BYTES,
        input.timeoutMs ?? LOCAL_GIT_TIMEOUT_MS,
      );
    } catch (error) {
      const conflictStatus = await inspectGitStatus(root).catch(
        () => undefined,
      );
      const mergeHead = await readOptionalGitRef(root, "MERGE_HEAD");
      const conflictedPaths = conflictStatus?.conflicts ?? [];
      if (mergeHead || conflictedPaths.length > 0) {
        let abortError: unknown;
        try {
          await runGit(root, ["merge", "--abort"]);
        } catch (candidate) {
          abortError = candidate;
        }
        const recoveredStatus = await inspectGitStatus(root).catch(
          () => undefined,
        );
        const stillMerging = Boolean(
          await readOptionalGitRef(root, "MERGE_HEAD"),
        );
        const remainingMergeState = await mergeStateFilesPresent(root);
        const recovered =
          !abortError &&
          !stillMerging &&
          remainingMergeState.length === 0 &&
          recoveredStatus?.headSha === statusBefore.headSha &&
          recoveredStatus.trackedClean;
        if (!recovered) {
          throw new Error(
            `GIT_MERGE_ABORT_FAILED: Merge conflict in ${conflictedPaths.join(", ") || "(unknown paths)"}; automatic abort did not restore the clean pre-merge state. Repository state: ${stillMerging || remainingMergeState.length > 0 ? "MERGING" : "UNKNOWN"}.`,
          );
        }
        throw new Error(
          `GIT_MERGE_CONFLICT: Conflicted paths: ${conflictedPaths.join(", ") || "(unknown)"}. Merge HEAD: ${mergeHead ?? "(unknown)"}. Target HEAD ${statusBefore.headSha} and clean index/worktree were restored by git merge --abort.`,
        );
      }
      throw error;
    }

    const statusAfter = await inspectGitStatus(root);
    if (!statusAfter.trackedClean) {
      throw new Error(
        "GIT_MERGE_VERIFY_FAILED: Merge completed but the workspace has staged, unstaged, or conflicted changes.",
      );
    }
    const parents = (
      await runGit(root, [
        "show",
        "-s",
        "--format=%P",
        `${statusAfter.headSha}^{commit}`,
      ])
    ).stdout
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const changedFiles = (
      await runGit(root, [
        "diff",
        "--name-only",
        "-z",
        statusBefore.headSha,
        statusAfter.headSha,
        "--",
      ])
    ).stdout
      .split("\0")
      .filter(Boolean)
      .sort();
    const createdMergeCommit = parents.length > 1;
    return {
      branch: statusBefore.branch!,
      headBefore: statusBefore.headSha,
      sourceRef,
      sourceSha,
      mergeBase,
      mode: input.mode,
      fastForwardPossible,
      headAfter: statusAfter.headSha,
      createdMergeCommit,
      mergeCommitSha: createdMergeCommit ? statusAfter.headSha : undefined,
      parents,
      changedFiles,
      statusAfter,
    };
  });
}

export async function pushGit(input: {
  workspaceRoot: string;
  approvedRemotes: string[];
  approvedRemoteUrls?: Record<string, string[]>;
  approvedDestinationBranches: string[];
  remote?: string;
  sourceRef?: string;
  destinationBranch: string;
  expectedLocalSha: string;
  expectedRemoteSha: string;
  allowCreateBranch?: boolean;
  verifyAncestor?: boolean;
  timeoutMs?: number;
}): Promise<GitPushResult> {
  const root = await assertWorkspaceGitRoot(input.workspaceRoot);
  const lockKey = await gitMutationLockKey(root);
  return withGitMutationLock(lockKey, async () => {
    const statusBefore = await inspectGitStatus(root);
    assertCleanAttachedWorkspace(statusBefore);
    const remote = await assertApprovedRemote(
      root,
      input.remote ?? "origin",
      input.approvedRemotes,
      input.approvedRemoteUrls,
      true,
    );
    const destinationBranch = await normalizeDestinationBranch(
      root,
      input.destinationBranch,
    );
    if (!isApprovedDestinationBranch(input.approvedDestinationBranches, destinationBranch)) {
      throw new Error(
        `GIT_DESTINATION_BRANCH_NOT_APPROVED: Destination branch ${destinationBranch} is not approved.`,
      );
    }
    const sourceRef = await normalizeSourceRef(root, input.sourceRef ?? "HEAD");
    const localSha = await resolveCommit(root, sourceRef);
    if (localSha !== statusBefore.headSha) {
      throw new Error(
        "GIT_SOURCE_NOT_HEAD: Push source must resolve to the current workspace HEAD.",
      );
    }
    const expectedLocalSha = normalizeExpectedCommitSha(
      input.expectedLocalSha,
      "expectedLocalSha",
    );
    if (localSha !== expectedLocalSha) {
      throw new Error(
        `GIT_EXPECTED_LOCAL_SHA_MISMATCH: Expected ${expectedLocalSha}, found ${localSha}.`,
      );
    }
    const expectedRemoteSha = (() => {
      const raw = input.expectedRemoteSha.trim();
      if (raw === "") return "0".repeat(localSha.length);
      return normalizeExpectedCommitSha(raw, "expectedRemoteSha");
    })();

    await fetchGitLocked(root, {
      ...input,
      remote,
      prune: true,
    });
    const statusAfterFetch = await inspectGitStatus(root);
    if (
      statusAfterFetch.headSha !== statusBefore.headSha ||
      !statusAfterFetch.trackedClean
    ) {
      throw new Error(
        "GIT_LOCAL_CHANGED: Workspace changed while verifying the remote.",
      );
    }
    const sourceShaAfterFetch = await resolveCommit(root, sourceRef);
    if (sourceShaAfterFetch !== localSha) {
      throw new Error(
        "GIT_LOCAL_CHANGED: Source ref changed while verifying the remote.",
      );
    }
    const remoteTrackingRef = `refs/remotes/${remote}/${destinationBranch}`;
    const remoteShaBefore = await readOptionalGitRef(root, remoteTrackingRef);
    const zeroShaSentinel = /^0+$/.test(expectedRemoteSha);
    const creatingBranch = remoteShaBefore === undefined;
    if (creatingBranch) {
      if (input.allowCreateBranch !== true) {
        throw new Error(
          `GIT_REMOTE_CHANGED: Required remote ref ${remoteTrackingRef} is absent. Pass allowCreateBranch: true to create an approved branch on the remote.`,
        );
      }
      if (!zeroShaSentinel) {
        throw new Error(
          `GIT_REMOTE_CHANGED: Remote ref ${remoteTrackingRef} does not exist; expectedRemoteSha must be all zeros when creating a branch.`,
        );
      }
    } else {
      if (zeroShaSentinel) {
        throw new Error(
          `GIT_REMOTE_CHANGED: Expected the remote branch to be absent, but ${remoteTrackingRef} is ${remoteShaBefore}.`,
        );
      }
      if (remoteShaBefore !== expectedRemoteSha) {
        throw new Error(
          `GIT_REMOTE_CHANGED: Expected ${expectedRemoteSha}, found ${remoteShaBefore}.`,
        );
      }
    }
    if (input.verifyAncestor === false) {
      throw new Error(
        "GIT_INPUT_INVALID: verifyAncestor cannot be disabled by the caller.",
      );
    }
    if (
      !creatingBranch &&
      !(await isAncestor(root, expectedRemoteSha, localSha))
    ) {
      throw new Error(
        "GIT_PUSH_NON_FAST_FORWARD: Remote destination is not an ancestor of the local commit.",
      );
    }

    try {
      await runGit(
        root,
        [
          "-c",
          `remote.${remote}.mirror=false`,
          "push",
          "--porcelain",
          "--no-verify",
          creatingBranch
            ? `--force-with-lease=refs/heads/${destinationBranch}:`
            : `--force-with-lease=refs/heads/${destinationBranch}:${expectedRemoteSha}`,
          "--",
          remote,
          `${localSha}:refs/heads/${destinationBranch}`,
        ],
        MAX_GIT_OUTPUT_BYTES,
        input.timeoutMs ?? REMOTE_GIT_TIMEOUT_MS,
      );
    } catch (error) {
      const remoteAfterFailure = await refreshRemoteDestination(
        root,
        remote,
        destinationBranch,
        input.timeoutMs,
        input.approvedRemoteUrls,
      ).catch(() => undefined);
      if (remoteAfterFailure && remoteAfterFailure !== expectedRemoteSha) {
        throw new Error(
          `GIT_REMOTE_CHANGED: Remote moved from ${expectedRemoteSha} to ${remoteAfterFailure} before the push could complete.`,
        );
      }
      if (error instanceof GitExecutionError && error.timedOut) {
        throw new Error("GIT_TIMEOUT: Timed out while pushing the Git remote.");
      }
      throw new Error("GIT_PUSH_REJECTED: The remote rejected the push.");
    }

    const remoteShaAfter = await refreshRemoteDestination(
      root,
      remote,
      destinationBranch,
      input.timeoutMs,
      input.approvedRemoteUrls,
    );
    const remoteContainsLocal = await isAncestor(
      root,
      localSha,
      remoteShaAfter,
    );
    if (!remoteContainsLocal) {
      throw new Error(
        "GIT_PUSH_VERIFY_FAILED: Remote verification does not contain the pushed local commit.",
      );
    }
    const statusAfter = await inspectGitStatus(root);
    if (statusAfter.headSha !== statusBefore.headSha || !statusAfter.trackedClean) {
      throw new Error(
        "GIT_PUSH_VERIFY_FAILED: Local workspace changed during push.",
      );
    }
    return {
      remote,
      destinationBranch,
      remoteShaBefore: remoteShaBefore ?? "",
      createdBranch: creatingBranch,
      localSha,
      pushAttempted: true,
      pushSucceeded: true,
      remoteShaAfter,
      remoteContainsLocal,
      statusAfter,
    };
  });
}

/**
 * Fetch an approved remote branch and merge it into the current branch.
 *
 * This is deliberately two guarded steps rather than `git pull`: the fetch and
 * the merge each keep their own lease and compare-and-swap, so a client can
 * never race a stale HEAD into a fast-forward. `no_ff` uses the same merge
 * implementation as `git_merge`, including conflict abort.
 */
export async function pullGit(input: {
  workspaceRoot: string;
  approvedRemotes: string[];
  approvedRemoteUrls?: Record<string, string[]>;
  approvedDestinationBranches: string[];
  remote?: string;
  sourceBranch?: string;
  mode?: "ff_only" | "no_ff";
  expectedHeadSha: string;
  commitMessage?: string;
  allowedContentFilters?: readonly string[];
  timeoutMs?: number;
}): Promise<{ fetch: GitFetchResult; merge: GitMergeResult }> {
  const root = await assertWorkspaceGitRoot(input.workspaceRoot);
  const status = await inspectGitStatus(root);
  if (!status.branch) {
    throw new Error(
      "GIT_DETACHED_HEAD: Pull requires a workspace attached to a branch.",
    );
  }
  const remote = input.remote ?? "origin";
  const branch = input.sourceBranch ?? status.branch;
  if (!isApprovedDestinationBranch(input.approvedDestinationBranches, branch)) {
    throw new Error(
      `GIT_DESTINATION_BRANCH_NOT_APPROVED: Destination branch ${branch} is not approved.`,
    );
  }
  const fetch = await fetchGit({
    workspaceRoot: root,
    approvedRemotes: input.approvedRemotes,
    approvedRemoteUrls: input.approvedRemoteUrls,
    remote,
    prune: true,
    timeoutMs: input.timeoutMs,
  });
  const remoteSha = await resolveExactCommit(
    root,
    `refs/remotes/${remote}/${branch}`,
  );
  const merge = await mergeGit({
    workspaceRoot: root,
    sourceRef: remoteSha,
    mode: input.mode ?? "ff_only",
    expectedHeadSha: input.expectedHeadSha,
    commitMessage: input.commitMessage,
    allowedContentFilters: input.allowedContentFilters,
    timeoutMs: input.timeoutMs,
  });
  return { fetch, merge };
}

/**
 * Abort an in-progress merge and prove the tree returned to a usable state.
 * Only valid while MERGE_HEAD exists; a clean repository is left untouched.
 */
export async function abortMerge(input: {
  workspaceRoot: string;
  expectedHeadSha?: string;
}): Promise<{
  aborted: boolean;
  headBefore: string;
  headAfter: string;
  statusAfter: GitWorkspaceStatus;
}> {
  const root = await assertWorkspaceGitRoot(input.workspaceRoot);
  const lockKey = await gitMutationLockKey(root);
  return withGitMutationLock(lockKey, async () => {
    const statusBefore = await inspectGitStatus(root);
    const mergeHead = await readOptionalGitRef(root, "MERGE_HEAD");
    const stateFiles = await mergeStateFilesPresent(root);
    if (!mergeHead && stateFiles.length === 0) {
      throw new Error(
        "GIT_REPOSITORY_STATE_INVALID: No merge is in progress (MERGE_HEAD is absent).",
      );
    }
    if (input.expectedHeadSha !== undefined) {
      const expectedHeadSha = normalizeExpectedCommitSha(
        input.expectedHeadSha,
        "expectedHeadSha",
      );
      if (statusBefore.headSha !== expectedHeadSha) {
        throw new Error(
          `GIT_EXPECTED_HEAD_MISMATCH: Expected ${expectedHeadSha}, found ${statusBefore.headSha}.`,
        );
      }
    }
    await runGit(root, ["merge", "--abort"]);
    const remaining = await mergeStateFilesPresent(root);
    const stillMerging = await readOptionalGitRef(root, "MERGE_HEAD");
    const statusAfter = await inspectGitStatus(root);
    if (stillMerging || remaining.length > 0) {
      throw new Error(
        `GIT_MERGE_ABORT_FAILED: Merge state remains: ${remaining.join(", ") || "MERGE_HEAD"}.`,
      );
    }
    if (statusAfter.headSha !== statusBefore.headSha) {
      throw new Error(
        "GIT_MERGE_ABORT_FAILED: HEAD moved while aborting the merge.",
      );
    }
    return {
      aborted: true,
      headBefore: statusBefore.headSha,
      headAfter: statusAfter.headSha,
      statusAfter,
    };
  });
}

export async function fetchGitLocked(
  root: string,
  input: {
    approvedRemotes: string[];
    approvedRemoteUrls?: Record<string, string[]>;
    remote?: string;
    prune?: boolean;
    expectedHeadSha?: string;
    timeoutMs?: number;
  },
): Promise<GitFetchResult> {
  const statusBefore = await inspectGitStatus(root);
  if (input.expectedHeadSha !== undefined) {
    const expectedHeadSha = normalizeExpectedCommitSha(
      input.expectedHeadSha,
      "expectedHeadSha",
    );
    if (statusBefore.headSha !== expectedHeadSha) {
      throw new Error(
        `GIT_EXPECTED_HEAD_MISMATCH: Expected ${expectedHeadSha}, found ${statusBefore.headSha}.`,
      );
    }
  }
  const remote = await assertApprovedRemote(
    root,
    input.remote ?? "origin",
    input.approvedRemotes,
    input.approvedRemoteUrls,
    false,
  );
  // Never prune unless the operator explicitly asks for it: an ordinary
  // fetch must not delete remote-tracking refs as a side effect.
  const prune = input.prune ?? false;
  const refsBefore = await listRemoteTrackingRefs(root, remote);
  try {
    await runGit(
      root,
      [
        "fetch",
        prune ? "--prune" : "--no-prune",
        "--no-tags",
        "--no-write-fetch-head",
        "--",
        remote,
        `+refs/heads/*:refs/remotes/${remote}/*`,
      ],
      MAX_GIT_OUTPUT_BYTES,
      input.timeoutMs ?? REMOTE_GIT_TIMEOUT_MS,
    );
  } catch (error) {
    if (error instanceof GitExecutionError && error.timedOut) {
      throw new Error("GIT_TIMEOUT: Timed out while fetching the Git remote.");
    }
    throw error;
  }
  const refsAfter = await listRemoteTrackingRefs(root, remote);
  const statusAfter = await inspectGitStatus(root);
  if (
    statusAfter.headSha !== statusBefore.headSha ||
    statusAfter.branch !== statusBefore.branch ||
    statusAfter.clean !== statusBefore.clean ||
    statusAfter.stagedDiffSha256 !== statusBefore.stagedDiffSha256 ||
    JSON.stringify(statusAfter.staged) !==
      JSON.stringify(statusBefore.staged) ||
    JSON.stringify(statusAfter.unstaged) !==
      JSON.stringify(statusBefore.unstaged) ||
    JSON.stringify(statusAfter.untracked) !==
      JSON.stringify(statusBefore.untracked) ||
    JSON.stringify(statusAfter.conflicts) !==
      JSON.stringify(statusBefore.conflicts)
  ) {
    throw new Error(
      "GIT_FETCH_WORKSPACE_CHANGED: Fetch changed the current branch, index, or worktree.",
    );
  }
  const updatedRefs: GitFetchResult["updatedRefs"] = [];
  const createdRefs: GitFetchResult["createdRefs"] = [];
  const deletedRefs: GitFetchResult["deletedRefs"] = [];
  for (const [ref, after] of Object.entries(refsAfter)) {
    const before = refsBefore[ref];
    if (before === undefined) createdRefs.push({ ref, after });
    else if (before !== after) updatedRefs.push({ ref, before, after });
  }
  for (const [ref, before] of Object.entries(refsBefore)) {
    if (refsAfter[ref] === undefined) deletedRefs.push({ ref, before });
  }
  return {
    remote,
    prune,
    headSha: statusAfter.headSha,
    branch: statusAfter.branch,
    refsBefore,
    refsAfter,
    updatedRefs,
    createdRefs,
    deletedRefs,
  };
}

export async function refreshRemoteDestination(
  root: string,
  remote: string,
  destinationBranch: string,
  timeoutMs?: number,
  approvedRemoteUrls?: Record<string, string[]>,
): Promise<string> {
  await fetchGitLocked(root, {
    approvedRemotes: [remote],
    approvedRemoteUrls,
    remote,
    prune: true,
    timeoutMs,
  });
  return resolveExactCommit(
    root,
    `refs/remotes/${remote}/${destinationBranch}`,
  );
}

export async function assertApprovedRemote(
  root: string,
  value: string,
  approvedRemotes: string[],
  approvedRemoteUrls: Record<string, string[]> | undefined,
  forPush: boolean,
): Promise<string> {
  if (
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(value) ||
    value.includes("\0")
  ) {
    throw new Error("GIT_REMOTE_INVALID: Remote name is invalid.");
  }
  if (!approvedRemotes.includes(value)) {
    throw new Error(
      `GIT_REMOTE_NOT_APPROVED: Remote ${value} is not approved.`,
    );
  }
  const remotes = (await runGit(root, ["remote"])).stdout
    .split("\n")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (!remotes.includes(value)) {
    throw new Error(`GIT_REMOTE_NOT_FOUND: Remote ${value} does not exist.`);
  }
  await assertSafeLocalRemoteConfig(root);
  const urls = (
    await runGit(root, [
      "remote",
      "get-url",
      "--all",
      ...(forPush ? ["--push"] : []),
      "--",
      value,
    ])
  ).stdout
    .split("\n")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (urls.length === 0 || urls.some((url) => !isSafeRemoteUrl(url))) {
    throw new Error(
      "GIT_REMOTE_UNSAFE: Remote uses an unsupported or unsafe URL transport.",
    );
  }
  const expectedUrls = approvedRemoteUrls?.[value];
  if (expectedUrls && urls.some((url) => !expectedUrls.includes(url))) {
    throw new Error(
      "GIT_REMOTE_URL_MISMATCH: Configured remote URL does not match the operator-approved binding.",
    );
  }
  return value;
}

/**
 * Rejects repository-local Git configuration that could execute a program,
 * capture credentials, rewrite the approved remote URL, or alter the HTTP
 * transport. `git config` lowercases section and variable names, so every
 * alternative here is spelled the way `git config --local --get-regexp`
 * actually prints it.
 */
export const UNSAFE_LOCAL_GIT_CONFIG_PATTERN =
  "^(core\\.(sshcommand|gitproxy|askpass|editor|hookspath|fsmonitor|pager)|credential\\..*|include(if)?\\..*|url\\..*\\.(insteadof|pushinsteadof)|http\\..*|remote\\..*\\.(uploadpack|receivepack|proxy|vcs|pushurl))$";

export async function assertSafeLocalRemoteConfig(root: string): Promise<void> {
  const unsafe = await runGit(root, [
    "config",
    "--local",
    "--get-regexp",
    UNSAFE_LOCAL_GIT_CONFIG_PATTERN,
  ]).catch(() => undefined);
  const entries = (unsafe?.stdout ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (entries.length === 0) return;

  // Two core.* keys match the pattern but are routinely written by editors and
  // Git itself on ordinary repositories. Allow them only in their benign form:
  // a boolean fsmonitor, and a hooks path that stays inside this repository's
  // own Git directory. Anything else (an external hooks directory, a command
  // string) stays rejected.
  // A linked worktree has its own git dir, but `core.hookspath` written by the
  // main checkout points at the shared common dir (<repo>/.git/hooks). Accept a
  // hooks path that stays inside either one.
  const gitDirRaw = (
    await runGit(root, ["rev-parse", "--absolute-git-dir"]).catch(
      () => undefined,
    )
  )?.stdout.trim();
  const commonDirRaw = (
    await runGit(root, ["rev-parse", "--git-common-dir"]).catch(
      () => undefined,
    )
  )?.stdout.trim();
  const gitDirs = [gitDirRaw, commonDirRaw ? resolve(root, commonDirRaw) : undefined]
    .filter((value): value is string => Boolean(value))
    .map(safeRealpath)
    .filter((value): value is string => Boolean(value));

  const remaining = entries.filter((line) => !isBenignLocalConfigEntry(line, root, gitDirs));
  if (remaining.length > 0) {
    throw new Error(
      "GIT_REMOTE_CONFIG_REJECTED: Repository-local executable, credential, transport, or URL rewrite Git configuration is not supported.",
    );
  }
}

function safeRealpath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

function isBenignLocalConfigEntry(
  line: string,
  root: string,
  gitDirs: string[],
): boolean {
  // `git config --get-regexp` prints "<lowercased.key> <value>".
  const space = line.indexOf(" ");
  const key = (space === -1 ? line : line.slice(0, space)).toLowerCase();
  const value = space === -1 ? "" : line.slice(space + 1).trim();

  if (key === "core.fsmonitor") {
    return value === "true" || value === "false";
  }
  if (key === "core.hookspath") {
    if (gitDirs.length === 0 || !value) return false;
    const resolved = safeRealpath(isAbsolute(value) ? value : resolve(root, value));
    if (!resolved) return false;
    return gitDirs.some(
      (dir) => resolved === dir || resolved.startsWith(`${dir}${sep}`),
    );
  }
  return false;
}

export function isSafeRemoteUrl(value: string): boolean {
  if (
    value.length === 0 ||
    value.length > 4096 ||
    /[\0\r\n]/.test(value) ||
    value.startsWith("-") ||
    value.startsWith("ext::")
  ) {
    return false;
  }
  if (/^https:\/\//i.test(value)) {
    try {
      const parsed = new URL(value);
      return (
        !parsed.username && !parsed.password && !parsed.search && !parsed.hash
      );
    } catch {
      return false;
    }
  }
  if (/^file:\/\//i.test(value)) return true;
  if (value.startsWith("/")) return true;
  return false;
}

export async function normalizeSourceRef(
  root: string,
  value: string,
): Promise<string> {
  if (value === "HEAD") return value;
  if (/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(value)) return value;
  if (!isSafeRefText(value)) {
    throw new Error("GIT_SOURCE_REF_INVALID: Source ref is invalid.");
  }
  try {
    await runGit(root, ["check-ref-format", "--branch", value]);
  } catch {
    throw new Error("GIT_SOURCE_REF_INVALID: Source ref is invalid.");
  }
  return value;
}

export async function normalizeDestinationBranch(
  root: string,
  value: string,
): Promise<string> {
  if (!isSafeRefText(value)) {
    throw new Error(
      "GIT_DESTINATION_BRANCH_INVALID: Destination branch is invalid.",
    );
  }
  try {
    await runGit(root, ["check-ref-format", "--branch", value]);
  } catch {
    throw new Error(
      "GIT_DESTINATION_BRANCH_INVALID: Destination branch is invalid.",
    );
  }
  return value;
}

export function isSafeRefText(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 255 &&
    /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value) &&
    !value.includes("..") &&
    !value.includes("@{") &&
    !value.endsWith(".") &&
    !value.endsWith("/") &&
    !value.endsWith(".lock") &&
    !value.split("/").some((part) => part.length === 0 || part.startsWith("."))
  );
}

export function normalizeExpectedCommitSha(value: string, name: string): string {
  if (!/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(value)) {
    throw new Error(`GIT_INPUT_INVALID: ${name} must be a full commit SHA.`);
  }
  return value;
}

export async function resolveCommit(root: string, ref: string): Promise<string> {
  try {
    return (
      await runGit(root, [
        "rev-parse",
        "--verify",
        "--end-of-options",
        `${ref}^{commit}`,
      ])
    ).stdout.trim();
  } catch {
    throw new Error(
      "GIT_SOURCE_REF_INVALID: Source ref does not resolve to a commit.",
    );
  }
}

export async function resolveExactCommit(root: string, ref: string): Promise<string> {
  try {
    return (
      await runGit(root, [
        "rev-parse",
        "--verify",
        "--end-of-options",
        `${ref}^{commit}`,
      ])
    ).stdout.trim();
  } catch {
    throw new Error(
      `GIT_REMOTE_CHANGED: Required remote ref ${ref} is absent.`,
    );
  }
}

export async function readOptionalGitRef(
  root: string,
  ref: string,
): Promise<string | undefined> {
  const result = await runGit(root, [
    "rev-parse",
    "--verify",
    "--quiet",
    ref,
  ]).catch(() => undefined);
  return result?.stdout.trim() || undefined;
}

export async function mergeStateFilesPresent(root: string): Promise<string[]> {
  const names = ["MERGE_HEAD", "MERGE_MSG", "MERGE_MODE", "AUTO_MERGE"];
  const present: string[] = [];
  for (const name of names) {
    const path = (
      await runGit(root, ["rev-parse", "--git-path", name])
    ).stdout.trim();
    const absolutePath = isAbsolute(path) ? path : resolve(root, path);
    if (
      await access(absolutePath)
        .then(() => true)
        .catch(() => false)
    ) {
      present.push(name);
    }
  }
  return present;
}

export async function listRemoteTrackingRefs(
  root: string,
  remote: string,
): Promise<Record<string, string>> {
  const output = (
    await runGit(root, [
      "for-each-ref",
      "--format=%(refname)%00%(objectname)",
      `refs/remotes/${remote}/`,
    ])
  ).stdout;
  return Object.fromEntries(
    output
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [ref, sha] = line.split("\0");
        return [ref, sha] as const;
      })
      .filter(([ref, sha]) => Boolean(ref && sha)),
  );
}

export async function isAncestor(
  root: string,
  ancestor: string,
  descendant: string,
): Promise<boolean> {
  try {
    await runGit(root, ["merge-base", "--is-ancestor", ancestor, descendant]);
    return true;
  } catch (error) {
    if (error instanceof GitExecutionError && error.exitCode === 1)
      return false;
    throw error;
  }
}

export function assertCleanAttachedWorkspace(status: GitWorkspaceStatus): void {
  if (!status.trackedClean) {
    throw new Error(
      `GIT_WORKSPACE_NOT_CLEAN: staged=${status.staged.length}, unstaged=${status.unstaged.length}, untracked=${status.untracked.length}, conflicts=${status.conflicts.length}.`,
    );
  }
  if (!status.branch) {
    throw new Error(
      "GIT_DETACHED_HEAD: Operation requires an attached branch.",
    );
  }
}
