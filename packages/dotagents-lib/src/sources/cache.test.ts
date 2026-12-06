import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ensureCached, sanitizeCacheKey, validateCacheKey, CacheError } from "./cache.js";
import { exec } from "../utils/exec.js";

async function configureTestGitRepo(repoDir: string): Promise<void> {
  await exec("git", ["config", "user.email", "test@test.com"], { cwd: repoDir });
  await exec("git", ["config", "user.name", "Test"], { cwd: repoDir });
  await exec("git", ["config", "commit.gpgsign", "false"], { cwd: repoDir });
}

describe("validateCacheKey", () => {
  it.each([
    ["empty string", ""],
    ["absolute unix path", "/etc/passwd"],
    ["absolute windows path", "C:\\Windows\\System32"],
    ["parent traversal", "owner/../../etc"],
    ["leading parent", "../escape"],
    ["bare parent", ".."],
    ["bare current", "."],
    ["embedded dot segment", "owner/./repo"],
    ["backslash", "owner\\repo"],
    ["double slash", "owner//repo"],
  ])("rejects %s", (_label, key) => {
    expect(() => validateCacheKey(key)).toThrow(CacheError);
  });

  it.each([
    "owner/repo",
    "owner-with-dash/repo.with.dots",
    "git.corp.example.com/team/skills",
    "wellknown/cli.sentry.dev/path",
  ])("accepts %s", (key) => {
    expect(() => validateCacheKey(key)).not.toThrow();
  });
});

describe("sanitizeCacheKey", () => {
  it.each([
    ["file:///home/me/repo", "home/me/repo"],
    ["file:///C:/Users/me/repo", "C/Users/me/repo"],
    ["C:\\Users\\me\\repo.git", "C/Users/me/repo"],
  ])("turns %s into a valid key", (url, key) => {
    expect(sanitizeCacheKey(url)).toBe(key);
    expect(() => validateCacheKey(key)).not.toThrow();
  });
});

