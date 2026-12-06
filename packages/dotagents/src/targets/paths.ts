import { join } from "node:path";
import { homedir } from "node:os";
import type { McpTargetResolver } from "./mcp-writer.js";

export interface UserMcpTarget {
  filePath: string;
  shared: boolean;
  mode?: number;
}

/**
 * Returns the absolute path to the user-scope MCP config file for an agent,
 * plus whether that file is shared with other content.
 */
export function getUserMcpTarget(agentId: string): UserMcpTarget {
  const home = homedir();

  switch (agentId) {
    case "claude":
      return { filePath: join(home, ".claude.json"), shared: true };
    case "cursor":
      return { filePath: join(home, ".cursor", "mcp.json"), shared: false };
    case "codex":
      return { filePath: join(home, ".codex", "config.toml"), shared: true };
    case "vscode":
      return { filePath: vscodeMcpPath(), shared: false };
    case "opencode":
      return { filePath: join(home, ".config", "opencode", "opencode.json"), shared: true };
    case "copilot": {
      const target: UserMcpTarget = {
        filePath: join(process.env["COPILOT_HOME"] || join(home, ".copilot"), "mcp-config.json"),
        shared: false,
      };
      if (process.platform !== "win32") {target.mode = 0o600;}
      return target;
    }
    case "pi": {
      const configuredDir = process.env["PI_CODING_AGENT_DIR"] || join(home, ".pi", "agent");
      const agentDir = configuredDir === "~" ? home
        : configuredDir.startsWith("~/") || configuredDir.startsWith("~\\")
          ? join(home, configuredDir.slice(2))
          : configuredDir;
      return { filePath: join(agentDir, "mcp.json"), shared: true };
    }
    case "antigravity":
      return { filePath: join(home, ".gemini", "config", "mcp_config.json"), shared: true };
    case "augment":
      return { filePath: join(home, ".augment", "settings.json"), shared: true };
    default:
      throw new Error(`Unknown agent for user-scope MCP: ${agentId}`);
  }
}

/**
 * MCP target resolver for user scope.
 * Ignores the agent definition's spec and uses user-scope absolute paths.
 */
export function userMcpResolver(): McpTargetResolver {
  return (agentId: string) => getUserMcpTarget(agentId);
}

function vscodeMcpPath(): string {
  const home = homedir();
  switch (process.platform) {
    case "darwin":
      return join(home, "Library", "Application Support", "Code", "User", "mcp.json");
    case "win32":
      return join(process.env["APPDATA"] ?? join(home, "AppData", "Roaming"), "Code", "User", "mcp.json");
    default:
      return join(home, ".config", "Code", "User", "mcp.json");
  }
}
