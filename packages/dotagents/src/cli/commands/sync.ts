import { join } from "node:path";
import { existsSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import chalk from "chalk";
import { loadConfig } from "../../config/loader.js";
import { isWildcardDep } from "../../config/schema.js";
import { loadLockfile } from "../../lockfile/loader.js";
import { writeLockfile } from "../../lockfile/writer.js";
import { wildcardContainsLockedSkill } from "../../lockfile/wildcard.js";
import { addSkillToConfig } from "../../config/writer.js";
import { filterManagedPluginSkillNames } from "../../gitignore/skills.js";
import { writeAgentsGitignore, checkRootGitignoreEntries } from "../../gitignore/writer.js";
import { ensureSkillLinks, ensureSkillsSymlink, shareSkillDirs, verifySymlinks } from "../../symlinks/manager.js";
import { linksSkillsIndividually, skillSymlinkTargets } from "../../targets/skill-symlinks.js";
import { skillLinkConflict } from "./install/agent-runtime.js";
import { reconcileMcpConfigs, toMcpDeclarations, projectMcpResolver } from "../../targets/mcp-writer.js";
import { reconcileHookConfigs, toHookDeclarations, projectHookResolver } from "../../targets/hook-writer.js";
import { projectSubagentResolver, reconcileSubagentConfigs, userSubagentResolver } from "../../subagents/writer.js";
import { loadInstalledSubagents, pruneInstalledSubagents } from "../../subagents/store.js";
import { isInPlacePluginSource, isSameProjectPluginConfig, loadInstalledPlugins, pruneInstalledPlugins } from "../../plugins/store.js";
import { projectedPiSkillNames, reconcilePluginOutputs, verifyPluginOutputs } from "../../plugins/runtime/writer.js";
import { pluginRuntimeLayout } from "../../plugins/runtime/layout.js";
import { userMcpResolver } from "../../targets/paths.js";
import type { ScopeRoot } from "../../scope.js";
import { ensureUserScopeBootstrapped } from "../ensure-user-scope.js";
import { commandPrefix, type CommandContext } from "../context.js";
import { isInPlaceSkill, managedSkillPath } from "../../utils/fs.js";

export interface SyncIssue {
  type: "symlink" | "missing" | "mcp" | "hooks" | "subagents" | "plugins";
  name: string;
  message: string;
}

export interface SyncOptions {
  scope: ScopeRoot;
}

export interface SyncResult {
  issues: SyncIssue[];
  adopted: string[];
  pruned: string[];
  gitignoreUpdated: boolean;
  symlinksRepaired: number;
  mcpRepaired: number;
  hooksRepaired: number;
  subagentsRepaired: number;
  pluginsRepaired: number;
}

export async function runSync(opts: SyncOptions): Promise<SyncResult> {
  const { scope } = opts;
  const cmd = commandPrefix(scope);
  const { configPath, lockPath, agentsDir, skillsDir, pluginsDir } = scope;
  const subagentsDir = join(agentsDir, "agents");

  let config = await loadConfig(configPath);
  let lockfile = await loadLockfile(lockPath);
  // Build declared names from explicit entries + wildcard-expanded lockfile entries
  const declaredNames = new Set(
    config.skills.filter((s) => !isWildcardDep(s)).map((s) => s.name),
  );
  if (lockfile) {
    for (const [name, locked] of Object.entries(lockfile.skills)) {
      const wildcardDep = config.skills.some(
        (s) =>
          isWildcardDep(s) &&
          wildcardContainsLockedSkill(s, name, locked),
      );
      if (wildcardDep) {
        declaredNames.add(name);
      }
    }
  }
  const issues: SyncIssue[] = [];
  const adopted: string[] = [];
  const pruned: string[] = [];
  const selfInstalledPluginNames = new Set(
    scope.scope === "project"
      ? config.plugins
        .filter((plugin) => isSameProjectPluginConfig(plugin, scope.pluginsDir, scope.root))
        .map((plugin) => plugin.name)
      : [],
  );
  const runtimePluginConfigs = config.plugins.filter(
    (plugin) => !selfInstalledPluginNames.has(plugin.name),
  );

  for (const name of selfInstalledPluginNames) {
    issues.push({
      type: "plugins",
      name,
      message: `Plugin "${name}" resolves to .agents/plugins/${name}. Same-project plugins cannot be installed into the same project; use an external source path or a separate repo.`,
    });
  }
  const symlinkTargets = skillSymlinkTargets(
    scope,
    config.agents,
    config.symlinks?.targets,
  );
  const linkedTargets = symlinkTargets.filter((target) => linksSkillsIndividually(scope, target));
  let symlinksRepaired = 0;
  // Share skills created directly in ~/.claude/skills; step 1 then adopts them.
  for (const target of linkedTargets) {
    const { changes } = await ensureSkillLinks(agentsDir, target);
    symlinksRepaired += changes.length;
    await shareSkillDirs(agentsDir, target);
  }

  // 1. Adopt orphaned skills (installed but not in agents.toml)
  if (existsSync(skillsDir)) {
    const adoptedLockEntries: Record<string, { source: string }> = {};
    let forgotten = false;
    const entries = await readdir(skillsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) {continue;}
      if (declaredNames.has(entry.name)) {continue;}

      const locked = lockfile?.skills[entry.name];
      if (locked && !isInPlaceSkill(locked.source)) {
        const removed = await removeStaleManagedSkill(skillsDir, entry.name);
        if (removed) {
          delete lockfile!.skills[entry.name];
          pruned.push(entry.name);
        }
        continue;
      }

      // Only adopt skill directories. Ownership markers, hidden directories, and
      // folders without a SKILL.md (e.g. Claude Code's synced/ and .trash/ after
      // .claude/skills/ is migrated) are not skills.
      const skillPath = managedSkillPath(skillsDir, entry.name);
      if (!skillPath || !existsSync(join(skillPath, "SKILL.md"))) {
        // Drop a leftover in-place lock entry so .agents/.gitignore does not hide the folder.
        if (locked) {
          delete lockfile!.skills[entry.name];
          forgotten = true;
        }
        continue;
      }

      const sourcePrefix = scope.scope === "user" ? "path:skills/" : "path:.agents/skills/";
      const source = `${sourcePrefix}${entry.name}`;
      await addSkillToConfig(configPath, entry.name, { source });
      declaredNames.add(entry.name);

      adoptedLockEntries[entry.name] = { source };
      adopted.push(entry.name);
    }

    if (adopted.length > 0 || pruned.length > 0 || forgotten) {
      lockfile = {
        version: 1,
        skills: { ...lockfile?.skills, ...adoptedLockEntries },
        subagents: lockfile?.subagents ?? {},
        plugins: lockfile?.plugins ?? {},
      };
      await writeLockfile(lockPath, lockfile);
    }
    if (adopted.length > 0) {
      config = await loadConfig(configPath);
    }
  }

  const declaredSubagentNames = new Set(config.subagents.map((subagent) => subagent.name));
  if (lockfile && Object.keys(lockfile.subagents).some((name) => !declaredSubagentNames.has(name))) {
    const subagents = Object.fromEntries(
      Object.entries(lockfile.subagents).filter(([name]) => declaredSubagentNames.has(name)),
    );
    lockfile = { ...lockfile, subagents };
    await writeLockfile(lockPath, lockfile);
  }
  const declaredPluginNames = new Set(config.plugins.map((plugin) => plugin.name));
  const staleManagedPluginNames: string[] = [];
  if (lockfile && Object.keys(lockfile.plugins).some((name) => !declaredPluginNames.has(name))) {
    for (const [name, locked] of Object.entries(lockfile.plugins)) {
      if (declaredPluginNames.has(name)) {continue;}
      if (isInPlacePluginSource(locked.source)) {continue;}
      staleManagedPluginNames.push(name);
    }
    const plugins = Object.fromEntries(
      Object.entries(lockfile.plugins).filter(([name]) => declaredPluginNames.has(name)),
    );
    lockfile = { ...lockfile, plugins };
    await writeLockfile(lockPath, lockfile);
  }

  // 2. Regenerate .agents/.gitignore (skip for user scope)
  let gitignoreUpdated = false;
  if (scope.scope === "project") {
    // Use lockfile for concrete names when available (wildcard entries expand there),
    // fall back to explicit config entries when no lockfile exists
    const lockNow = await loadLockfile(lockPath);
    const allNames = lockNow
      ? Object.keys(lockNow.skills)
      : config.skills.filter((s) => !isWildcardDep(s)).map((s) => s.name);
    const managedNames = allNames.filter((name) => {
      const dep = config.skills.find((s) => s.name === name);
      if (!dep || isWildcardDep(dep)) {return true;} // wildcard-sourced skills are always managed
      return !isInPlaceSkill(dep.source);
    });
    const managedSubagentNames = new Set(config.subagents.map((subagent) => subagent.name));
    if (lockNow) {
      for (const name of Object.keys(lockNow.subagents)) {
        managedSubagentNames.add(name);
      }
    }
    const managedPluginNames = new Set(config.plugins
      .filter((plugin) => !selfInstalledPluginNames.has(plugin.name) && !isInPlacePluginSource(plugin.source))
      .map((plugin) => plugin.name));
    if (lockNow) {
      for (const [name, locked] of Object.entries(lockNow.plugins)) {
        if (selfInstalledPluginNames.has(name)) {continue;}
        if (!isInPlacePluginSource(locked.source)) {
          managedPluginNames.add(name);
        }
      }
    }
    const installedPluginsForGitignore = await loadInstalledPlugins(
      pluginsDir,
      runtimePluginConfigs.filter((plugin) => existsSync(join(pluginsDir, plugin.name))),
      `${cmd} install`,
      config.agents,
    );
    await writeAgentsGitignore(
      agentsDir,
      [
        ...managedNames,
        ...await filterManagedPluginSkillNames(
          await projectedPiSkillNames(config.agents, installedPluginsForGitignore.plugins),
          config,
          skillsDir,
          pluginsDir,
        ),
      ],
      [...managedSubagentNames],
      [...managedPluginNames],
    );
    gitignoreUpdated = true;

    // Health check: warn if agents.lock and .agents/.gitignore are not in root .gitignore
    const missing = await checkRootGitignoreEntries(scope.root);
    if (missing.length > 0) {
      console.log(chalk.yellow(`Warning: ${missing.join(", ")} should be in .gitignore. Run '${cmd} doctor --fix' to fix.`));
    }
  }

  // 3. Check for missing skills (in agents.toml but not installed)
  for (const name of declaredNames) {
    if (!existsSync(join(skillsDir, name))) {
      issues.push({
        type: "missing",
        name,
        message: `"${name}" is in agents.toml but not installed. Run '${cmd} install'.`,
      });
    }
  }
  for (const plugin of runtimePluginConfigs) {
    if (!existsSync(join(pluginsDir, plugin.name))) {
      issues.push({
        type: "missing",
        name: plugin.name,
        message: `Plugin "${plugin.name}" is in agents.toml but not installed. Run '${cmd} install'.`,
      });
    }
  }

  // 4. Verify and repair symlinks
  const symlinkIssues = await verifySymlinks(
    agentsDir,
    symlinkTargets.filter((target) => !linkedTargets.includes(target)),
  );
  for (const issue of symlinkIssues) {
    await ensureSkillsSymlink(agentsDir, issue.target);
    symlinksRepaired++;
  }

  // 5. Verify and repair MCP configs
  let mcpRepaired = 0;
  const mcpServers = toMcpDeclarations(config.mcp);
  const mcpResolver = scope.scope === "user" ? userMcpResolver() : projectMcpResolver(scope.root);

  const mcpResult = await reconcileMcpConfigs(config.agents, mcpServers, mcpResolver, "apply");
  mcpRepaired = mcpResult.written.length;
  if (mcpResult.unresolved.length > 0) {
    for (const issue of mcpResult.unresolved) {
      issues.push({
        type: "mcp",
        name: issue.agent,
        message: issue.issue,
      });
    }
  }

  // 6. Verify and repair hook configs (skip for user scope)
  let hooksRepaired = 0;
  if (scope.scope === "project") {
    const hookDecls = toHookDeclarations(config.hooks);
    const hookResolver = projectHookResolver(scope.root);

    const hookResult = await reconcileHookConfigs(
      config.agents,
      hookDecls,
      hookResolver,
      "apply",
    );
    hooksRepaired = hookResult.written.length + hookResult.removed.length;
  }

  // 7. Verify and repair custom subagent files
  let subagentsRepaired = 0;
  const installedSubagentResult = await loadInstalledSubagents(
    subagentsDir,
    config.subagents,
    `${cmd} install`,
  );
  const prunedInstalledSubagents = await pruneInstalledSubagents(subagentsDir, config.subagents);
  const subagentDecls = installedSubagentResult.subagents;
  const subagentResolver = scope.scope === "user"
    ? userSubagentResolver()
    : projectSubagentResolver(scope.root);
  const subagentResult = await reconcileSubagentConfigs(
    config.agents,
    subagentDecls,
    subagentResolver,
    {
      mode: "apply",
      retainedSubagents: config.subagents,
    },
  );
  subagentsRepaired = subagentResult.written + subagentResult.pruned.length + prunedInstalledSubagents.length;

  for (const issue of installedSubagentResult.issues) {
    issues.push({
      type: "subagents",
      name: issue.name,
      message: issue.issue,
    });
  }
  for (const issue of subagentResult.issues) {
    issues.push({
      type: "subagents",
      name: issue.name,
      message: issue.issue,
    });
  }
  for (const warning of subagentResult.warnings) {
    const alreadyReported = issues.some(
      (issue) => issue.type === "subagents" && issue.message === warning.message,
    );
    if (!alreadyReported) {
      issues.push({
        type: "subagents",
        name: warning.name,
        message: warning.message,
      });
    }
  }

  // 8. Verify and repair plugin runtime projections
  let pluginsRepaired = 0;
  const installedPluginConfigs = runtimePluginConfigs.filter((plugin) => existsSync(join(pluginsDir, plugin.name)));
  const installedPluginResult = await loadInstalledPlugins(
    pluginsDir,
    installedPluginConfigs,
    `${cmd} install`,
    config.agents,
  );
  const pluginDecls = installedPluginResult.plugins;
  const prunedInstalledPlugins = await pruneInstalledPlugins(pluginsDir, staleManagedPluginNames);
  let pluginIssues: Awaited<ReturnType<typeof verifyPluginOutputs>> = [];

  const runtimeLayout = pluginRuntimeLayout(scope);
  if (installedPluginResult.issues.length === 0) {
    const { result: pluginResult, pruned: prunedPluginOutputs } = await reconcilePluginOutputs(
      config.agents,
      pluginDecls,
      runtimeLayout,
      { reservedMcpNames: config.mcp.map((server) => server.name) },
    );
    pluginsRepaired = pluginResult.written + prunedPluginOutputs.length + prunedInstalledPlugins.length;
    pluginIssues = await verifyPluginOutputs(config.agents, pluginDecls, runtimeLayout, {
      reservedMcpNames: config.mcp.map((server) => server.name),
    });

    for (const warning of pluginResult.warnings) {
      issues.push({
        type: "plugins",
        name: warning.name,
        message: warning.message,
      });
    }
  } else {
    pluginsRepaired = prunedInstalledPlugins.length;
  }

  for (const issue of installedPluginResult.issues) {
    issues.push({
      type: "plugins",
      name: issue.name,
      message: issue.issue,
    });
  }
  for (const issue of pluginIssues) {
    const alreadyReported = issues.some(
      (candidate) => candidate.type === "plugins"
        && candidate.name === issue.name
        && candidate.message === issue.issue,
    );
    if (alreadyReported) {continue;}
    issues.push({
      type: "plugins",
      name: issue.name,
      message: issue.issue,
    });
  }

  // 9. Per-skill links last, so they include adopted and projected plugin skills
  for (const target of linkedTargets) {
    const { changes, conflicts } = await ensureSkillLinks(agentsDir, target);
    symlinksRepaired += changes.length;
    for (const path of conflicts) {
      issues.push({ type: "symlink", name: path, message: skillLinkConflict(path) });
    }
  }
  return {
    issues,
    adopted,
    pruned,
    gitignoreUpdated,
    symlinksRepaired,
    mcpRepaired,
    hooksRepaired,
    subagentsRepaired,
    pluginsRepaired,
  };
}

