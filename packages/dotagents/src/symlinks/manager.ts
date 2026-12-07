import { existsSync, type Stats } from "node:fs";
import { symlink, readlink, unlink, mkdir, lstat, readdir, realpath, rename, rmdir } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { exec } from "@sentry/dotagents-lib";
import { hasErrorCode } from "../utils/type-guards.js";

export class SymlinkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SymlinkError";
  }
}

/**
 * Ensure <targetDir>/skills/ is a symlink pointing to <agentsDir>/skills/.
 * Creates the parent directory if it doesn't exist.
 */
export async function ensureSkillsSymlink(
  agentsDir: string,
  targetDir: string,
): Promise<{ created: boolean; migrated: string[] }> {
  const skillsSource = join(agentsDir, "skills");
  const skillsLink = join(targetDir, "skills");

  // Ensure parent directory exists
  await mkdir(targetDir, { recursive: true });

  const paths = await physicalSkillsPaths(agentsDir, targetDir);
  if (!paths) {
    return { created: false, migrated: [] };
  }
  // Relative link text is interpreted from the physical parent directory,
  // even when targetDir itself is a symlinked home alias.
  const relativeTarget = relative(dirname(paths.link), paths.source);

  // Check if skills path already exists
  let stat;
  try {
    stat = await lstat(skillsLink);
  } catch {
    // Doesn't exist, create symlink
    await symlink(relativeTarget, skillsLink);
    return { created: true, migrated: [] };
  }

  // Already a symlink - check if it points to the right place
  if (stat.isSymbolicLink()) {
    try {
      if (await realpath(skillsLink) === paths.source) {
        return { created: false, migrated: [] };
      }
    } catch {
      // Broken or recursive links are replaced below.
    }
    // Wrong target, replace
    await unlink(skillsLink);
    await symlink(relativeTarget, skillsLink);
    return { created: true, migrated: [] };
  }

  // Real directory - migrate contents then replace with symlink
  if (stat.isDirectory()) {
    const migrated = await migrateDirectory(skillsLink, skillsSource);
    await removeFromGitIndex(targetDir, "skills");
    // Fail safely if another process adds a native skill after migration.
    await rmdir(skillsLink);
    await symlink(relativeTarget, skillsLink);
    return { created: true, migrated };
  }

  throw new SymlinkError(
    `${skillsLink} exists but is not a directory or symlink`,
  );
}

/**
 * Physical paths of <agentsDir>/skills and <targetDir>/skills, or null when
 * they are the same directory. Throws when one is nested in the other.
 */
async function physicalSkillsPaths(
  agentsDir: string,
  targetDir: string,
): Promise<{ source: string; link: string } | null> {
  const skillsSource = join(agentsDir, "skills");
  const [physicalAgentsDir, physicalTargetDir] = await Promise.all([
    realpath(agentsDir),
    realpath(targetDir),
  ]);
  let source: string;
  try {
    source = await realpath(skillsSource);
  } catch (err) {
    if (!hasErrorCode(err, "ENOENT")) {throw err;}
    source = join(physicalAgentsDir, "skills");
  }
  const link = join(physicalTargetDir, "skills");

  // Homes may be aliases or nested inside one another. Detect that from the
  // physical parent directories without following an existing skills link.
  if (source === link) {
    return null;
  }
  if (isStrictDescendant(source, link) || isStrictDescendant(link, source)) {
    throw new SymlinkError(
      `Cannot link ${join(targetDir, "skills")} to ${skillsSource} because the paths overlap. Choose non-nested agent home directories.`,
    );
  }
  return { source, link };
}

/** Folders Claude Code keeps in ~/.claude/skills; other agents must not see them. */
const CLAUDE_OWNED = ["synced", ".trash", ".staging"];

/**
 * Keep <targetDir>/skills a real directory holding one relative link per
 * entry of <agentsDir>/skills. Replaces a directory link, moves Claude Code's
 * folders back out of the shared directory, and removes links whose skill is
 * gone. Returns the changes made (or, with dryRun, needed) and the paths left
 * alone because something else already uses the name.
 */
