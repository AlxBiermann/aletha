import {
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import type { Dirent, Stats } from "node:fs";
import { dirname, join } from "node:path";

/**
 * What `init` found at a path below the root, read without following a symlink anywhere on the
 * way: `blocked` carries the reason nothing may be written there.
 */
export type Entry =
  | { readonly kind: "absent" }
  | { readonly kind: "file"; readonly text: string }
  | { readonly kind: "folder" }
  | { readonly kind: "link"; readonly target: string }
  | { readonly kind: "blocked"; readonly problem: string };

const ABSENT: Entry = { kind: "absent" };

/** The segments of a repo-relative path, or null when it could leave the root. */
function segments(path: string): string[] | null {
  const parts = path.split("/");
  const inside = parts.every((part) => part !== "" && part !== "." && part !== "..");
  return inside && !path.includes("\\") && !path.includes("\0") ? parts : null;
}

/** Why the existing `folder`, which a planned path runs through, cannot hold it; null when it can. */
function folderProblem(folder: string, stat: Stats): string | null {
  if (stat.isSymbolicLink()) {
    return `${folder} is a symlink: init writes only below real folders of the root, so nothing lands outside it; put the folder itself there`;
  }
  if (!stat.isDirectory()) {
    return `${folder} is a file where a folder is needed: move it away`;
  }
  return null;
}

/** The regular file's text, opened without following a link put there since it was looked at. */
function readText(file: string): string {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

function lastEntry(file: string, path: string, stat: Stats): Entry {
  if (stat.isSymbolicLink()) return { kind: "link", target: readlinkSync(file) };
  if (stat.isDirectory()) return { kind: "folder" };
  if (stat.isFile()) return { kind: "file", text: readText(file) };
  return { kind: "blocked", problem: `${path} is no regular file, folder or link: move it away` };
}

function walk(root: string, path: string, parts: readonly string[]): Entry {
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (stat === undefined) return ABSENT;
    if (index === parts.length - 1) return lastEntry(current, path, stat);
    const problem = folderProblem(parts.slice(0, index + 1).join("/"), stat);
    if (problem !== null) return { kind: "blocked", problem };
  }
  return ABSENT;
}

/**
 * What is at the repo-relative `path` (segments joined with `/`) below `root`. Every folder on the
 * way must be a real folder: a symlink or a file there blocks the path, as does a path that is
 * absolute or holds `..`, and an entry the file system does not let `init` read. The last segment
 * is reported as it is; a link is not followed.
 */
export function inspect(root: string, path: string): Entry {
  const parts = segments(path);
  if (parts === null) {
    return { kind: "blocked", problem: `${path} leads out of the root: init does not write it` };
  }
  try {
    return walk(root, path, parts);
  } catch (error) {
    if (!(error instanceof Error && "code" in error)) throw error;
    return {
      kind: "blocked",
      problem: `cannot be read (${String(error.code)}): check that init may read it and the folders it is in`,
    };
  }
}

/** Where every harness's skills are, `.claude/skills` through its link. */
export const SKILLS = ".agents/skills";
/** A folder name that is printed and put into a command: a skill's name, nothing else. */
const VERIFY_SKILL = /^verify-[a-z0-9]+(-[a-z0-9]+)*$/;

/** The names of the `verify-<app>` skills below `root`, sorted. */
export function verifySkills(root: string): string[] {
  return listed(root, SKILLS)
    .filter((entry) => entry.isDirectory() && VERIFY_SKILL.test(entry.name))
    .map(({ name }) => name)
    .sort();
}

/** Creates the file with `text`; fails when anything is at the path already (`wx`). */
export function createFile(root: string, path: string, text: string): void {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, { flag: "wx" });
}

/** Replaces the text of the regular file at `path`; a symlink there is not followed. */
export function replaceFile(root: string, path: string, text: string): void {
  const fd = openSync(
    join(root, path),
    constants.O_WRONLY | constants.O_TRUNC | constants.O_NOFOLLOW,
  );
  try {
    writeFileSync(fd, text);
  } finally {
    closeSync(fd);
  }
}

/** Creates the symlink `path` to `target`; fails when anything is at the path already. */
export function createLink(root: string, path: string, target: string): void {
  const link = join(root, path);
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(target, link);
}

/** The entries of the folder at `path` (the root for ""); none when it is no real folder or unlisted. */
function listed(root: string, path: string): Dirent[] {
  if (path !== "" && inspect(root, path).kind !== "folder") return [];
  const folder = join(root, path);
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch (error) {
    if (!(error instanceof Error && "code" in error)) throw error;
    if ("path" in error || error.code === "ERR_ACCESS_DENIED") return [];
    throw error;
  }
}

/** The names of the entries in the folder at `path`, sorted; none when there is no such folder. */
export function entryNames(root: string, path: string): string[] {
  return listed(root, path)
    .map(({ name }) => name)
    .sort();
}
