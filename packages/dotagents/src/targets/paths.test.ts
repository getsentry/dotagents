import { describe, it, expect, vi } from "vitest";
import { join } from "node:path";
import { homedir } from "node:os";
import { getUserMcpTarget } from "./paths.js";
import { getAgent } from "./registry.js";

describe("getUserMcpTarget", () => {
  const home = homedir();

  it("claude targets ~/.claude.json (shared)", () => {
    const t = getUserMcpTarget("claude");
    expect(t.filePath).toBe(join(home, ".claude.json"));
    expect(t.shared).toBe(true);
  });

  it("cursor targets ~/.cursor/mcp.json (not shared)", () => {
    const t = getUserMcpTarget("cursor");
    expect(t.filePath).toBe(join(home, ".cursor", "mcp.json"));
    expect(t.shared).toBe(false);
  });

  it("codex targets ~/.codex/config.toml (shared)", () => {
    const t = getUserMcpTarget("codex");
    expect(t.filePath).toBe(join(home, ".codex", "config.toml"));
    expect(t.shared).toBe(true);
  });

  it("vscode targets platform-specific path (not shared)", () => {
    const t = getUserMcpTarget("vscode");
    expect(t.shared).toBe(false);
    // Path varies by platform; just verify it ends with the expected file
    expect(t.filePath).toMatch(/mcp\.json$/);
  });

  it("opencode targets ~/.config/opencode/opencode.json (shared)", () => {
    const t = getUserMcpTarget("opencode");
    expect(t.filePath).toBe(join(home, ".config", "opencode", "opencode.json"));
    expect(t.shared).toBe(true);
  });

  it("copilot targets ~/.copilot/mcp-config.json by default", () => {
    const previous = process.env["COPILOT_HOME"];
    delete process.env["COPILOT_HOME"];
    try {
      const t = getUserMcpTarget("copilot");
      expect(t.filePath).toBe(join(home, ".copilot", "mcp-config.json"));
      expect(t.shared).toBe(false);
      expect(t.mode).toBe(process.platform === "win32" ? undefined : 0o600);
    } finally {
      if (previous === undefined) {
        delete process.env["COPILOT_HOME"];
      } else {
        process.env["COPILOT_HOME"] = previous;
      }
    }
  });

  it("copilot honors COPILOT_HOME", () => {
    const previous = process.env["COPILOT_HOME"];
    process.env["COPILOT_HOME"] = join(home, "custom-copilot");
    try {
      expect(getUserMcpTarget("copilot").filePath).toBe(
        join(home, "custom-copilot", "mcp-config.json"),
      );
    } finally {
      if (previous === undefined) {
        delete process.env["COPILOT_HOME"];
      } else {
        process.env["COPILOT_HOME"] = previous;
      }
    }
  });

  it("copilot treats an empty COPILOT_HOME as unset", () => {
    const previous = process.env["COPILOT_HOME"];
    process.env["COPILOT_HOME"] = "";
    try {
      expect(getUserMcpTarget("copilot").filePath).toBe(
        join(home, ".copilot", "mcp-config.json"),
      );
    } finally {
      if (previous === undefined) {
        delete process.env["COPILOT_HOME"];
      } else {
        process.env["COPILOT_HOME"] = previous;
      }
    }
  });

  it("antigravity uses the shared global config directory", () => {
    expect(getUserMcpTarget("antigravity")).toEqual({
      filePath: join(home, ".gemini", "config", "mcp_config.json"),
      shared: true,
    });
  });

  it("augment uses the shared user settings file", () => {
    expect(getUserMcpTarget("augment")).toEqual({
      filePath: join(home, ".augment", "settings.json"),
      shared: true,
    });
  });

  it("throws for unknown agent", () => {
    expect(() => getUserMcpTarget("emacs")).toThrow("Unknown agent");
  });

  it.each([
    [undefined, join(home, ".pi", "agent")],
    ["", join(home, ".pi", "agent")],
    [join(home, "custom-pi"), join(home, "custom-pi")],
    ["~/custom-pi", join(home, "custom-pi")],
    ["~", home],
  ] as const)("resolves Pi's global directory override %s", (override, expected) => {
    vi.stubEnv("PI_CODING_AGENT_DIR", override);
    try {
      expect(getUserMcpTarget("pi")).toEqual({ filePath: join(expected, "mcp.json"), shared: true });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("skill discovery paths", () => {
  const home = homedir();

  // Agents that DON'T read .agents/skills/ natively need symlinks
  it("claude needs project and user symlinks", () => {
    const agent = getAgent("claude")!;
    expect(agent.skillsParentDir).toBe(".claude");
    expect(agent.userSkillsParentDirs).toEqual([join(home, ".claude")]);
  });

  it("cursor shares .claude skills symlink", () => {
    const agent = getAgent("cursor")!;
    expect(agent.skillsParentDir).toBe(".claude");
    expect(agent.userSkillsParentDirs).toEqual([join(home, ".claude")]);
  });

  it("antigravity reads project skills natively and needs a global symlink", () => {
    const agent = getAgent("antigravity")!;
    expect(agent.skillsParentDir).toBeUndefined();
    expect(agent.userSkillsParentDirs).toEqual([join(home, ".gemini", "config")]);
  });

  // Agents that DO read .agents/skills/ natively need no symlinks
  it("vscode reads .agents/skills/ natively", () => {
    const agent = getAgent("vscode")!;
    expect(agent.skillsParentDir).toBeUndefined();
    expect(agent.userSkillsParentDirs).toBeUndefined();
  });

  it("codex reads .agents/skills/ natively", () => {
    const agent = getAgent("codex")!;
    expect(agent.skillsParentDir).toBeUndefined();
    expect(agent.userSkillsParentDirs).toBeUndefined();
  });

  it("opencode reads .agents/skills/ natively", () => {
    const agent = getAgent("opencode")!;
    expect(agent.skillsParentDir).toBeUndefined();
    expect(agent.userSkillsParentDirs).toBeUndefined();
  });

  it("copilot reads project skills natively and projects global skills into its home", () => {
    const agent = getAgent("copilot")!;
    expect(agent.skillsParentDir).toBeUndefined();
    expect(agent.userSkillsParentDirs).toEqual([
      process.env["COPILOT_HOME"] || join(home, ".copilot"),
    ]);
  });
});

describe("subagent paths", () => {
  const home = homedir();

  it("claude supports project and user subagents", () => {
    const agent = getAgent("claude")!;
    expect(agent.subagents?.projectDir).toBe(".claude/agents");
    expect(agent.subagents?.userDir).toBe(join(home, ".claude", "agents"));
  });

  it("cursor supports project and user subagents", () => {
    const agent = getAgent("cursor")!;
    expect(agent.subagents?.projectDir).toBe(".cursor/agents");
    expect(agent.subagents?.userDir).toBe(join(home, ".cursor", "agents"));
  });

  it("codex supports project and user subagents", () => {
    const agent = getAgent("codex")!;
    expect(agent.subagents?.projectDir).toBe(".codex/agents");
    expect(agent.subagents?.userDir).toBe(join(home, ".codex", "agents"));
  });

  it("opencode supports project and user subagents", () => {
    const agent = getAgent("opencode")!;
    expect(agent.subagents?.projectDir).toBe(".opencode/agents");
    expect(agent.subagents?.userDir).toBe(join(home, ".config", "opencode", "agents"));
  });

  it("vscode does not support custom subagents", () => {
    expect(getAgent("vscode")!.subagents).toBeUndefined();
  });

  it("copilot does not support custom subagents", () => {
    expect(getAgent("copilot")!.subagents).toBeUndefined();
  });
});
