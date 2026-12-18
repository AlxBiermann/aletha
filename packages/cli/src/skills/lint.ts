import { spawnSync } from "node:child_process";
import {
  lstatSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  statSync,
} from "node:fs";
import type { Dirent, Stats } from "node:fs";
import { isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { MISSING_SKILL_FILE, SKILL_FILE, formatSkillFinding, lintSkill } from "@aletha/core";
import { localSkillsRoot } from "./state-root.ts";

/** Where a repository keeps its skills (Agent Skills); `.claude/skills` links here in this repo. */
export const SKILLS_DIR = ".agents/skills";

/** What `aletha skills lint` prints and its exit code; it writes nothing else. */
export interface SkillsLintResult {
  code: number;
  /** The last line: `skills ok: …`, the count of findings, or why the directory is not read. */
  summary: string;
  /** One line per finding: skill folders by name, each folder's findings in rule order. */
  findings: string[];
}

/** The skills directory being linted: its real path, the repository's, and the shown prefix. */
interface Walk {
  root: string;
  dir: string;
  /** The directory relative to the repository with a trailing `/`, or empty for the root. */
  shown: string;
  /** Real paths of the folders linted or about to be: a link to one of them is not linted again. */
  linted: Set<string>;
  /** Skill folders linted so far. */
  skills: number;
}

/**
 * The repository around `cwd`: the git work tree, else `cwd` itself. Inherited `GIT_*` variables
 * are dropped, so a hook's `GIT_DIR` does not pick another repository.
 */
export function repositoryRoot(cwd: string): string {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
  const result = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd, env, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : cwd;
}

/** True when the real path `path` is `root` or lies below it. */
function isInside(root: string, path: string): boolean {
  const fromRoot = relative(root, path);
  return fromRoot !== ".." && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot);
}

/** An unresolvable path (including a link loop) is a refusal, never a path to lint. */
function realOrNull(path: string): string | null {
  try {
    return realpathSync(path);
  } catch (error) {
    if (!(error instanceof Error && "code" in error)) throw error;
    if ("path" in error || error.code === "ERR_ACCESS_DENIED") return null;
    if (error.code === "ERR_INVALID_ARG_VALUE" && path.includes("\0")) return null;
    throw error;
  }
}

/** The `lstat` of `path`, or null when nothing is there (a missing entry, or a file as parent). */
function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : null;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

/** The first link on the absolute `path`, from the top down, that does not resolve; or null. */
function danglingLink(path: string): string | null {
  let current = parse(path).root;
  for (const part of path.slice(current.length).split(sep)) {
    current = join(current, part);
    const stat = lstatOrNull(current);
    if (stat === null) return null;
    if (stat.isSymbolicLink() && realOrNull(current) === null) return current;
  }
  return null;
}

/** The findings of the skill folder `name` at the real path `real`, each line naming its file. */
function folderFindings(walk: Walk, name: string, real: string): string[] {
  walk.skills++;
  const file = join(real, SKILL_FILE);
  if (lstatOrNull(file) === null) {
    return [`${walk.shown}${name}: ${MISSING_SKILL_FILE}`];
  }
  const shownFile = `${walk.shown}${name}/${SKILL_FILE}`;
  const realFile = realOrNull(file);
  if (realFile === null) {
    return [
      `${shownFile}: symlink to ${readlinkSync(file)} does not resolve; fix or remove the link`,
    ];
  }
  if (!isInside(walk.root, realFile)) {
    return [
      `${shownFile}: symlink to ${readlinkSync(file)} points out of the repository; put the file itself here`,
    ];
  }
  if (!statSync(realFile).isFile()) return [`${shownFile}: not a file; put the skill's text in it`];
  return lintSkill({ folder: name, text: readFileSync(realFile, "utf8") }).map((finding) =>
    formatSkillFinding(shownFile, finding),
  );
}

/**
 * A symlink in the skills directory: refused when it does not resolve or leads out of the
 * repository; linted under its own name when it leads to a folder not linted yet; else skipped
 * (a link to a file, as Stage 0 skips files, or to a folder linted already).
 */
function linkFindings(walk: Walk, name: string): string[] {
  const path = join(walk.dir, name);
  const link = `${walk.shown}${name}: symlink to ${readlinkSync(path)}`;
  const real = realOrNull(path);
  if (real === null) return [`${link} does not resolve; fix or remove the link`];
  if (!isInside(walk.root, real)) {
    return [`${link} points out of the repository; put the skill itself here`];
  }
  if (walk.linted.has(real) || !lstatSync(real).isDirectory()) return [];
  walk.linted.add(real);
  return folderFindings(walk, name, real);
}

