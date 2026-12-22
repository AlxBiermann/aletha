import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readlinkSync } from "node:fs";
import type { Stats } from "node:fs";
import { join } from "node:path";
import { CONTEXT_LINES, DEFAULT_BASE, changeKey, fileHunks, isKeyed } from "@aletha/core";
import type { ChangeSide, ChangedFile } from "@aletha/core";
import { DEFAULT_POLICY_PATH } from "../policy/index.ts";
import { EvidenceFailure } from "./repo.ts";

// The git side of the change key (`changeKey` in `@aletha/core`): which files the branch changes,
// their sides at the merge base and in the working tree, their blobs and diffs. Every git call and
// option mirrors Stage 0's `tools/lib/change-key.mjs` and `tools/lib/git.mjs` (`changedFiles`), so
// both compute the same key on the same checkout (`change-key.test.ts` pins it).

/**
 * Global git options of every call that reads sides, blobs and diffs: no lock, literal paths, no
 * line-ending conversion, no user attributes file (the repo's own `.gitattributes` still applies).
 */
const GIT_OPTIONS = [
  "--no-optional-locks",
  "--literal-pathspecs",
  "-c",
  "core.autocrlf=false",
  "-c",
  "core.safecrlf=false",
  "-c",
  "core.attributesFile=/dev/null",
  "-c",
  "diff.suppressBlankEmpty=false",
];

/** Every diff option that config could change, pinned; `--text`: `isBinary` decides what is binary. */
const DIFF_OPTIONS = [
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  "--text",
  `-U${String(CONTEXT_LINES)}`,
  "--inter-hunk-context=0",
  "--diff-algorithm=myers",
  "--indent-heuristic",
];

/** Paths per `git ls-tree` or `git hash-object` call, well below any argument-length limit. */
const BATCH = 200;
const OID = /^([0-9a-f]{40}|[0-9a-f]{64})$/;

/** How a git call runs: `pinned` adds `GIT_OPTIONS` and the pinned environment; `input` is stdin. */
interface GitCall {
  readonly pinned: boolean;
  readonly input?: string;
}

/** The environment of a pinned call: no system attributes file, no variable that shapes a diff. */
function pinnedEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_ATTR_NOSYSTEM: "1" };
  delete env.GIT_DIFF_OPTS;
  delete env.GIT_EXTERNAL_DIFF;
  return env;
}

