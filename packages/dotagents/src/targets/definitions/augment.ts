import type { AgentDefinition } from "../types.js";
import { envRecord, httpServer, serializeClaudeHooks } from "./helpers.js";

const augment: AgentDefinition = {
  id: "augment",
  displayName: "Augment",
  configDir: ".augment",
  // reads .agents/skills/ natively at both project and user scope
  skillsParentDir: undefined,
  userSkillsParentDirs: undefined,
  // A fresh global setup should not create ~/.augment/settings.json for people who do not use Augment.
  optIn: true,
  mcp: {
    filePath: ".augment/settings.json",
    rootKey: "mcpServers",
    format: "json",
    shared: true,
  },
  serializeServer(s) {
    if (s.url) {return httpServer(s, "http");}
    const env = envRecord(s.env, (k) => `\${${k}}`, s.envValues);
    return [s.name, {
      type: "stdio",
      command: s.command,
      args: s.args ?? [],
      ...(s.cwd && { cwd: s.cwd }),
      ...(env && { env }),
    }];
  },
  hooks: {
    filePath: ".augment/settings.json",
    rootKey: "hooks",
    format: "json",
    shared: true,
  },
  serializeHooks(hooks) {
    // Augment uses Claude's hook schema but names the prompt event PromptSubmit.
    const { UserPromptSubmit, ...rest } = serializeClaudeHooks(hooks);
    return { ...rest, ...(UserPromptSubmit && { PromptSubmit: UserPromptSubmit }) };
  },
};

export default augment;