/** The findings of one entry of the skills directory; none for a file, which is no skill. */
function entryFindings(walk: Walk, entry: Dirent): string[] {
  if (entry.isDirectory()) return folderFindings(walk, entry.name, join(walk.dir, entry.name));
  return entry.isSymbolicLink() ? linkFindings(walk, entry.name) : [];
}

function refuse(summary: string): SkillsLintResult {
  return { code: 1, summary: `skills lint: ${summary}`, findings: [] };
}

/**
 * Lints the skill folders of the real directory `dir` inside the real repository `root`, showing
 * paths relative to `root`, or absolute when `absolute` is set.
 */
function lintDir(root: string, dir: string, absolute: boolean): SkillsLintResult {
  const fromRoot = absolute ? dir : relative(root, dir).split(sep).join("/");
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : Number(a.name > b.name),
  );
  const walk: Walk = {
    root,
    dir,
    shown: fromRoot === "" ? "" : `${fromRoot}/`,
    linted: new Set(entries.filter((e) => e.isDirectory()).map((e) => join(dir, e.name))),
    skills: 0,
  };
  const findings = entries.flatMap((entry) => entryFindings(walk, entry));
  const skills = String(walk.skills);
  if (findings.length === 0) return { code: 0, summary: `skills ok: ${skills} skill(s)`, findings };
  const summary = `skills lint: ${String(findings.length)} finding(s) in ${skills} skill(s)`;
  return { code: 1, summary, findings };
}

/** The refusal of `typed` for the link `dangling` on its path, shown as `lintSkills` shows paths. */
function danglingRefusal(
  root: string,
  typed: string,
  dangling: string,
  absolute: boolean,
): SkillsLintResult {
  const link =
    !absolute && isInside(root, dangling)
      ? relative(root, dangling).split(sep).join("/")
      : dangling;
  return refuse(
    `cannot read ${typed}: symlink ${link} to ${readlinkSync(dangling)} does not resolve`,
  );
}

/**
 * Lints every skill folder of `dir` (resolved against `cwd`; default: `root`'s `.agents/skills`).
 * Paths are shown relative to `root` after resolving symlinks, so a linked skills directory
 * reports its folders where they live; `absolute` shows them as absolute paths instead (the local
 * folder, which is no folder the user works in). A directory out of `root`, or a link that does
 * not resolve, is refused, never read; only a missing default directory passes, as in Stage 0.
 */
export function lintSkills(
  root: string,
  dir: string | undefined,
  cwd: string,
  absolute = false,
): SkillsLintResult {
  const target = dir === undefined ? join(root, SKILLS_DIR) : resolve(cwd, dir);
  const typed = dir ?? (absolute ? target : SKILLS_DIR);
  const dangling = danglingLink(target);
  if (dangling !== null) return danglingRefusal(root, typed, dangling, absolute);
  if (lstatOrNull(target) === null) {
    if (dir !== undefined) return refuse(`cannot read ${typed}: no such folder`);
    return { code: 0, summary: `skills ok: no ${typed} directory`, findings: [] };
  }
  const real = realpathSync(target);
  const realRoot = realpathSync(root);
  if (!isInside(realRoot, real)) {
    return refuse(`${typed} leads out of the repository; lint the skills where they live`);
  }
  if (!lstatSync(real).isDirectory()) return refuse(`cannot read ${typed}: not a folder`);
  return lintDir(realRoot, real, absolute);
}

/**
 * `aletha skills lint [dir] [--root <root>]` run in `cwd`: lints with `root` (resolved against
 * `cwd`) as the repository, which a gate's built-in names as the judged tree (#559); without it,
 * the git work tree around `cwd` (`repositoryRoot`). Without both, in a work tree whose state root
 * is its local folder, the local folder's skills, shown by absolute paths. A `root` that is no
 * folder is refused.
 */
export function lintSkillsIn(
  cwd: string,
  dir: string | undefined,
  root: string | undefined,
): SkillsLintResult {
  if (root === undefined && dir === undefined) {
    const local = localSkillsRoot(cwd);
    if (!local.ok) return refuse(local.refusal);
    if (local.folder !== null) return lintSkills(local.folder, undefined, cwd, true);
  }
  if (root === undefined) return lintSkills(repositoryRoot(cwd), dir, cwd);
  const real = realOrNull(resolve(cwd, root));
  if (real === null || !statSync(real).isDirectory()) {
    return refuse(`cannot read --root ${root}: no such folder`);
  }
  return lintSkills(resolve(cwd, root), dir, cwd);
}
