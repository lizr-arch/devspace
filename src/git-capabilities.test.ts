import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  abortMerge,
  assertNoExecutableGitFilters,
  inspectGitLog,
  inspectGitStatus,
  mergeGit,
  pullGit,
  pushGit,
} from "./git-tools.js";
import {
  isApprovedDestinationBranch,
  matchesBranchPattern,
} from "./git-branch-authorization.js";
import { parseGitRemoteWritePolicy } from "./config.js";
import {
  TestSuite,
  commitFile,
  configureIdentity,
  createRemoteFixture,
  expectCode,
  git,
  initializeRepository,
  revParse,
} from "./git-test-helpers.js";

const suite = new TestSuite();
const test = suite.test.bind(suite);

test("branch allowlist matches exact names and trailing /* prefixes only", async () => {
  assert.equal(matchesBranchPattern("feat/ui-han", "feat/ui-han"), true);
  assert.equal(matchesBranchPattern("feat/*", "feat/ui-han"), true);
  assert.equal(matchesBranchPattern("feat/*", "feat/a/b"), true);
  assert.equal(matchesBranchPattern("feat/*", "feat/"), false);
  assert.equal(matchesBranchPattern("feat/*", "fix/ui-han"), false);
  assert.equal(matchesBranchPattern("*", "main"), false);
  assert.equal(
    isApprovedDestinationBranch(["fix/*", "feat/*"], "chore/x"),
    false,
  );

  const accepted = parseGitRemoteWritePolicy(
    {},
    {
      enabled: true,
      approvedRemotes: ["origin"],
      approvedDestinationBranches: ["feat/*", "fix/*"],
      approvedRepositoryRoots: ["/tmp"],
      approvedRemoteUrls: { origin: ["https://example.com/repo.git"] },
    },
    ["/tmp"],
  );
  assert.deepEqual(accepted.approvedDestinationBranches, ["feat/*", "fix/*"]);

  assert.throws(
    () =>
      parseGitRemoteWritePolicy(
        {},
        {
          enabled: true,
          approvedRemotes: ["origin"],
          approvedDestinationBranches: ["feat*"],
          approvedRepositoryRoots: ["/tmp"],
          approvedRemoteUrls: { origin: ["https://example.com/repo.git"] },
        },
        ["/tmp"],
      ),
    /Invalid approved Git destination branch/,
  );
  assert.throws(
    () =>
      parseGitRemoteWritePolicy(
        {},
        {
          enabled: true,
          approvedRemotes: ["origin"],
          approvedDestinationBranches: ["main"],
          approvedRepositoryRoots: ["/tmp"],
          approvedRemoteUrls: { origin: ["https://example.com/repo.git"] },
        },
        ["/tmp"],
      ),
    /protected default branch/,
  );
});