describe("ensureCached", () => {
  let tmpDir: string;
  let stateDir: string;
  let remoteDir: string;
  let repoDir: string;

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "dotagents-cache-"));
    stateDir = join(tmpDir, "state");
    remoteDir = join(tmpDir, "remote.git");
    repoDir = join(tmpDir, "repo");

    await exec("git", ["init", "--bare", "--initial-branch=main", remoteDir]);
    await exec("git", ["clone", remoteDir, repoDir]);
    await configureTestGitRepo(repoDir);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(tmpDir, { recursive: true, force: true });
  });

  it("picks up upstream changes on repeated calls", async () => {
    await writeFile(join(repoDir, "README.md"), "first\n");
    await exec("git", ["add", "README.md"], { cwd: repoDir });
    await exec("git", ["commit", "-m", "initial"], { cwd: repoDir });
    await exec("git", ["push", "origin", "main"], { cwd: repoDir });

    const first = await ensureCached({
      stateDir,
      url: remoteDir,
      cacheKey: "test/repo",
    });

    // Push a new commit upstream
    await writeFile(join(repoDir, "README.md"), "second\n");
    await exec("git", ["add", "README.md"], { cwd: repoDir });
    await exec("git", ["commit", "-m", "second"], { cwd: repoDir });
    await exec("git", ["push", "origin", "main"], { cwd: repoDir });
    const { stdout } = await exec("git", ["rev-parse", "HEAD"], { cwd: repoDir });
    const latestCommit = stdout.trim();

    const second = await ensureCached({
      stateDir,
      url: remoteDir,
      cacheKey: "test/repo",
    });

    expect(second.commit).toBe(latestCommit);
    expect(second.commit).not.toBe(first.commit);
  });

  it("can reuse an existing checkout without refreshing it", async () => {
    await writeFile(join(repoDir, "README.md"), "first\n");
    await exec("git", ["add", "README.md"], { cwd: repoDir });
    await exec("git", ["commit", "-m", "initial"], { cwd: repoDir });
    await exec("git", ["push", "origin", "main"], { cwd: repoDir });

    const first = await ensureCached({
      stateDir,
      url: remoteDir,
      cacheKey: "test/repo",
    });

    await writeFile(join(repoDir, "README.md"), "second\n");
    await exec("git", ["add", "README.md"], { cwd: repoDir });
    await exec("git", ["commit", "-m", "second"], { cwd: repoDir });
    await exec("git", ["push", "origin", "main"], { cwd: repoDir });

    const updated = await ensureCached({
      stateDir,
      url: remoteDir,
      cacheKey: "test/repo",
    });
    const reused = await ensureCached({
      stateDir,
      url: remoteDir,
      cacheKey: "test/repo",
      reuse: {
        repoDir: first.repoDir,
        commit: first.commit,
      },
    });
    const refreshed = await ensureCached({
      stateDir,
      url: remoteDir,
      cacheKey: "test/repo",
    });

    expect(reused.commit).toBe(first.commit);
    expect(updated.commit).not.toBe(first.commit);
    expect(refreshed.commit).not.toBe(first.commit);
  });

  it("serializes concurrent first-time clones for the same cache key", async () => {
    await writeFile(join(repoDir, "README.md"), "first\n");
    await exec("git", ["add", "README.md"], { cwd: repoDir });
    await exec("git", ["commit", "-m", "initial"], { cwd: repoDir });
    await exec("git", ["push", "origin", "main"], { cwd: repoDir });
    const { stdout } = await exec("git", ["rev-parse", "HEAD"], { cwd: repoDir });
    const latestCommit = stdout.trim();

    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        ensureCached({
          stateDir,
          url: remoteDir,
          cacheKey: "test/repo",
        }),
      ),
    );

    expect(results.map((result) => result.commit)).toEqual(
      Array.from({ length: 5 }, () => latestCommit),
    );
  });

  it("replaces stale non-git cache directories before cloning", async () => {
    await writeFile(join(repoDir, "README.md"), "first\n");
    await exec("git", ["add", "README.md"], { cwd: repoDir });
    await exec("git", ["commit", "-m", "initial"], { cwd: repoDir });
    await exec("git", ["push", "origin", "main"], { cwd: repoDir });
    const { stdout } = await exec("git", ["rev-parse", "HEAD"], { cwd: repoDir });
    const latestCommit = stdout.trim();

    const staleDir = join(stateDir, "test", "repo");
    await mkdir(staleDir, { recursive: true });
    await writeFile(join(staleDir, "partial-clone"), "stale\n");

    const result = await ensureCached({
      stateDir,
      url: remoteDir,
      cacheKey: "test/repo",
    });

    expect(result.commit).toBe(latestCommit);
  });

  it("refreshes an unpinned cache after a pinned ref fetch", async () => {
    await writeFile(join(repoDir, "README.md"), "first\n");
    await exec("git", ["add", "README.md"], { cwd: repoDir });
    await exec("git", ["commit", "-m", "initial"], { cwd: repoDir });
    const { stdout: initialStdout } = await exec("git", ["rev-parse", "HEAD"], { cwd: repoDir });
    const initialCommit = initialStdout.trim();
    await exec("git", ["branch", "stable", initialCommit], { cwd: repoDir });
    await exec("git", ["push", "origin", "main", "stable"], { cwd: repoDir });

    const first = await ensureCached({
      stateDir,
      url: remoteDir,
      cacheKey: "test/repo",
    });

    await writeFile(join(repoDir, "README.md"), "second\n");
    await exec("git", ["add", "README.md"], { cwd: repoDir });
    await exec("git", ["commit", "-m", "second"], { cwd: repoDir });
    await exec("git", ["push", "origin", "main", "stable"], { cwd: repoDir });
    const { stdout: latestStdout } = await exec("git", ["rev-parse", "HEAD"], { cwd: repoDir });
    const latestCommit = latestStdout.trim();

    const pinned = await ensureCached({
      stateDir,
      url: remoteDir,
      cacheKey: "test/repo",
      ref: "stable",
    });
    expect(pinned.commit).toBe(initialCommit);

    const unpinned = await ensureCached({
      stateDir,
      url: remoteDir,
      cacheKey: "test/repo",
    });

    expect(first.commit).toBe(initialCommit);
    expect(unpinned.commit).toBe(latestCommit);
  });

  it("refreshes an unpinned cache after minimum_release_age checked out an older commit", async () => {
    await writeFile(join(repoDir, "README.md"), "old\n");
    await exec("git", ["add", "README.md"], { cwd: repoDir });
    await exec("git", ["commit", "-m", "old commit", "--date", "2020-01-01T00:00:00"], {
      cwd: repoDir,
      env: { ...process.env, GIT_COMMITTER_DATE: "2020-01-01T00:00:00" },
    });
    const { stdout: oldStdout } = await exec("git", ["rev-parse", "HEAD"], { cwd: repoDir });
    const oldCommit = oldStdout.trim();
    await exec("git", ["push", "origin", "main"], { cwd: repoDir });

    await writeFile(join(repoDir, "README.md"), "new\n");
    await exec("git", ["add", "README.md"], { cwd: repoDir });
    await exec("git", ["commit", "-m", "new commit"], { cwd: repoDir });
    await exec("git", ["push", "origin", "main"], { cwd: repoDir });
    const { stdout: latestStdout } = await exec("git", ["rev-parse", "HEAD"], { cwd: repoDir });
    const latestCommit = latestStdout.trim();

    const ageGated = await ensureCached({
      stateDir,
      url: remoteDir,
      cacheKey: "test/repo",
      minimumReleaseAge: 1,
    });
    expect(ageGated.commit).toBe(oldCommit);

    const unpinned = await ensureCached({
      stateDir,
      url: remoteDir,
      cacheKey: "test/repo",
    });
    expect(unpinned.commit).toBe(latestCommit);
  });

  it("preserves the caller's repository, files, and index with inherited git variables", async () => {
    await writeFile(join(repoDir, "README.md"), "first\n");
    await exec("git", ["add", "README.md"], { cwd: repoDir });
    await exec("git", ["commit", "-m", "initial"], { cwd: repoDir });
    await writeFile(join(repoDir, "README.md"), "second\n");
    await exec("git", ["commit", "-am", "second"], { cwd: repoDir });
    await exec("git", ["push", "origin", "main"], { cwd: repoDir });

    const cached = await ensureCached({
      stateDir,
      url: remoteDir,
      cacheKey: "test/repo",
    });

    // A post-merge hook in a linked worktree inherits GIT_DIR for the
    // repository being merged, here one with an unpushed commit.
    await writeFile(join(repoDir, "README.md"), "local\n");
    await exec("git", ["commit", "-am", "local"], { cwd: repoDir });
    const { stdout } = await exec("git", ["rev-parse", "HEAD"], { cwd: repoDir });
    const callerHead = stdout.trim();
    await writeFile(join(repoDir, "staged.txt"), "staged\n");
    await exec("git", ["add", "staged.txt"], { cwd: repoDir });
    await writeFile(join(repoDir, "README.md"), "unstaged\n");
    vi.stubEnv("GIT_DIR", join(repoDir, ".git"));
    vi.stubEnv("GIT_WORK_TREE", repoDir);
    vi.stubEnv("GIT_INDEX_FILE", join(repoDir, ".git", "index"));

    const refreshed = await ensureCached({
      stateDir,
      url: remoteDir,
      cacheKey: "test/repo",
    });
    vi.unstubAllEnvs();

    const { stdout: headStdout } = await exec("git", ["rev-parse", "HEAD"], { cwd: repoDir });
    const { stdout: stagedStdout } = await exec("git", ["diff", "--cached", "--name-only"], { cwd: repoDir });
    expect(headStdout.trim()).toBe(callerHead);
    expect(existsSync(join(repoDir, ".git", "shallow"))).toBe(false);
    expect(stagedStdout.trim()).toBe("staged.txt");
    expect(await readFile(join(repoDir, "README.md"), "utf-8")).toBe("unstaged\n");
    expect(await readFile(join(refreshed.repoDir, "README.md"), "utf-8")).toBe("second\n");
    expect(refreshed.commit).toBe(cached.commit);
  });
});
