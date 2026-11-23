// The change key (#263): what a ticket branch changes, file by file, as its own hunks with
// `CONTEXT_LINES` lines of context against its merge base with origin/main. A proof run's
// `changeHash` and the review record's `changedHash` hold it. A merge of `main` that changes another
// part of a file the branch changes leaves it unchanged; an edit inside or within `CONTEXT_LINES`
// lines of the branch's hunks, a hand-resolved conflict, or the branch's own next edit changes it.
//
// Transition: records written before #263 hold the content key of #155 (`branchHash` in
// `./source-hash.mjs`). `branchKeys` judges a record current when it holds either key, and writes
// the change key only once the judge CI uses (origin/main's tools) has this module.
import { createHash } from "node:crypto";
import { BASE_REF } from "./bundle.mjs";
import { ROOT, run } from "./sh.mjs";
import {
  branchFiles,
  branchHash,
  hashEntries,
  keyedFiles,
  worktreeObjects,
} from "./source-hash.mjs";

/** Lines of context around each hunk: what decides "next to" (and what a reviewer is shown). */
export const CONTEXT_LINES = 3;

/** This module's path: origin/main having it means the judge in CI knows the change key. */
export const CHANGE_KEY_MODULE = "tools/lib/change-key.mjs";

/** Global git options of every call here: no lock, literal paths, no line-ending conversion. */
const GIT_OPTIONS = [
  "--no-optional-locks",
  "--literal-pathspecs",
  "-c",
  "core.autocrlf=false",
  "-c",
  "core.safecrlf=false",
  "-c",
  "diff.suppressBlankEmpty=false",
];

/** Every diff option that config or attributes could change, pinned. */
export const DIFF_OPTIONS = [
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  "--no-renames",
  "--no-relative",
  `-U${CONTEXT_LINES}`,
  "--inter-hunk-context=0",
  "--diff-algorithm=myers",
  "--indent-heuristic",
  "--full-index",
];

/** Removed from git's environment: both would change the diff output. */
const ENV = { GIT_DIFF_OPTS: undefined, GIT_EXTERNAL_DIFF: undefined };
const REGULAR = new Set(["100644", "100755"]);
/** Paths per `git ls-tree` call, well below any argument-length limit. */
const BATCH = 200;

function gitRun(root, args) {
  return run("git", [...GIT_OPTIONS, ...args], { cwd: root, env: ENV });
}

function git(root, args) {
  const result = gitRun(root, args);
  if (result.code !== 0) {
    throw new Error(`git ${args.join(" ")} failed (exit ${result.code}): ${result.out.trim()}`);
  }
  return result.stdout;
}

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function splitZ(out) {
  return out.split("\0").filter((entry) => entry !== "");
}

/**
 * The hunks of a one-file `git diff` output: from the first `@@` line on, each hunk header reduced
 * to `@@` (no line numbers, no function name), every other line verbatim. `""` without hunks (a
 * mode change only); null when git calls the file binary. Pure.
 */
export function hunkText(diff) {
  const lines = diff.split("\n");
  const first = lines.findIndex((line) => line.startsWith("@@"));
  const header = first === -1 ? lines : lines.slice(0, first);
  if (header.some((line) => line.startsWith("Binary files ") || line === "GIT binary patch")) {
    return null;
  }
  if (first === -1) return "";
  return lines
    .slice(first)
    .map((line) => (line.startsWith("@@") ? "@@" : line))
    .join("\n");
}

/**
 * The key entry of one file from its `before` (merge base) and `after` side (`{ mode, oid }` or
 * null when absent) and `hunks` (`hunkText`, or null when the file is not text on both sides).
 * Added: the whole new content; deleted: the whole old content; binary, symlink or a type change:
 * both sides whole; text: both modes and the sha256 of the hunks. Pure.
 */
export function fileEntry(before, after, hunks) {
  if (before === null && after === null) return "absent";
  if (before === null) return `add ${after.mode} ${after.oid}`;
  if (after === null) return `delete ${before.mode} ${before.oid}`;
  if (hunks === null) return `whole ${before.mode} ${before.oid} ${after.mode} ${after.oid}`;
  return `diff ${before.mode} ${after.mode} ${sha256(hunks)}`;
}

/** `{ mode, oid }` of each of `paths` that `treeish` holds as a blob, symlink or submodule. */
function treeObjects(root, treeish, paths) {
  const objects = new Map();
  for (let i = 0; i < paths.length; i += BATCH) {
    const args = ["ls-tree", "-z", "--full-tree", treeish, "--", ...paths.slice(i, i + BATCH)];
    for (const line of splitZ(git(root, args))) {
      const [meta, path] = [line.slice(0, line.indexOf("\t")), line.slice(line.indexOf("\t") + 1)];
      const [mode, type, oid] = meta.split(" ");
      if (type !== "tree") objects.set(path, { mode, oid });
    }
  }
  return objects;
}

