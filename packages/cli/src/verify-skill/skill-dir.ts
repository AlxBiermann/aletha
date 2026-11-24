import {
  lstatSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  statSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { VERIFY_SKILL_FILES, verifySkillTextFiles } from "@trellis/core";
import type { VerifySkillEntry, VerifySkillInput } from "@trellis/core";

/** A skill folder read for `lintVerifySkill`, or why it is no skill folder (one phrase). */
export type SkillDir =
  { ok: true; root: string; input: VerifySkillInput } | { ok: false; reason: string };

/**
 * Reads the skill folder `dir` without following any symlink inside it: every entry with its kind,
 * a symlink with its target and whether it points out of the folder, and the texts the lint needs.
 * `dir` itself may be reached through a symlink; `root` is its real path. Throws on an IO error.
 */
export function readSkillDir(dir: string): SkillDir {
  let root: string;
  try {
    root = realpathSync(dir);
  } catch (error) {
    if (isMissing(error)) return { ok: false, reason: "no such folder" };
    throw error;
  }
  if (!statSync(root).isDirectory()) return { ok: false, reason: "not a folder" };
  try {
    lstatSync(join(root, VERIFY_SKILL_FILES.skill));
  } catch (error) {
    if (isMissing(error)) return { ok: false, reason: "no SKILL.md, so it is no skill folder" };
    throw error;
  }
  const entries = walk(root, "");
  const texts = Object.fromEntries(
    verifySkillTextFiles(entries).map((path) => [path, readFileSync(join(root, path), "utf8")]),
  );
  return { ok: true, root, input: { folder: basename(root), entries, texts } };
}

/** True for the error of a path that does not exist; anything else is an IO error to report. */
function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** The entries under `root/prefix`, sorted by name, folders followed by their contents. */
function walk(root: string, prefix: string): VerifySkillEntry[] {
  const names = readdirSync(join(root, prefix), { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : 1,
  );
  return names.flatMap((dirent): VerifySkillEntry[] => {
    const path = prefix === "" ? dirent.name : `${prefix}/${dirent.name}`;
    if (dirent.isSymbolicLink()) return [symlink(root, path)];
    if (dirent.isDirectory()) return [{ path, kind: "dir" }, ...walk(root, path)];
    return [{ path, kind: dirent.isFile() ? "file" : "other" }];
  });
}

/** A symlink entry: its raw target, and whether that resolves out of `root` (read, not followed). */
function symlink(root: string, path: string): VerifySkillEntry {
  const absolute = join(root, path);
  const target = readlinkSync(absolute);
  const fromRoot = relative(root, resolve(dirname(absolute), target));
  const outside = fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot);
  return { path, kind: "symlink", target, outside };
}
