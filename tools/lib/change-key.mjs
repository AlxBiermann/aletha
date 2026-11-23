// The change key (#263): what a ticket branch changes, file by file, as its own hunks with
// `CONTEXT_LINES` lines of context against its merge base with origin/main, each hunk with the
// place it sits at. A proof run's `changeHash` and the review record's `changedHash` hold it. A
// merge of `main` that changes another part of a file the branch changes leaves it unchanged; an
// edit inside or within `CONTEXT_LINES` lines of the branch's hunks, a hand-resolved conflict, or
// the branch's own next edit (moving a hunk included) changes it.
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
const CHANGE_KEY_MODULE = "tools/lib/change-key.mjs";

/**
 * Global git options of every call here: no lock, literal paths, no line-ending conversion, no
 * user attributes file (the repo's own `.gitattributes` still applies to `hash-object`).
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

/**
 * Every diff option that config could change, pinned. The diff is blob to blob, so no path
 * attribute applies; `--text` because this module decides what is binary (`isBinary`).
 */
const DIFF_OPTIONS = [
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  "--text",
  `-U${CONTEXT_LINES}`,
  "--inter-hunk-context=0",
  "--diff-algorithm=myers",
  "--indent-heuristic",
];

/** git's environment: no system attributes file; no variable that changes the diff output. */
const ENV = { GIT_ATTR_NOSYSTEM: "1", GIT_DIFF_OPTS: undefined, GIT_EXTERNAL_DIFF: undefined };
const REGULAR = new Set(["100644", "100755"]);
/** Paths per `git ls-tree` call, well below any argument-length limit. */
const BATCH = 200;
const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+/;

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
 * Whether a blob's text (read as UTF-8) counts as binary, keyed by its whole content: it holds a
 * NUL byte, or U+FFFD, which is where decoding replaced bytes that are not UTF-8 (so two different
 * invalid bytes would read the same); a real U+FFFD only costs a whole-file entry. Pure.
 */
export function isBinary(text) {
  return text.includes("\0") || text.includes("\uFFFD");
}

/**
 * Which match of `window` (lines) in `lines` starts at line `start` (1-based), counting from 0;
 * 0 for an empty window, -1 when none starts there. Pure.
 */
function occurrence(lines, window, start) {
  if (window.length === 0) return 0;
  let seen = 0;
  for (let at = 0; at + window.length <= lines.length; at++) {
    if (!window.every((line, i) => lines[at + i] === line)) continue;
    if (at === start - 1) return seen;
    seen++;
  }
  return -1;
}

/** The hunks of a diff's lines from the first `@@` on: `[{ start, body }]`. Pure. */
function splitHunks(lines) {
  const hunks = [];
  for (const line of lines) {
    const header = HUNK_HEADER.exec(line);
    if (header) hunks.push({ start: Number(header[1]), body: [] });
    else hunks.at(-1)?.body.push(line);
  }
  return hunks;
}

/**
 * The hunks of a one-file `git diff` output against `base`, the old side's text: each hunk header
 * becomes `@@ <k>`, `k` counting which place in `base` that holds the hunk's old side (context and
 * removed lines) the hunk sits at, so neither line numbers nor the function name count, yet moving
 * a hunk to another place with the same lines around it does; every other line verbatim. `""`
 * without hunks. Pure.
 */
export function hunkText(diff, base) {
  const lines = diff.split("\n");
  const first = lines.findIndex((line) => line.startsWith("@@"));
  if (first === -1) return "";
  const baseLines = base.split("\n");
  return splitHunks(lines.slice(first))
    .map(({ start, body }) => {
      const old = body.filter((l) => l.startsWith(" ") || l.startsWith("-")).map((l) => l.slice(1));
      return [`@@ ${occurrence(baseLines, old, start)}`, ...body].join("\n");
    })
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

/**
 * The after side of `paths`: the tree `tree`, or the working tree when it is null (its regular
 * files' blobs written to the object database, so the diff reads exactly what is on disk).
 */
function afterObjects(root, tree, paths) {
  if (tree !== null) return treeObjects(root, tree, paths);
  const objects = new Map();
  const how = { options: GIT_OPTIONS, write: true, env: ENV };
  for (const { path, mode, oid } of worktreeObjects(paths, root, how)) {
    if (mode !== null) objects.set(path, { mode, oid });
  }
  return objects;
}

/** `hunkText` of a file whose sides are both regular files, blob to blob; null when binary. */
function hunksOf(root, before, after) {
  if (!REGULAR.has(before?.mode) || !REGULAR.has(after?.mode)) return null;
  if (before.oid === after.oid) return "";
  const base = git(root, ["cat-file", "blob", before.oid]);
  if (isBinary(base) || isBinary(git(root, ["cat-file", "blob", after.oid]))) return null;
  return hunkText(git(root, ["diff", ...DIFF_OPTIONS, before.oid, after.oid]), base);
}

/** The merge base of `head` (default `HEAD`) with `ref` in the checkout at `root`. */
function mergeBase(root = ROOT, ref = BASE_REF, head = "HEAD") {
  return git(root, ["merge-base", ref, head]).trim();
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
    return { path, oid: fileEntry(...sides, hunksOf(root, ...sides)) };
  });
  return hashEntries(entries);
}

/** Whether the judge on origin/main (CI's `gate`) knows the change key: it has this module. */
function judgeKnowsChangeKey(root = ROOT) {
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
 * The tree of a trial merge of `ref` into `head` (default `HEAD`; any commit, so another branch's
 * head needs no worktree) (`git merge-tree --write-tree`, git 2.38 or later: writes objects only,
 * never the working tree, the index or a ref), or null on a conflict.
 */
export function trialMerge(root = ROOT, ref = BASE_REF, head = "HEAD") {
  const result = gitRun(root, ["merge-tree", "--write-tree", "--no-messages", head, ref]);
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
 * Whether merging `ref` into `head` (default `HEAD`, or any commit: `keep-current` judges other
 * sessions' PR heads without a worktree) keeps proofs and review current: the trial merge is
 * clean, the change key of its tree against `ref` equals that of `head` against its merge base
 * with `ref`, and every key in `recorded` (the records' `changeHash`es and `changedHash`) is that
 * change key.
 */
export function mergeKeepsKey(root = ROOT, ref = BASE_REF, recorded = [], head = "HEAD") {
  const tree = trialMerge(root, ref, head);
  if (tree === null) return false;
  const before = treeKey(root, mergeBase(root, ref, head), head);
  const after = treeKey(root, git(root, ["rev-parse", ref]).trim(), tree);
  return before === after && recorded.every((key) => key === before);
}