/** The after side of `paths`: the tree `tree`, or the working tree when it is null. */
function afterObjects(root, tree, paths) {
  if (tree !== null) return treeObjects(root, tree, paths);
  const objects = new Map();
  for (const { path, mode, oid } of worktreeObjects(paths, root)) {
    if (mode !== null) objects.set(path, { mode, oid });
  }
  return objects;
}

/** `hunkText` of `path` between `base` and `tree` (null: the working tree), when both are text. */
function hunksOf(root, { base, tree }, path, sides) {
  const [before, after] = sides;
  if (!REGULAR.has(before?.mode) || !REGULAR.has(after?.mode)) return null;
  if (before.oid === after.oid) return "";
  const range = tree === null ? [base] : [base, tree];
  return hunkText(git(root, ["diff", ...DIFF_OPTIONS, ...range, "--", path]));
}

/** The merge base of `HEAD` with `ref` in the checkout at `root`. */
export function mergeBase(root = ROOT, ref = BASE_REF) {
  return git(root, ["merge-base", ref, "HEAD"]).trim();
}

/**
 * The change key of `files` (by default `branchFiles(root)`) between `base` (by default the merge
 * base of `HEAD` with origin/main) and `tree` (null: the working tree, untracked files included):
 * `hashEntries` over each path and its `fileEntry`.
 */
export function changeKey(
  root = ROOT,
  { base = mergeBase(root), tree = null, files = branchFiles(root) } = {},
) {
  const before = treeObjects(root, base, files);
  const after = afterObjects(root, tree, files);
  const entries = files.map((path) => {
    const sides = [before.get(path) ?? null, after.get(path) ?? null];
    const hunks = hunksOf(root, { base, tree }, path, sides);
    return { path, oid: fileEntry(sides[0], sides[1], hunks) };
  });
  return hashEntries(entries);
}

/** Whether the judge on origin/main (CI's `gate`) knows the change key: it has this module. */
export function judgeKnowsChangeKey(root = ROOT) {
  return gitRun(root, ["cat-file", "-e", `${BASE_REF}:${CHANGE_KEY_MODULE}`]).code === 0;
}

/**
 * The keys of the branch at `root` over `files` (by default `branchFiles(root)`): `change`, the
 * change key; `content`, the content key of #155 (`branchHash`); `record`, the one a new record
 * holds: `change` once the judge on origin/main knows it, else `content`.
 */
export function branchKeys(root = ROOT, files = branchFiles(root)) {
  const change = changeKey(root, { files });
  const content = branchHash(root, files);
  return { change, content, record: judgeKnowsChangeKey(root) ? change : content };
}

/** Whether a recorded key is current against `keys` (`branchKeys`): either key matches. Pure. */
export function keyCurrent(recorded, keys) {
  return recorded === keys.change || recorded === keys.content;
}

/**
 * The tree of a trial merge of `ref` into `HEAD` (`git merge-tree --write-tree`, git 2.38 or later:
 * writes objects only, never the working tree, the index or a ref), or null on a conflict.
 */
export function trialMerge(root = ROOT, ref = BASE_REF) {
  const result = gitRun(root, ["merge-tree", "--write-tree", "--no-messages", "HEAD", ref]);
  if (result.code === 1) return null;
  if (result.code !== 0) {
    throw new Error(`git merge-tree failed (exit ${result.code}): ${result.out.trim()}`);
  }
  return result.stdout.split("\n")[0].trim();
}

/** The change key of what `tree` changes against `base`, over the files that differ. */
function treeKey(root, base, tree) {
  const out = git(root, ["diff", "--name-only", "--no-renames", "-z", base, tree]);
  return changeKey(root, { base, tree, files: keyedFiles(splitZ(out)) });
}

/**
 * Whether merging `ref` into `HEAD` keeps proofs and review current: the trial merge is clean, the
 * change key of its tree against `ref` equals that of `HEAD` against its merge base with `ref`, and
 * every key in `recorded` (the records' `changeHash`es and `changedHash`) is that change key.
 */
export function mergeKeepsKey(root = ROOT, ref = BASE_REF, recorded = []) {
  const tree = trialMerge(root, ref);
  if (tree === null) return false;
  const before = treeKey(root, mergeBase(root, ref), "HEAD");
  const after = treeKey(root, git(root, ["rev-parse", ref]).trim(), tree);
  return before === after && recorded.every((key) => key === before);
}
