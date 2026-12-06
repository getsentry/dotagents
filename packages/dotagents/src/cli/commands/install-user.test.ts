import { describe, it, expect, afterEach, vi } from "vitest";
import { mkdtemp, mkdir, readFile, readlink, rm, writeFile, lstat, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import { tmpdir } from "node:os";

const SKILL_MD = `---
name: pdf
description: Test skill pdf
---

# pdf
`;

describe("runInstall user scope", () => {
  let tmpDir: string | undefined;
  const previousHome = process.env["HOME"];
  const previousDotagentsHome = process.env["DOTAGENTS_HOME"];
  const previousStateDir = process.env["DOTAGENTS_STATE_DIR"];
  const previousCopilotHome = process.env["COPILOT_HOME"];

  afterEach(async () => {
    if (previousHome === undefined) {
      delete process.env["HOME"];
    } else {
      process.env["HOME"] = previousHome;
    }
    if (previousDotagentsHome === undefined) {
      delete process.env["DOTAGENTS_HOME"];
    } else {
      process.env["DOTAGENTS_HOME"] = previousDotagentsHome;
    }
    if (previousStateDir === undefined) {
      delete process.env["DOTAGENTS_STATE_DIR"];
    } else {
      process.env["DOTAGENTS_STATE_DIR"] = previousStateDir;
    }
    if (previousCopilotHome === undefined) {
      delete process.env["COPILOT_HOME"];
    } else {
      process.env["COPILOT_HOME"] = previousCopilotHome;
    }
    vi.resetModules();

    if (tmpDir) {
      await rm(tmpDir, { recursive: true });
      tmpDir = undefined;
    }
  });

  it("installs a user-scope path skill and writes the user agent skill symlink", async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "dotagents-user-install-"));
    const homeDir = join(tmpDir, "home");
    const dotagentsHome = join(tmpDir, "agents");
    const stateDir = join(tmpDir, "state");
    const copilotHome = join(tmpDir, "copilot");
    const sourceDir = join(dotagentsHome, "skill-source", "pdf");

    process.env["HOME"] = homeDir;
    process.env["DOTAGENTS_HOME"] = dotagentsHome;
    process.env["DOTAGENTS_STATE_DIR"] = stateDir;
    process.env["COPILOT_HOME"] = copilotHome;
    vi.resetModules();

    const [{ runInstall }, { resolveScope }, { loadLockfile }] = await Promise.all([
      import("./install.js"),
      import("../../scope.js"),
      import("../../lockfile/loader.js"),
    ]);

    await mkdir(sourceDir, { recursive: true });
    await mkdir(homeDir, { recursive: true });
    await mkdir(copilotHome, { recursive: true });
    await writeFile(join(sourceDir, "SKILL.md"), SKILL_MD);
    await writeFile(
      join(homeDir, ".claude.json"),
      JSON.stringify({
        theme: "dark",
        mcpServers: {
          manual: { command: "manual" },
          fixture: { command: "old" },
        },
      }),
    );
    await writeFile(
      join(copilotHome, "mcp-config.json"),
      JSON.stringify({ mcpServers: { manual: { command: "manual" } } }),
    );
    const scope = resolveScope("user");
    await mkdir(scope.root, { recursive: true });
    await writeFile(
      scope.configPath,
      `version = 1
agents = ["claude", "copilot"]

[[skills]]
name = "pdf"
source = "path:skill-source/pdf"

[[mcp]]
name = "fixture"
command = "node"
args = ["server.js"]
`,
    );

    const result = await runInstall({ scope });

    expect(result.installed).toEqual(["pdf"]);
    expect(existsSync(join(scope.skillsDir, "pdf", "SKILL.md"))).toBe(true);
    expect(await readFile(join(scope.skillsDir, "pdf", "SKILL.md"), "utf-8")).toBe(SKILL_MD);

    const claudeSkills = join(homeDir, ".claude", "skills");
    expect((await lstat(claudeSkills)).isDirectory()).toBe(true);
    expect(await readlink(join(claudeSkills, "pdf"))).toBe(relative(claudeSkills, join(scope.skillsDir, "pdf")));

    const copilotSkillsLink = join(copilotHome, "skills");
    expect((await lstat(copilotSkillsLink)).isSymbolicLink()).toBe(true);
    expect(await readlink(copilotSkillsLink)).toBe(relative(copilotHome, scope.skillsDir));

    expect(JSON.parse(await readFile(join(homeDir, ".claude.json"), "utf-8"))).toEqual({
      theme: "dark",
      mcpServers: {
        manual: { command: "manual" },
        fixture: { command: "node", args: ["server.js"] },
      },
    });
    expect(JSON.parse(await readFile(join(copilotHome, "mcp-config.json"), "utf-8"))).toEqual({
      mcpServers: {
        manual: { command: "manual" },
        fixture: { command: "node", args: ["server.js"] },
      },
    });
    if (process.platform !== "win32") {
      expect((await stat(join(copilotHome, "mcp-config.json"))).mode & 0o777).toBe(0o600);
    }

    const mcpPath = join(homeDir, ".claude.json");
    const beforeEmptyInstall = await readFile(mcpPath, "utf-8");
    await writeFile(
      scope.configPath,
      `version = 1
agents = ["claude", "copilot"]

[[skills]]
name = "pdf"
source = "path:skill-source/pdf"
`,
    );
    await runInstall({ scope });
    expect(await readFile(mcpPath, "utf-8")).toBe(beforeEmptyInstall);

    const lockfile = await loadLockfile(scope.lockPath);
    expect(lockfile!.skills["pdf"]).toEqual({ source: "path:skill-source/pdf" });
  });

  it("shares a skill created in ~/.claude/skills on sync and unlinks it on remove", async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "dotagents-user-install-"));
    const homeDir = join(tmpDir, "home");
    process.env["HOME"] = homeDir;
    process.env["DOTAGENTS_HOME"] = join(tmpDir, "agents");
    process.env["DOTAGENTS_STATE_DIR"] = join(tmpDir, "state");
    vi.resetModules();

    const [{ runSync }, { runRemove }, { resolveScope }] = await Promise.all([
      import("./sync.js"),
      import("./remove.js"),
      import("../../scope.js"),
    ]);

    const scope = resolveScope("user");
    await mkdir(scope.skillsDir, { recursive: true });
    await writeFile(scope.configPath, 'version = 1\nagents = ["claude"]\n');
    const claudeSkills = join(homeDir, ".claude", "skills");
    await mkdir(join(claudeSkills, "notes"), { recursive: true });
    await writeFile(join(claudeSkills, "notes", "SKILL.md"), SKILL_MD);

    const result = await runSync({ scope });

    expect(result.adopted).toEqual(["notes"]);
    expect(await readFile(join(scope.skillsDir, "notes", "SKILL.md"), "utf-8")).toBe(SKILL_MD);
    expect(await readlink(join(claudeSkills, "notes"))).toBe(join("..", "..", "..", "agents", "skills", "notes"));
    expect(await readFile(scope.configPath, "utf-8")).toContain('name = "notes"');

    await runRemove({ scope, name: "notes" });

    expect(existsSync(join(scope.skillsDir, "notes"))).toBe(false);
    await expect(lstat(join(claudeSkills, "notes"))).rejects.toThrow(/ENOENT/);
  });

  it("links Antigravity global skills and merges its global MCP config", async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "dotagents-user-install-"));
    const homeDir = join(tmpDir, "home");
    const geminiConfig = join(homeDir, ".gemini", "config");
    process.env["HOME"] = homeDir;
    process.env["DOTAGENTS_HOME"] = join(tmpDir, "agents");
    process.env["DOTAGENTS_STATE_DIR"] = join(tmpDir, "state");
    vi.resetModules();

    const [{ runInstall }, { resolveScope }] = await Promise.all([
      import("./install.js"),
      import("../../scope.js"),
    ]);

    await mkdir(geminiConfig, { recursive: true });
    const manual = { command: "manual-server" };
    await writeFile(join(geminiConfig, "mcp_config.json"), JSON.stringify({ mcpServers: { manual } }));
    const scope = resolveScope("user");
    await mkdir(scope.root, { recursive: true });
    await writeFile(
      scope.configPath,
      `version = 1
agents = ["antigravity"]

[[mcp]]
name = "fixture"
command = "node"
args = ["server.js"]
`,
    );

    await runInstall({ scope });

    const skillsLink = join(geminiConfig, "skills");
    expect((await lstat(skillsLink)).isSymbolicLink()).toBe(true);
    expect(await readlink(skillsLink)).toBe(relative(geminiConfig, scope.skillsDir));
    expect(JSON.parse(await readFile(join(geminiConfig, "mcp_config.json"), "utf-8"))).toEqual({
      mcpServers: {
        manual,
        fixture: { command: "node", args: ["server.js"] },
      },
    });
  });
});