async function removeStaleManagedSkill(skillsDir: string, name: string): Promise<boolean> {
  const skillPath = managedSkillPath(skillsDir, name);
  if (!skillPath) {return false;}
  await rm(skillPath, { recursive: true, force: true });
  return true;
}

export default async function sync(_args: string[], context: CommandContext): Promise<void> {
  const { scope } = context;
  await ensureUserScopeBootstrapped(scope);
  const result = await runSync({ scope });

  if (result.adopted.length > 0) {
    console.log(chalk.green(`Adopted ${result.adopted.length} orphan(s): ${result.adopted.join(", ")}`));
  }

  if (result.pruned.length > 0) {
    console.log(chalk.green(`Pruned ${result.pruned.length} stale managed skill(s): ${result.pruned.join(", ")}`));
  }

  if (scope.scope === "project" && result.gitignoreUpdated) {
    console.log(chalk.green("Regenerated .agents/.gitignore"));
  }

  if (result.symlinksRepaired > 0) {
    console.log(chalk.green(`Repaired ${result.symlinksRepaired} symlink(s)`));
  }

  if (result.mcpRepaired > 0) {
    console.log(chalk.green(`Repaired ${result.mcpRepaired} MCP config(s)`));
  }

  if (result.hooksRepaired > 0) {
    console.log(chalk.green(`Repaired ${result.hooksRepaired} hook config(s)`));
  }

  if (result.subagentsRepaired > 0) {
    console.log(chalk.green(`Repaired ${result.subagentsRepaired} subagent config(s)`));
  }

  if (result.pluginsRepaired > 0) {
    console.log(chalk.green(`Repaired ${result.pluginsRepaired} plugin artifact(s)`));
  }

  if (result.issues.length === 0) {
    console.log(chalk.green("Everything in sync."));
    return;
  }

  for (const issue of result.issues) {
    switch (issue.type) {
      case "symlink":
      case "mcp":
      case "hooks":
      case "subagents":
      case "plugins":
        console.log(chalk.yellow(`  warn: ${issue.message}`));
        break;
      case "missing":
        console.log(chalk.red(`  error: ${issue.message}`));
        break;
    }
  }
}