/** Runs git at `root`; returns stdout (UTF-8) or throws an `EvidenceFailure` with git's message. */
function git(root: string, args: readonly string[], call: GitCall = { pinned: true }): string {
  const result = spawnSync("git", call.pinned ? [...GIT_OPTIONS, ...args] : args, {
    cwd: root,
    input: call.input,
    env: call.pinned ? pinnedEnv() : process.env,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error) throw new EvidenceFailure(`cannot run git: ${result.error.message}`);
  if (result.status !== 0) {
    throw new EvidenceFailure(`\`git ${args.join(" ")}\` failed: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

function splitZ(out: string): string[] {
  return out.split("\0").filter((entry) => entry !== "");
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * The refusal when `ref`, the change key's base, cannot be found: a remote-tracking ref names the
 * fetch that brings it, any other ref that it must exist or the policy's `base` name another.
 */
function missingBase(ref: string, message: string): EvidenceFailure {
  const remote = /^refs\/remotes\/([^/]+)\/(.+)$/.exec(ref);
  const next =
    remote === null
      ? `create it, or name another ref as base in ${DEFAULT_POLICY_PATH}`
      : `fetch it: git fetch ${remote[1] ?? ""} ${remote[2] ?? ""}`;
  return new EvidenceFailure(
    `changeHash is keyed to the branch's change against its merge base with ${ref}, which cannot be found: ${message}; ${next}`,
  );
}

/**
 * The merge base of HEAD (or `commit`) with `ref` (the policy's `base`, else `DEFAULT_BASE`), the change key's
 * base; a missing ref is an `EvidenceFailure` naming it and how to get it (`missingBase`). `run`
 * and `rerun` call it before any proof runs, so they refuse first.
 */
export function mergeBase(root: string, ref: string, commit = "HEAD"): string {
  try {
    return git(root, ["merge-base", ref, commit], { pinned: false }).trim();
  } catch (error) {
    if (!(error instanceof EvidenceFailure)) throw error;
    throw missingBase(ref, error.message);
  }
}

/**
 * The files the branch changes: every file changed since `base` (committed, uncommitted, deleted)
 * and every untracked file, without the paths no key covers (`isKeyed`: `.aletha/evidence/` and
 * `.delos/receipts/`); renames count as delete and add. Sorted.
 */
function branchFiles(root: string, base: string, inTreeTracker: boolean): string[] {
  const plain = { pinned: false };
  const files = new Set([
    ...splitZ(git(root, ["diff", "--name-only", "--no-renames", "-z", base], plain)),
    ...splitZ(git(root, ["ls-files", "--others", "--exclude-standard", "-z"], plain)),
  ]);
  // An in-tree local tracker writes status (including the parent's) and PR URLs after
  // verification. Exclude only its numbered records, not task bodies or arbitrary siblings.
  return [...files]
    .filter(
      (path) => isKeyed(path) && !(inTreeTracker && /^\.aletha\/tasks\/[1-9]\d*\.json$/.test(path)),
    )
    .sort();
}

/** `{ mode, oid }` of each of `paths` that `treeish` holds as a blob, symlink or submodule. */
function treeSides(
  root: string,
  treeish: string,
  paths: readonly string[],
): Map<string, ChangeSide> {
  const sides = new Map<string, ChangeSide>();
  for (let i = 0; i < paths.length; i += BATCH) {
    const args = ["ls-tree", "-z", "--full-tree", treeish, "--", ...paths.slice(i, i + BATCH)];
    for (const line of splitZ(git(root, args))) {
      const tab = line.indexOf("\t");
      const [mode = "", type, oid = ""] = line.slice(0, tab).split(" ");
      if (type !== "tree") sides.set(line.slice(tab + 1), { mode, oid });
    }
  }
  return sides;
}

/** `lstat` of `file`, or null when nothing is there (missing, or a path under a file). */
function lstatOrNull(file: string): Stats | null {
  try {
    return lstatSync(file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
    return null;
  }
}

/** Blob ids of the regular files `paths`, written to the object database so a diff can read them. */
function writeBlobs(root: string, paths: readonly string[]): string[] {
  const oids: string[] = [];
  for (let i = 0; i < paths.length; i += BATCH) {
    const batch = paths.slice(i, i + BATCH);
    const out = git(root, ["hash-object", "-w", "--", ...batch]).split("\n");
    if (out.at(-1) === "") out.pop();
    if (out.length !== batch.length || !out.every((oid) => OID.test(oid))) {
      throw new EvidenceFailure(
        `git hash-object returned ${String(out.length)} ids for ${String(batch.length)} files`,
      );
    }
    oids.push(...out);
  }
  return oids;
}

/** git's repository-local variables (`git rev-parse --local-env-vars`). */
const LOCAL_ENV_VARS: readonly string[] = [
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_CONFIG",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "GIT_OBJECT_DIRECTORY",
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_GRAFT_FILE",
  "GIT_INDEX_FILE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_REPLACE_REF_BASE",
  "GIT_PREFIX",
  "GIT_SHALLOW_FILE",
  "GIT_COMMON_DIR",
];

/**
 * The side of the submodule at `path`, a directory in the working tree: `160000` and its commit,
 * the checked-out `HEAD`, else (not checked out: no `.git` in it, or no commit yet) the index's
 * gitlink; null when the index holds no gitlink there. Stage 0's `gitlinkOid`
 * (`tools/lib/source-hash.mjs`), so a trial merge's tree and the working tree key it alike (#430).
 */
function gitlinkSide(root: string, path: string): ChangeSide | null {
  const entry = splitZ(git(root, ["ls-files", "-s", "-z", "--", path])).find(
    (line) => line.startsWith("160000 ") && line.endsWith(`\t${path}`),
  );
  if (entry === undefined) return null;
  const staged = entry.split(" ")[1] ?? "";
  if (lstatOrNull(join(root, path, ".git")) === null) return { mode: "160000", oid: staged };
  // git's repository-local variables (`git rev-parse --local-env-vars`) unset, as `git submodule`
  // does: inherited from a hook (`GIT_DIR`, `GIT_INDEX_FILE`) they would point at the parent.
  const env = Object.fromEntries(
    Object.entries(pinnedEnv()).filter(([name]) => !LOCAL_ENV_VARS.includes(name)),
  );
  const head = spawnSync(
    "git",
    [...GIT_OPTIONS, "-C", path, "rev-parse", "--verify", "-q", "HEAD^{commit}"],
    { cwd: root, env, encoding: "utf8" },
  );
  return { mode: "160000", oid: head.status === 0 ? head.stdout.trim() : staged };
}

/**
 * What the working tree holds at each of `paths`: git's mode (an executable bit for the owner
 * gives `100755`) and blob id, a symlink's blob that of its target, a submodule's commit
 * (`gitlinkSide`); a path that holds none of them (gone, under a file, a plain directory) is left
 * out.
 */
function worktreeSides(root: string, paths: readonly string[]): Map<string, ChangeSide> {
  const sides = new Map<string, ChangeSide>();
  const regular: { path: string; mode: string }[] = [];
  for (const path of paths) {
    const stat = lstatOrNull(join(root, path));
    if (stat?.isSymbolicLink()) {
      const target = readlinkSync(join(root, path));
      const oid = git(root, ["hash-object", "--stdin"], { pinned: true, input: target }).trim();
      sides.set(path, { mode: "120000", oid });
    } else if (stat?.isFile() === true) {
      regular.push({ path, mode: (stat.mode & 0o100) === 0 ? "100644" : "100755" });
    } else if (stat?.isDirectory() === true) {
      const side = gitlinkSide(root, path);
      if (side !== null) sides.set(path, side);
    }
  }
  const oids = writeBlobs(
    root,
    regular.map(({ path }) => path),
  );
  regular.forEach(({ path, mode }, i) => sides.set(path, { mode, oid: oids[i] ?? "" }));
  return sides;
}

/**
 * The change key of the branch checked out at `root`: each file it changes against its merge base
 * with `ref` (default `DEFAULT_BASE`, origin/main), as the working tree holds it (untracked files
 * included, whatever the index says), hashed by `changeKey` of `@aletha/core`. Equal to
 * `changeKey(root)` of Stage 0's `tools/lib/change-key.mjs` for its GitHub tracker.
 */
export function branchChangeKey(
  root: string,
  ref: string = DEFAULT_BASE,
  inTreeTracker = false,
): string {
  return branchChanges(root, ref, inTreeTracker).key();
}

/** Review can skip an empty or Markdown-only diff without reading blobs or listing paths twice. */
export function branchChanges(root: string, ref: string, inTreeTracker: boolean) {
  const base = mergeBase(root, ref);
  const paths = branchFiles(root, base, inTreeTracker);
  return { paths, key: () => keyForPaths(root, base, paths, worktreeSides(root, paths)) };
}

/** Whether the repository at `root` holds the commit `sha`; never fetches it from a remote. */
export function holdsCommit(root: string, sha: string): boolean {
  const result = spawnSync("git", ["cat-file", "-e", `${sha}^{commit}`], {
    cwd: root,
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
  });
  if (result.error) throw new EvidenceFailure(`cannot run git: ${result.error.message}`);
  return result.status === 0;
}

/** Whether two commits have a merge base: git exits 1 without a message when they have none. */
function related(root: string, ref: string, sha: string): boolean {
  const result = spawnSync("git", ["merge-base", ref, sha], { cwd: root, encoding: "utf8" });
  return result.status !== 1;
}

/**
 * What the commit `sha` changes against its merge base with `ref`: the paths, both names of a
 * renamed file, and the key `branchChangeKey` gives with `sha` checked out in a clean work tree.
 * Reads git objects only, so the cockpit can judge a head nobody checked out.
 */
export function commitChanges(root: string, ref: string, sha: string) {
  if (holdsCommit(root, ref) && !related(root, ref, sha)) {
    throw new EvidenceFailure(`${sha.slice(0, 10)} shares no history with ${ref}`);
  }
  const base = mergeBase(root, ref, sha);
  const listed = git(root, ["diff", "--name-only", "--no-renames", "-z", base, sha], {
    pinned: false,
  });
  const paths = splitZ(listed).filter(isKeyed).sort();
  return { paths, key: keyForPaths(root, base, paths, treeSides(root, sha, paths)) };
}

/** The change key of `paths` from their sides at `base` to `after`. */
function keyForPaths(
  root: string,
  base: string,
  paths: readonly string[],
  after: ReadonlyMap<string, ChangeSide>,
): string {
  const before = treeSides(root, base, paths);
  const reader = {
    blob: (oid: string) => git(root, ["cat-file", "blob", oid]),
    diff: (from: string, to: string) => git(root, ["diff", ...DIFF_OPTIONS, from, to]),
  };
  const files: ChangedFile[] = paths.map((path) => {
    const sides = { before: before.get(path) ?? null, after: after.get(path) ?? null };
    return { path, ...sides, hunks: fileHunks(sides.before, sides.after, reader) };
  });
  return changeKey(files, sha256);
}