export async function ensureSkillLinks(
  agentsDir: string,
  targetDir: string,
  dryRun = false,
): Promise<{ changes: string[]; conflicts: string[] }> {
  const skillsSource = join(agentsDir, "skills");
  const skillsDir = join(targetDir, "skills");
  const changes: string[] = [];
  const conflicts: string[] = [];

  const stat = await lstatOrUndefined(skillsDir);
  if (stat && !stat.isSymbolicLink() && !stat.isDirectory()) {
    throw new SymlinkError(`${skillsDir} exists but is not a directory or symlink`);
  }
  if (!stat) {
    changes.push(`create ${skillsDir}`);
    if (dryRun) {return { changes, conflicts };}
  }
  if (!dryRun) {
    await mkdir(targetDir, { recursive: true });
    await mkdir(skillsSource, { recursive: true });
  }
  const paths = await physicalSkillsPaths(agentsDir, targetDir);
  if (!paths) {
    return { changes: [], conflicts };
  }
  if (stat?.isSymbolicLink()) {
    changes.push(`replace directory link ${skillsDir}`);
    if (dryRun) {return { changes, conflicts };}
    await unlink(skillsDir);
  }
  if (!stat?.isDirectory()) {
    await mkdir(skillsDir);
  }

  // Stale links go first so a broken link never blocks the skill of its name.
  const removed = new Set<string>();
  for (const name of await readdir(skillsDir)) {
    const link = join(skillsDir, name);
    if (!(await lstat(link)).isSymbolicLink()) {continue;}
    const target = resolve(paths.link, await readlink(link));
    if (!isStrictDescendant(target, paths.source) && !isStrictDescendant(target, skillsSource)) {continue;}
    if (await lstatOrUndefined(target)) {continue;}
    changes.push(`remove stale link ${link}`);
    removed.add(link);
    if (!dryRun) {await unlink(link);}
  }

  for (const name of await readdirOrEmpty(skillsSource)) {
    if (name.startsWith(".") || name === "synced") {continue;}
    const link = join(skillsDir, name);
    const target = join(paths.source, name);
    if (removed.has(link) || !await lstatOrUndefined(link)) {
      changes.push(`link ${link}`);
      if (!dryRun) {await symlink(relative(paths.link, target), link);}
      continue;
    }
    if (await realpathOrUndefined(link) !== await realpathOrUndefined(target)) {
      conflicts.push(link);
    }
  }

  // Last, so a failed move still leaves every skill linked. Runs every time,
  // so an interrupted migration heals on the next run.
  for (const name of CLAUDE_OWNED) {
    const from = join(skillsSource, name);
    const to = join(skillsDir, name);
    if (!await lstatOrUndefined(from) || await lstatOrUndefined(to)) {continue;}
    changes.push(`move ${from} to ${to}`);
    if (!dryRun) {await moveDir(from, to);}
  }

  return { changes, conflicts };
}

/**
 * Skill directories created directly in <targetDir>/skills that are not in
 * <agentsDir>/skills yet. Unless dryRun, moves them there.
 */
export async function shareSkillDirs(
  agentsDir: string,
  targetDir: string,
  dryRun = false,
): Promise<string[]> {
  const skillsDir = join(targetDir, "skills");
  if (!(await lstatOrUndefined(skillsDir))?.isDirectory()) {return [];}
  const shared = new Set(await readdirOrEmpty(join(agentsDir, "skills")));
  const names: string[] = [];
  for (const entry of await readdir(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "synced") {continue;}
    if (shared.has(entry.name) || !existsSync(join(skillsDir, entry.name, "SKILL.md"))) {continue;}
    names.push(entry.name);
    if (!dryRun) {await moveDir(join(skillsDir, entry.name), join(agentsDir, "skills", entry.name));}
  }
  return names;
}

