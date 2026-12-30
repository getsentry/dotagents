import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";

const SKILL_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

/** Whether a skill source points to its own install location (adopted orphan). */
export function isInPlaceSkill(source: string): boolean {
  return source.startsWith("path:.agents/skills/") || source.startsWith("path:skills/");
}

/** Resolve a managed skill directory, rejecting paths outside the skills root. */
export function managedSkillPath(skillsDir: string, name: string): string | null {
  if (!SKILL_NAME_RE.test(name)) {return null;}
  const root = resolve(skillsDir);
  const target = resolve(root, name);
  const rel = relative(root, target);
  if (rel.length === 0 || rel.startsWith("..") || isAbsolute(rel)) {
    return null;
  }
  return target;
}

/** Whether `path` holds something else than a copy of the directory `source`. */
export async function differsFromSource(path: string, source: string): Promise<boolean> {
  const [found, wanted] = await Promise.all([
    lstat(path).catch(() => null),
    lstat(source),
  ]);
  if (!found) {return true;}
  if (wanted.isSymbolicLink()) {
    // The copy of a relative link is absolute, so compare where both lead.
    return !found.isSymbolicLink() || (await realpath(path)) !== (await realpath(source));
  }
  if (!wanted.isDirectory()) {
    return !found.isFile() || !(await readFile(path)).equals(await readFile(source));
  }
  if (!found.isDirectory()) {return true;}
  const names = (await readdir(source)).filter((name) => name !== ".git").toSorted();
  const foundNames = (await readdir(path)).toSorted();
  if (names.join("\0") !== foundNames.join("\0")) {return true;}
  for (const name of names) {
    if (await differsFromSource(join(path, name), join(source, name))) {return true;}
  }
  return false;
}
