import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  mkdtemp,
  rm,
  mkdir,
  symlink,
  writeFile,
  lstat,
  readFile,
  readlink,
  readdir,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ensureSkillLinks, ensureSkillsSymlink, verifySymlinks } from "./manager.js";
import { exec } from "@sentry/dotagents-lib";

async function mkSkill(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
  await writeFile(join(path, "SKILL.md"), "skill");
}

describe("symlinks", () => {
  let dir: string;
  let agentsDir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "dotagents-test-"));
    agentsDir = join(dir, ".agents");
    await mkdir(join(agentsDir, "skills"), { recursive: true });
  });

  afterEach(async () => {
    await rm(dir, { recursive: true });
  });

  describe("ensureSkillsSymlink", () => {
    it("creates symlink when target dir does not exist", async () => {
      const targetDir = join(dir, ".claude");
      const result = await ensureSkillsSymlink(agentsDir, targetDir);

      expect(result.created).toBe(true);
      expect(result.migrated).toEqual([]);

      const stat = await lstat(join(targetDir, "skills"));
      expect(stat.isSymbolicLink()).toBe(true);

      const linkTarget = await readlink(join(targetDir, "skills"));
      expect(linkTarget).toBe("../.agents/skills");
    });

    it("creates symlink when target dir exists but skills/ does not", async () => {
      const targetDir = join(dir, ".claude");
      await mkdir(targetDir, { recursive: true });
      await writeFile(join(targetDir, "settings.json"), "{}");

      const result = await ensureSkillsSymlink(agentsDir, targetDir);
      expect(result.created).toBe(true);

      // settings.json should still be there
      const entries = await readdir(targetDir);
      expect(entries).toContain("settings.json");
      expect(entries).toContain("skills");
    });

    it("is idempotent when symlink already correct", async () => {
      const targetDir = join(dir, ".claude");
      await ensureSkillsSymlink(agentsDir, targetDir);
      const result = await ensureSkillsSymlink(agentsDir, targetDir);
      expect(result.created).toBe(false);
    });

    it("does not replace canonical skills when the target aliases the agents directory", async () => {
      const targetDir = join(dir, "agents-alias");
      const skillDir = join(agentsDir, "skills", "keep-me");
      await mkdir(skillDir, { recursive: true });
      await writeFile(join(skillDir, "SKILL.md"), "keep me");
      await symlink(agentsDir, targetDir, process.platform === "win32" ? "junction" : "dir");

      const result = await ensureSkillsSymlink(agentsDir, targetDir);

      expect(result).toEqual({ created: false, migrated: [] });
      expect((await lstat(join(agentsDir, "skills"))).isDirectory()).toBe(true);
      expect(await readFile(join(skillDir, "SKILL.md"), "utf-8")).toBe("keep me");
    });

    it("rejects a Copilot home that aliases the canonical skills target", async () => {
      const externalSkills = join(dir, "external-skills");
      const canonicalSkills = join(agentsDir, "skills");
      await rm(canonicalSkills, { recursive: true });
      await mkdir(externalSkills, { recursive: true });
      await symlink(
        externalSkills,
        canonicalSkills,
        process.platform === "win32" ? "junction" : "dir",
      );

      await expect(ensureSkillsSymlink(agentsDir, externalSkills)).rejects.toThrow(
        "paths overlap",
      );

      expect((await lstat(canonicalSkills)).isSymbolicLink()).toBe(true);
      expect(existsSync(join(externalSkills, "skills"))).toBe(false);
    });

    it("replaces wrong symlink", async () => {
      const targetDir = join(dir, ".claude");
      await mkdir(targetDir, { recursive: true });

      // Create a wrong symlink
      await symlink("/wrong/target", join(targetDir, "skills"));

      const result = await ensureSkillsSymlink(agentsDir, targetDir);
      expect(result.created).toBe(true);

      const linkTarget = await readlink(join(targetDir, "skills"));
      expect(linkTarget).toBe("../.agents/skills");
    });

    it("migrates existing real directory", async () => {
      const targetDir = join(dir, ".claude");
      const realSkillsDir = join(targetDir, "skills");
      await mkdir(join(realSkillsDir, "my-local-skill"), { recursive: true });
      await writeFile(
        join(realSkillsDir, "my-local-skill", "SKILL.md"),
        "---\nname: test\n---\n",
      );

      const result = await ensureSkillsSymlink(agentsDir, targetDir);
      expect(result.created).toBe(true);
      expect(result.migrated).toContain("my-local-skill");

      // Verify the skill was moved to .agents/skills/
      const agentsEntries = await readdir(join(agentsDir, "skills"));
      expect(agentsEntries).toContain("my-local-skill");

      // Verify symlink is now in place
      const stat = await lstat(join(targetDir, "skills"));
      expect(stat.isSymbolicLink()).toBe(true);
    });

    it("recreates a missing canonical skills directory before migration", async () => {
      const targetDir = join(dir, ".copilot");
      const nativeSkill = join(targetDir, "skills", "native-only");
      const canonicalSkills = join(agentsDir, "skills");
      await mkdir(nativeSkill, { recursive: true });
      await writeFile(join(nativeSkill, "SKILL.md"), "native skill");
      await rm(canonicalSkills, { recursive: true });

      const result = await ensureSkillsSymlink(agentsDir, targetDir);

      expect(result).toEqual({ created: true, migrated: ["native-only"] });
      expect(await readFile(join(canonicalSkills, "native-only", "SKILL.md"), "utf-8"))
        .toBe("native skill");
      expect((await lstat(join(targetDir, "skills"))).isSymbolicLink()).toBe(true);
    });

    it("fails before moving or deleting skills when migration names conflict", async () => {
      const targetDir = join(dir, ".copilot");
      const nativeSkills = join(targetDir, "skills");
      const canonicalSkills = join(agentsDir, "skills");
      await mkdir(join(nativeSkills, "unique"), { recursive: true });
      await mkdir(join(nativeSkills, "shared"), { recursive: true });
      await mkdir(join(canonicalSkills, "shared"), { recursive: true });
      await writeFile(join(nativeSkills, "unique", "SKILL.md"), "native unique");
      await writeFile(join(nativeSkills, "shared", "SKILL.md"), "native shared");
      await writeFile(join(canonicalSkills, "shared", "SKILL.md"), "canonical shared");

      await expect(ensureSkillsSymlink(agentsDir, targetDir)).rejects.toThrow(
        "these entries already exist",
      );

      expect((await lstat(nativeSkills)).isDirectory()).toBe(true);
      expect(await readFile(join(nativeSkills, "unique", "SKILL.md"), "utf-8")).toBe("native unique");
      expect(await readFile(join(nativeSkills, "shared", "SKILL.md"), "utf-8")).toBe("native shared");
      expect(await readFile(join(canonicalSkills, "shared", "SKILL.md"), "utf-8")).toBe("canonical shared");
      expect(existsSync(join(canonicalSkills, "unique"))).toBe(false);
    });

    it("removes migrated files from git index", async () => {
      // Initialize a git repo in the temp dir
      await exec("git", ["init"], { cwd: dir });
      await exec("git", ["config", "user.email", "test@test.com"], {
        cwd: dir,
      });
      await exec("git", ["config", "user.name", "Test"], { cwd: dir });
      await exec("git", ["config", "commit.gpgsign", "false"], { cwd: dir });

      // Create a real skills directory with a committed file
      const targetDir = join(dir, ".claude");
      const realSkillsDir = join(targetDir, "skills");
      await mkdir(join(realSkillsDir, "my-skill"), { recursive: true });
      await writeFile(
        join(realSkillsDir, "my-skill", "SKILL.md"),
        "---\nname: test\n---\n",
      );

      await exec("git", ["add", "."], { cwd: dir });
      await exec("git", ["commit", "-m", "initial"], { cwd: dir });

      // Verify file is tracked before migration
      const { stdout: before } = await exec(
        "git",
        ["ls-files", ".claude/skills/"],
        { cwd: dir },
      );
      expect(before.trim()).toContain("my-skill/SKILL.md");

      // Run the symlink migration
      const result = await ensureSkillsSymlink(agentsDir, targetDir);
      expect(result.created).toBe(true);
      expect(result.migrated).toContain("my-skill");

      // Verify file is no longer in git index
      const { stdout: after } = await exec(
        "git",
        ["ls-files", ".claude/skills/"],
        { cwd: dir },
      );
      expect(after.trim()).toBe("");

      // Verify the skill was moved to .agents/skills/
      const agentsEntries = await readdir(join(agentsDir, "skills"));
      expect(agentsEntries).toContain("my-skill");
    }, 30_000);
  });

  describe("verifySymlinks", () => {
    it("returns no issues when all symlinks correct", async () => {
      const targetDir = join(dir, ".claude");
      await ensureSkillsSymlink(agentsDir, targetDir);

      const issues = await verifySymlinks(agentsDir, [targetDir]);
      expect(issues).toEqual([]);
    });

    it("reports missing symlink", async () => {
      const targetDir = join(dir, ".claude");
      const issues = await verifySymlinks(agentsDir, [targetDir]);
      expect(issues).toHaveLength(1);
      expect(issues[0]?.issue).toContain("does not exist");
    });

    it("reports non-symlink directory", async () => {
      const targetDir = join(dir, ".claude");
      await mkdir(join(targetDir, "skills"), { recursive: true });

      const issues = await verifySymlinks(agentsDir, [targetDir]);
      expect(issues).toHaveLength(1);
      expect(issues[0]?.issue).toContain("not a symlink");
    });
  });
  describe("ensureSkillLinks", () => {
    it("replaces a directory link and moves Claude Code's folders back", async () => {
      const shared = join(agentsDir, "skills");
      const claudeDir = join(dir, ".claude");
      await mkSkill(join(shared, "pdf"));
      await mkSkill(join(shared, "synced", "acct", "doc"));
      await mkdir(join(shared, ".trash", "x"), { recursive: true });
      await mkdir(join(shared, ".staging", "y"), { recursive: true });
      await mkdir(claudeDir);
      await symlink("../.agents/skills", join(claudeDir, "skills"));

      const result = await ensureSkillLinks(agentsDir, claudeDir);

      const skills = join(claudeDir, "skills");
      expect((await lstat(skills)).isDirectory()).toBe(true);
      expect(await readlink(join(skills, "pdf"))).toBe("../../.agents/skills/pdf");
      expect(existsSync(join(skills, "synced", "acct", "doc", "SKILL.md"))).toBe(true);
      expect(existsSync(join(skills, ".trash", "x"))).toBe(true);
      expect(existsSync(join(skills, ".staging", "y"))).toBe(true);
      expect((await readdir(shared)).toSorted()).toEqual(["pdf"]);
      expect(result.conflicts).toEqual([]);

      expect(await ensureSkillLinks(agentsDir, claudeDir)).toEqual({ changes: [], conflicts: [] });
    });

    it("finishes an interrupted migration", async () => {
      const shared = join(agentsDir, "skills");
      const skills = join(dir, ".claude", "skills");
      await mkSkill(join(shared, "pdf"));
      await mkdir(join(shared, ".trash", "x"), { recursive: true });
      await mkdir(join(skills, "synced"), { recursive: true });

      await ensureSkillLinks(agentsDir, join(dir, ".claude"));

      expect(existsSync(join(skills, ".trash", "x"))).toBe(true);
      expect(existsSync(join(shared, ".trash"))).toBe(false);
      expect(existsSync(join(skills, "pdf", "SKILL.md"))).toBe(true);
    });

    it("leaves names that are taken and the user's own entries alone", async () => {
      const shared = join(agentsDir, "skills");
      const skills = join(dir, ".claude", "skills");
      await mkSkill(join(shared, "pdf"));
      await mkSkill(join(skills, "pdf"));
      await mkSkill(join(skills, "mine"));
      await mkSkill(join(dir, "elsewhere"));
      await symlink("../../elsewhere", join(skills, "linked"));
      await symlink("../../missing", join(skills, "broken"));
      await symlink("../../.agents/skills/gone", join(skills, "gone"));

      const result = await ensureSkillLinks(agentsDir, join(dir, ".claude"));

      expect(result.conflicts).toEqual([join(skills, "pdf")]);
      expect(result.changes).toEqual([`remove stale link ${join(skills, "gone")}`]);
      expect((await lstat(join(skills, "pdf"))).isDirectory()).toBe(true);
      expect((await readdir(skills)).toSorted()).toEqual(["broken", "linked", "mine", "pdf"]);
    });

    it("relinks a skill whose name holds a broken shared link", async () => {
      const skills = join(dir, ".claude", "skills");
      await mkSkill(join(agentsDir, "skills", "pdf"));
      await mkdir(skills, { recursive: true });
      await symlink("../../.agents/skills/renamed", join(skills, "pdf"));

      const result = await ensureSkillLinks(agentsDir, join(dir, ".claude"));

      expect(result.conflicts).toEqual([]);
      expect(existsSync(join(skills, "pdf", "SKILL.md"))).toBe(true);
    });
  });
});