async function moveDir(from: string, to: string): Promise<void> {
  try {
    await rename(from, to);
  } catch (err) {
    if (!hasErrorCode(err, "EXDEV")) {throw err;}
    throw new SymlinkError(
      `Cannot move ${from} to ${to} because they are on different filesystems. Move it by hand, then rerun.`,
    );
  }
}

async function lstatOrUndefined(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path);
  } catch (err) {
    if (!hasErrorCode(err, "ENOENT")) {throw err;}
    return undefined;
  }
}

async function realpathOrUndefined(path: string): Promise<string | undefined> {
  try {
    return await realpath(path);
  } catch {
    return undefined;
  }
}

async function readdirOrEmpty(path: string): Promise<string[]> {
  try {
    return await readdir(path);
  } catch (err) {
    if (!hasErrorCode(err, "ENOENT")) {throw err;}
    return [];
  }
}

function isStrictDescendant(path: string, parent: string): boolean {
  const pathFromParent = relative(parent, path);
  return pathFromParent !== ""
    && pathFromParent !== ".."
    && !pathFromParent.startsWith(`..${sep}`)
    && !isAbsolute(pathFromParent);
}

async function migrateDirectory(
  from: string,
  to: string,
): Promise<string[]> {
  await mkdir(to, { recursive: true });
  const entries = await readdir(from, { withFileTypes: true });
  const conflicts: string[] = [];

  for (const entry of entries) {
    try {
      await lstat(join(to, entry.name));
      conflicts.push(entry.name);
    } catch (err) {
      if (!hasErrorCode(err, "ENOENT")) {throw err;}
    }
  }
  if (conflicts.length > 0) {
    throw new SymlinkError(
      `Cannot migrate ${from} because these entries already exist in ${to}: ${conflicts.join(", ")}. Resolve the conflicts before retrying.`,
    );
  }

  const migrated: string[] = [];

  for (const entry of entries) {
    const srcPath = join(from, entry.name);
    const destPath = join(to, entry.name);
    await rename(srcPath, destPath);
    migrated.push(entry.name);
  }

  return migrated;
}

/**
 * Best-effort removal of tracked files from git's index.
 * Prevents "beyond a symbolic link" errors when a tracked directory
 * is replaced by a symlink.
 */
async function removeFromGitIndex(cwd: string, path: string): Promise<void> {
  try {
    await exec("git", ["rm", "-r", "--cached", "--ignore-unmatch", path], {
      cwd,
    });
  } catch {
    // Silently ignore: not a git repo, git not installed, etc.
  }
}

/**
 * Verify all configured symlinks are correct.
 * Returns a list of issues found.
 */
export async function verifySymlinks(
  agentsDir: string,
  targets: string[],
): Promise<{ target: string; issue: string }[]> {
  const issues: { target: string; issue: string }[] = [];
  const skillsSource = join(agentsDir, "skills");
  let physicalSkillsSource: string;
  try {
    physicalSkillsSource = await realpath(skillsSource);
  } catch {
    return targets.map((target) => ({
      target,
      issue: `${skillsSource} does not resolve`,
    }));
  }

  for (const target of targets) {
    const skillsLink = join(target, "skills");

    try {
      const stat = await lstat(skillsLink);
      if (!stat.isSymbolicLink()) {
        issues.push({ target, issue: `${skillsLink} is not a symlink` });
        continue;
      }
      const currentTarget = await readlink(skillsLink);
      let resolvedTarget: string;
      try {
        resolvedTarget = await realpath(skillsLink);
      } catch {
        issues.push({
          target,
          issue: `${skillsLink} points to ${currentTarget}, which does not resolve`,
        });
        continue;
      }
      if (resolvedTarget !== physicalSkillsSource) {
        issues.push({
          target,
          issue: `${skillsLink} resolves to ${resolvedTarget}, expected ${physicalSkillsSource}`,
        });
      }
    } catch {
      issues.push({ target, issue: `${skillsLink} does not exist` });
    }
  }

  return issues;
}
