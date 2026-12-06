import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { resolveProjectPath, type ScopeRoot } from "../scope.js";
import { getAgent } from "./registry.js";

/** Owns the shared projection of configured agents and legacy entries to absolute symlink targets. */
export function skillSymlinkTargets(
  scope: ScopeRoot,
  agentIds: readonly string[],
  legacyTargets: readonly string[] = [],
): string[] {
  const seen = new Set<string>();
  const targets: string[] = [];

  if (scope.scope === "project") {
    for (const target of legacyTargets) {
      if (seen.has(target)) {continue;}
      seen.add(target);
      targets.push(target);
    }
    for (const agentId of agentIds) {
      const target = getAgent(agentId)?.skillsParentDir;
      if (!target || seen.has(target)) {continue;}
      seen.add(target);
      targets.push(target);
    }
    return targets.map((target) => resolve(resolveProjectPath(scope.root, target)));
  }

  for (const agentId of agentIds) {
    for (const target of getAgent(agentId)?.userSkillsParentDirs ?? []) {
      if (pathsReferToSameEntry(target, scope.agentsDir)) {continue;}
      if (seen.has(target)) {continue;}
      seen.add(target);
      targets.push(target);
    }
  }
  return targets;
}

/**
 * Claude Code keeps its own folders in ~/.claude/skills (claude.ai skills in
 * synced/), so at user scope that target gets one link per skill instead of a
 * directory link. Cursor reads the same directory.
 */
export function linksSkillsIndividually(scope: ScopeRoot, target: string): boolean {
  return scope.scope === "user" && !!getAgent("claude")?.userSkillsParentDirs?.includes(target);
}

function pathsReferToSameEntry(left: string, right: string): boolean {
  if (resolve(left) === resolve(right)) {return true;}
  try {
    return realpathSync(left) === realpathSync(right);
  } catch {
    return false;
  }
}
