import {
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import type { Stats } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { git } from "./propose-git.ts";
import type { GitRunner } from "./propose-git.ts";
import { lookupPath } from "./propose-paths.ts";
import { CorrectFailure } from "./queue.ts";
import { runGrouped } from "./propose-run.ts";
import type { Guard } from "./propose-run.ts";

/** Prefix of the temp directory holding both copies (`fails-at/`, `working-tree/`). */
export const COPY_PREFIX = "aletha-propose-";

/**
 * Makes the temp directory for the copies and hands it to `guard` before anything is written
 * into it, so a signal from then on removes it. Returns its real path: the one a check's `pwd`
 * prints (macOS's temp directory is a symlink).
 */
export function makeCopyRoot(guard: Guard): string {
  const dir = mkdtempSync(join(tmpdir(), COPY_PREFIX));
  guard.dirs.push(dir);
  return realpathSync.native(dir);
}

/** The working tree's files git would commit: tracked and untracked, not ignored; repo-relative. */
export function committableFiles(root: string): Set<string> {
  const result = git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], root);
  if (result.status !== 0) {
    throw new CorrectFailure([`correct propose: \`git ls-files\` failed: ${result.stderr.trim()}`]);
  }
  return new Set(result.stdout.split("\0").filter((path) => path !== ""));
}

function lstatOrNull(path: string): Stats | null {
  return lookupPath<Stats>(path, lstatSync);
}

/**
 * Copies `files` of the working tree at `root` into the new directory `dest`: regular files with
 * their mode, symlinks as links. A tracked file deleted from the disk is left out, as a commit
 * would leave it out.
 */
export function copyWorkingTree(root: string, files: ReadonlySet<string>, dest: string): void {
  mkdirSync(dest);
  for (const path of files) {
    const from = join(root, path);
    const stat = lstatOrNull(from);
    if (stat === null) continue;
    const to = join(dest, path);
    mkdirSync(dirname(to), { recursive: true });
    if (stat.isSymbolicLink()) symlinkSync(readlinkSync(from), to);
    else if (stat.isFile()) copyFileSync(from, to, constants.COPYFILE_FICLONE);
    else if (stat.isDirectory()) mkdirSync(to, { recursive: true });
  }
}

/**
 * Runs `argv` outside the repository, awaited in `guard.groups` (`runGrouped`); a failure refuses
 * with `what` and its stderr.
 */
async function mustRun(
  what: string,
  [command, ...args]: readonly [string, ...string[]],
  cwd: string,
  guard: Guard,
): Promise<void> {
  const result = await runGrouped(command, args, { cwd, env: process.env }, guard);
  const problem = result.error ?? (result.status === 0 ? null : result.stderr.trim());
  if (problem !== null) throw new CorrectFailure([`correct propose: cannot ${what}: ${problem}`]);
}

/**
 * Writes the files of `commit` into the new directory `dest`, read from git's object store with
 * `git archive` (attributes such as `export-ignore` apply) into a tar file next to it in
 * `copyRoot`, which is removed again; `tar` runs in `guard.groups`. `read` runs git in the
 * repository holding the commit: the working repository, or the temporary one a pull request's
 * bundle was read into. That repository is only read: no worktree, checkout or index change.
 */
export async function extractCommit(
  read: GitRunner,
  commit: string,
  { copyRoot, dest }: { readonly copyRoot: string; readonly dest: string },
  guard: Guard,
): Promise<void> {
  const tar = join(copyRoot, "commit.tar");
  const archive = await read(["archive", "--format=tar", "-o", tar, commit]);
  if (archive.status !== 0) {
    throw new CorrectFailure([
      `correct propose: \`git archive ${commit}\` failed: ${archive.stderr.trim()}`,
    ]);
  }
  mkdirSync(dest);
  await mustRun(`extract the files of ${commit}`, ["tar", "-xf", tar, "-C", dest], copyRoot, guard);
  rmSync(tar);
}

/** Why the normalized `path` cannot be written into the copy at `copy`, or null. */
function placementProblem(copy: string, path: string): string | null {
  const segments = path.split("/");
  for (let end = 1; end < segments.length; end++) {
    const prefix = segments.slice(0, end).join("/");
    const stat = lstatOrNull(join(copy, prefix));
    if (stat === null) return null;
    if (stat.isSymbolicLink()) return `${prefix} is a symlink there`;
    if (!stat.isDirectory()) return `${prefix} is a file there`;
  }
  return lstatOrNull(join(copy, path))?.isDirectory() === true ? "it is a directory there" : null;
}

/**
 * One problem per `check.files` entry that cannot be placed in the copy of the cited commit: its
 * place is a directory there or lies under a symlink or a file there (writing it would leave the
 * copy or replace a directory).
 */
export function placementProblems(copy: string, files: readonly string[]): string[] {
  return files.flatMap((path, index) => {
    const problem = placementProblem(copy, posix.normalize(path));
    if (problem === null) return [];
    return [
      `check.files.${String(index)}: ${path} cannot be placed at the cited commit: ${problem}`,
    ];
  });
}

/**
 * Copies `files` (checked by `placementProblems`) from the working tree at `root` over the copy
 * of the cited commit, replacing a file or symlink of the same path; nothing else is copied.
 */
export function overlayCheckFiles(root: string, copy: string, files: readonly string[]): void {
  for (const path of files.map((file) => posix.normalize(file))) {
    const to = join(copy, path);
    mkdirSync(dirname(to), { recursive: true });
    rmSync(to, { force: true });
    copyFileSync(join(root, path), to);
  }
}