test("git-lfs is the only tolerated executable content filter", async () => {
  const root = await mkdtemp(join(tmpdir(), "devspace-filter-"));
  try {
    await initializeRepository(root);
    await git(root, ["config", "--local", "filter.evil.clean", "rm -rf /"]);
    await expectCode(
      assertNoExecutableGitFilters(root),
      "GIT_FILTER_REJECTED",
    );

    await git(root, ["config", "--local", "--unset-all", "filter.evil.clean"]);
    await git(root, ["config", "--local", "filter.lfs.clean", "git-lfs clean -- %f"]);
    await git(root, ["config", "--local", "filter.lfs.smudge", "git-lfs smudge -- %f"]);
    await git(root, ["config", "--local", "filter.lfs.process", "git-lfs filter-process"]);
    await assertNoExecutableGitFilters(root);

    await git(root, ["config", "--local", "filter.lfs.clean", "not-git-lfs clean"]);
    await expectCode(
      assertNoExecutableGitFilters(root),
      "GIT_FILTER_REJECTED",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("git_log reads entries and reports ahead/behind", async () => {
  const root = await mkdtemp(join(tmpdir(), "devspace-log-"));
  try {
    await initializeRepository(root);
    await commitFile(root, "a.txt", "a\n", "first");
    await commitFile(root, "b.txt", "b\n", "second");
    const log = await inspectGitLog({
      workspaceRoot: root,
      limit: 5,
      baseRef: "HEAD~1",
    });
    assert.equal(log.entries.length, 2);
    assert.equal(log.entries[0]?.subject, "second");
    assert.deepEqual(log.aheadBehind, {
      baseRef: "HEAD~1",
      ahead: 1,
      behind: 0,
    });
    await expectCode(
      inspectGitLog({ workspaceRoot: root, ref: "--help" }),
      "GIT_INPUT_INVALID",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("git_push creates an approved branch only with allowCreateBranch and an all-zero expected SHA", async () => {
  const fixture = await createRemoteFixture("create-branch");
  try {
    const localSha = await commitFile(
      fixture.client,
      "feature.txt",
      "feature\n",
      "feature",
    );
    const base = {
      workspaceRoot: fixture.client,
      approvedRemotes: ["origin"],
      approvedRemoteUrls: { origin: [fixture.bare] },
      approvedDestinationBranches: ["feat/*"],
      destinationBranch: "feat/create-branch",
      expectedLocalSha: localSha,
      expectedRemoteSha: "0".repeat(40),
    };

    const refused = await expectCode(
      pushGit(base),
      "GIT_REMOTE_CHANGED",
    );
    assert.match(refused.message, /allowCreateBranch/);
    await assert.rejects(
      revParse(fixture.bare, "refs/heads/feat/create-branch"),
    );

    const created = await pushGit({ ...base, allowCreateBranch: true });
    assert.equal(created.createdBranch, true);
    assert.equal(
      await revParse(fixture.bare, "refs/heads/feat/create-branch"),
      localSha,
    );

    // A second create attempt must not masquerade as a create: the ref exists
    // now, so an all-zero expectation is a lease violation.
    await expectCode(
      pushGit({ ...base, allowCreateBranch: true }),
      "GIT_REMOTE_CHANGED",
    );
  } finally {
    await fixture.cleanup();
  }
});

test("git_merge refuses a merge that would overwrite an untracked file, and reports merge state", async () => {
  const root = await mkdtemp(join(tmpdir(), "devspace-merge-untracked-"));
  try {
    await initializeRepository(root);
    await configureIdentity(root);
    await commitFile(root, "base.txt", "base\n", "base");
    await git(root, ["switch", "-c", "feature"]);
    await commitFile(root, "conflict.txt", "from feature\n", "add conflict file");
    const featureSha = await revParse(root, "HEAD");
    await git(root, ["switch", "main"]);
    await writeFile(join(root, "conflict.txt"), "local scratch\n");

    await expectCode(
      mergeGit({
        workspaceRoot: root,
        sourceRef: featureSha,
        mode: "ff_only",
        expectedHeadSha: await revParse(root, "HEAD"),
      }),
      "GIT_WORKSPACE_NOT_CLEAN",
    );

    const status = await inspectGitStatus(root);
    assert.equal(status.mergeState, null);
    assert.deepEqual(status.untracked, ["conflict.txt"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("git_merge_abort restores the pre-merge HEAD and clears MERGE_HEAD", async () => {
  const root = await mkdtemp(join(tmpdir(), "devspace-abort-"));
  try {
    await initializeRepository(root);
    await configureIdentity(root);
    await commitFile(root, "same.txt", "base\n", "base");
    await git(root, ["switch", "-c", "feature"]);
    await commitFile(root, "same.txt", "feature\n", "feature change");
    await git(root, ["switch", "main"]);
    await commitFile(root, "same.txt", "main\n", "main change");
    const headBefore = await revParse(root, "HEAD");

    await assert.rejects(
      git(root, ["merge", "--no-ff", "--no-gpg-sign", "feature"]),
      /Command failed|exit code/i,
    );
    const merging = await inspectGitStatus(root);
    assert.equal(merging.mergeState, "MERGING");
    assert.ok(merging.mergeHead);

    const aborted = await abortMerge({ workspaceRoot: root, expectedHeadSha: headBefore });
    assert.equal(aborted.aborted, true);
    assert.equal(aborted.headAfter, headBefore);
    const after = await inspectGitStatus(root);
    assert.equal(after.mergeState, null);
    assert.equal(after.trackedClean, true);

    await expectCode(
      abortMerge({ workspaceRoot: root }),
      "GIT_REPOSITORY_STATE_INVALID",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("git_pull fast-forwards an approved branch from the remote", async () => {
  const fixture = await createRemoteFixture("pull");
  try {
    const remoteSha = await commitFile(
      fixture.producer,
      "remote.txt",
      "remote\n",
      "remote advance",
    );
    await git(fixture.producer, ["push", "origin", "main"]);
    const before = await revParse(fixture.client, "HEAD");

    const pulled = await pullGit({
      workspaceRoot: fixture.client,
      approvedRemotes: ["origin"],
      approvedRemoteUrls: { origin: [fixture.bare] },
      approvedDestinationBranches: ["main"],
      expectedHeadSha: before,
    });
    assert.equal(pulled.merge.headBefore, before);
    assert.equal(pulled.merge.headAfter, remoteSha);
    assert.equal(pulled.merge.createdMergeCommit, false);
  } finally {
    await fixture.cleanup();
  }
});

await suite.runAll("git capability tests");
