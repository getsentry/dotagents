export { loadConfig, ConfigError } from "./config/loader.js";
export { agentsConfigSchema, isWildcardDep } from "./config/schema.js";
export type {
  AgentsConfig,
  SkillDependency,
  WildcardSkillDependency,
  RegularSkillDependency,
  SkillSource,
  McpConfig,
  SubagentConfig,
  PluginConfig,
  TrustConfig,
} from "./config/schema.js";

export { resolveScope } from "./scope.js";
export type { Scope, ScopeRoot } from "./scope.js";

export { getAgent, allAgentIds } from "./targets/registry.js";
export { writeMcpConfigs, verifyMcpConfigs, projectMcpResolver } from "./targets/mcp-writer.js";
export type { McpTargetResolver } from "./targets/mcp-writer.js";
export { getUserMcpTarget, userMcpResolver } from "./targets/paths.js";
export type { AgentDefinition, McpDeclaration, McpConfigSpec } from "./targets/types.js";

export { writeAgentsGitignore, ensureRootGitignoreEntries } from "./gitignore/writer.js";

export { ensureSkillsSymlink, verifySymlinks } from "./symlinks/manager.js";

export { lockfileSchema } from "./lockfile/schema.js";
export type { Lockfile, LockedSkill, LockedSubagent, LockedPlugin } from "./lockfile/schema.js";
export { loadLockfile, LockfileError } from "./lockfile/loader.js";
export { writeLockfile } from "./lockfile/writer.js";

// ---------------------------------------------------------------------------
// Re-exports from @sentry/dotagents-lib.
// These are deprecated on the host's surface — import directly from the lib.
// ---------------------------------------------------------------------------

import {
  discoverSkill as libDiscoverSkill,
  discoverAllSkills as libDiscoverAllSkills,
  type DiscoveredSkill,
  type DiscoveryOpts,
} from "@sentry/dotagents-lib";
import { HOST_SCAN_DIRS } from "./cli/cache.js";

/**
 * @deprecated Import from `@sentry/dotagents-lib` instead.
 *
 * Wraps the lib's `discoverSkill` to preserve dotagents' historical scan
 * behavior (which included `.agents/skills/` and `.claude/skills/`). Lib
 * consumers calling the lib directly get the canonical `["skills"]`
 * default instead.
 */
export function discoverSkill(
  repoDir: string,
  skillName: string,
  opts?: DiscoveryOpts,
): Promise<DiscoveredSkill | null> {
  return libDiscoverSkill(repoDir, skillName, { scanDirs: opts?.scanDirs ?? HOST_SCAN_DIRS });
}

/**
 * @deprecated Import from `@sentry/dotagents-lib` instead.
 *
 * Wraps the lib's `discoverAllSkills` to preserve dotagents' historical scan
 * behavior. See {@link discoverSkill} above.
 */
export function discoverAllSkills(
  repoDir: string,
  opts?: DiscoveryOpts,
): Promise<DiscoveredSkill[]> {
  return libDiscoverAllSkills(repoDir, { scanDirs: opts?.scanDirs ?? HOST_SCAN_DIRS });
}

/** @deprecated Import from `@sentry/dotagents-lib` instead. */
export {
  validateTrustedSource,
  extractDomain,
  TrustError,
  exec,
  ExecError,
  copyDir,
  clone,
  fetchAndReset,
  fetchRef,
  headCommit,
  isGitRepo,
  GitError,
  ensureCached,
  resolveLocalSource,
  LocalSourceError,
  loadSkillMd,
  SkillLoadError,
  resolveSkill,
  parseSource,
  ResolveError,
} from "@sentry/dotagents-lib";

/** @deprecated Import from `@sentry/dotagents-lib` instead. */
export type {
  CacheResult,
  SkillMeta,
  DiscoveredSkill,
  ResolvedSkill,
  ResolvedGitSkill,
  ResolvedLocalSkill,
} from "@sentry/dotagents-lib";
