import { lstatSync, realpathSync, statSync } from "node:fs";
import type { Stats } from "node:fs";
import { isAbsolute, join, posix, relative, sep } from "node:path";

/** A failed filesystem lookup gives no path or metadata. Callers decide whether to refuse it. */
export function lookupPath<T>(path: string, lookup: (path: string) => T): T | null {
  try {
    return lookup(path);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    if ("syscall" in error && typeof error.syscall === "string") return null;
    if ("code" in error && error.code === "ERR_ACCESS_DENIED") return null;
    throw error;
  }
}

/** Why the path text `path` cannot name a file of the working tree, before looking at the disk. */
function pathShapeProblem(path: string): string | null {
  if (isAbsolute(path) || posix.isAbsolute(path)) {
    return "is absolute; name it relative to the repository root";
  }
  const normal = posix.normalize(path);
  if (normal === ".." || normal.startsWith("../")) return "leaves the repository";
  // Any `.git` segment, in any case (a case-insensitive file system finds `.GIT` too).
  if (normal.split("/").some((segment) => segment.toLowerCase() === ".git")) {
    return "is inside a .git directory, not the working tree";
  }
  return null;
}

const NOT_A_FILE = "is not a regular file in the working tree";

/**
 * Why the normalized repo-relative `path` is not a regular file inside the repository, reached
 * by exactly this path: no symlink on the way (it could lead out of the tree or into `.git`) and
 * the case as on disk.
 */
function fileProblem(root: string, path: string): string | null {
  const full = join(root, path);
  if (full.includes("\0")) return NOT_A_FILE;
  if (lookupPath<Stats>(full, lstatSync)?.isFile() !== true) return NOT_A_FILE;
  const real = lookupPath<string>(full, realpathSync.native);
  if (real === null) return NOT_A_FILE;
  const realRoot = realpathSync.native(root);
  const rel = relative(realRoot, real);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return "leaves the repository";
  if (real !== join(realRoot, path)) {
    return `is reached through a symlink or in another case than on disk (${rel.split(sep).join("/")})`;
  }
  return null;
}

/**
 * `fileProblem` of the normalized `path`, or, given the files git would commit (`committable`),
 * that git ignores it: the pull request would not ship it.
 */
function shippedFileProblem(
  root: string,
  path: string,
  committable: ReadonlySet<string> | null,
): string | null {
  const problem = fileProblem(root, path);
  if (problem !== null) return problem;
  if (committable?.has(path) === false)
    return "is ignored by git; the pull request would not ship it";
  return null;
}

/**
 * One problem per `check.files` entry that is not a distinct regular file of the working tree, or,
 * given the files git would commit (`committable`), one git ignores: the PR would not ship it.
 */
export function checkFileProblems(
  root: string,
  files: readonly string[],
  committable: ReadonlySet<string> | null,
): string[] {
  const first = new Map<string, number>();
  return files.flatMap((path, index) => {
    const at = `check.files.${String(index)}: ${path}`;
    const shape = pathShapeProblem(path);
    if (shape !== null) return [`${at} ${shape}`];
    const normal = posix.normalize(path);
    const earlier = first.get(normal);
    if (earlier !== undefined) return [`${at} names the file of check.files.${String(earlier)}`];
    first.set(normal, index);
    const problem = shippedFileProblem(root, normal, committable);
    return problem === null ? [] : [`${at} ${problem}`];
  });
}

/** The largest bundle a proposal may carry: the commits of one pull request, not a repository. */
const MAX_BUNDLE_BYTES = 1024 * 1024;

/**
 * The problem of the bundle path `bundle` (`failsAt.pullRequest.bundle`), by the rules of
 * `check.files`, a control character (it would break the `compare:` lines `propose` prints), and
 * a size above `MAX_BUNDLE_BYTES`; empty when there is none.
 */
export function bundleFileProblems(
  root: string,
  bundle: string,
  committable: ReadonlySet<string> | null,
): string[] {
  const codes = Array.from({ length: bundle.length }, (_, index) => bundle.charCodeAt(index));
  if (codes.some((code) => code < 0x20 || code === 0x7f)) {
    return [
      `failsAt.pullRequest.bundle: ${JSON.stringify(bundle)} holds a control character; give the bundle a plain name`,
    ];
  }
  const at = `failsAt.pullRequest.bundle: ${bundle}`;
  const shape = pathShapeProblem(bundle);
  if (shape !== null) return [`${at} ${shape}`];
  const normal = posix.normalize(bundle);
  const problem = shippedFileProblem(root, normal, committable);
  if (problem !== null) return [`${at} ${problem}`];
  const { size } = statSync(join(root, normal));
  if (size <= MAX_BUNDLE_BYTES) return [];
  return [
    `${at} is ${String(size)} bytes, more than ${String(MAX_BUNDLE_BYTES)} (1 MiB); bundle only the pull request's commits`,
  ];
}
