import { createHash } from "node:crypto";
import { lstatSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { BASE_REF } from "./bundle.mjs";
import { EVIDENCE_ROOT } from "./evidence-bundle.mjs";
import { changedFiles } from "./git.mjs";
import { ROOT, run } from "./sh.mjs";

const OID = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
/** Paths per `git hash-object` call, well below any argument-length limit. */
const HASH_BATCH = 200;
/** git's modes of a regular file. */
const REGULAR = new Set(["100644", "100755"]);

function git(args, root, input, env) {
  const result = run("git", args, { cwd: root, input, env });
  if (result.code !== 0) {
    throw new Error(`git ${args.join(" ")} failed (exit ${result.code}): ${result.out.trim()}`);
  }
  return result.stdout;
}

/**
 * The whole-tree hash, a run's `sourceHash`: sha256 over `path\0oid\n` for every tracked or
 * untracked-but-not-ignored path that holds a file, symlink or submodule, excluding
 * `EVIDENCE_ROOT`, sorted by path. `oid` is `worktreeObjects`' (gitlinks included). Still written
 * and format-checked, but no Stage 0 check compares it: a run is current by its `changeHash`
 * (`branchKeys` of `tools/lib/change-key.mjs`, #155, #263).
 */
export function sourceHash(root = ROOT) {
  const listed = git(["ls-files", "-co", "--exclude-standard", "-z"], root)
    .split("\0")
    .filter((path) => path !== "" && !path.startsWith(EVIDENCE_ROOT));
  const how = { options: [], write: false, gitlinks: true };
  const objects = worktreeObjects([...new Set(listed)], root, how);
  return hashEntries(objects.filter(({ oid }) => oid !== null));
}

/** sha256 over `path\0oid\n` lines sorted by path; `entries` is `[{ path, oid }]`. Pure. */
export function hashEntries(entries) {
  const hash = createHash("sha256");
  const sorted = entries.toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const { path, oid } of sorted) hash.update(`${path}\0${oid}\n`);
  return hash.digest("hex");
}

/**
 * Blob ids of regular files, passed as arguments (never `--stdin-paths`, which unquotes `"…"`).
 * `how`: `{ options, write, env }` of `worktreeObjects`.
 */
function hashFiles(root, paths, how) {
  const oids = [];
  for (let i = 0; i < paths.length; i += HASH_BATCH) {
    const batch = paths.slice(i, i + HASH_BATCH);
    const args = [...how.options, "hash-object", ...(how.write ? ["-w"] : []), "--", ...batch];
    const out = git(args, root, undefined, how.env).split("\n");
    if (out.at(-1) === "") out.pop();
    if (out.length !== batch.length || !out.every((oid) => OID.test(oid))) {
      throw new Error(`git hash-object returned ${out.length} ids for ${batch.length} files`);
    }
    oids.push(...out);
  }
  return oids;
}

/** git's mode of a regular file: executable when the owner may execute it, as git records it. */
function fileMode(stat) {
  return (stat.mode & 0o100) === 0 ? "100644" : "100755";
}

/** `lstat` of `file`, or null when nothing is there (missing, or a path under a file). */
function lstatOrNull(file) {
  try {
    return lstatSync(file);
  } catch (error) {
    if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
    return null;
  }
}

/**
 * The commit id of the submodule at `path`: its checked-out `HEAD`, else (not checked out: no
 * `.git` in it, or no commit yet) the index's gitlink; null when the index holds no gitlink there.
 */
function gitlinkOid(root, path, how) {
  const args = [...how.options, "--literal-pathspecs", "ls-files", "-s", "-z", "--", path];
  const entry = git(args, root, undefined, how.env)
    .split("\0")
    .find((line) => line.startsWith("160000 ") && line.endsWith(`\t${path}`));
  if (entry === undefined) return null;
  const staged = entry.split(" ")[1];
  if (lstatOrNull(join(root, path, ".git")) === null) return staged;
  const head = [...how.options, "-C", path, "rev-parse", "--verify", "-q", "HEAD^{commit}"];
  const checkedOut = run("git", head, { cwd: root, env: how.env });
  return checkedOut.code === 0 ? checkedOut.stdout.trim() : staged;
}

/** `worktreeObjects`' entry for `path`; a regular file's oid stays null for `hashFiles`. */
function worktreeObject(root, path, how) {
  const stat = lstatOrNull(join(root, path));
  if (stat?.isSymbolicLink()) {
    const args = [...how.options, "hash-object", "--stdin"];
    return {
      path,
      mode: "120000",
      oid: git(args, root, readlinkSync(join(root, path)), how.env).trim(),
    };
  }
  if (stat?.isFile()) return { path, mode: fileMode(stat), oid: null };
  const oid = how.gitlinks && stat?.isDirectory() ? gitlinkOid(root, path, how) : null;
  return { path, mode: oid === null ? null : "160000", oid };
}

/**
 * What the working tree at `root` holds at each of `paths` (repo-relative), in input order:
 * `{ path, mode, oid }` with git's mode (`100644`, `100755`, `120000`, `160000`) and object id (a
 * regular file's `git hash-object` of its content, a symlink's of its target, a submodule's commit
 * from `gitlinkOid`), or mode and oid `null` when the path holds none of them (missing, under a
 * file, a directory). Paths go to git as arguments, never through `--stdin-paths`, which unquotes
 * `"…"`. `how`: `options`, global git options of the git calls; `write`, store the regular files'
 * blobs in the object database (`-w`), so a later `git diff` can read them; `env` for git;
 * `gitlinks`, report a submodule (`sourceHash`). The change key leaves it out, as the product's
 * `worktreeSides` does; changing that is #430's.
 */
export function worktreeObjects(paths, root = ROOT, how = { options: [], write: false }) {
  const objects = paths.map((path) => worktreeObject(root, path, how));
  const regular = objects.filter(({ mode }) => REGULAR.has(mode));
  const oids = hashFiles(
    root,
    regular.map((object) => object.path),
    how,
  );
  regular.forEach((object, i) => (object.oid = oids[i]));
  return objects;
}

/** `paths` without `EVIDENCE_ROOT`, which no key covers. Pure. */
export function keyedFiles(paths) {
  return paths.filter((path) => !path.startsWith(EVIDENCE_ROOT));
}

/**
 * The files the branch at `root` changes: every file changed since the merge base with origin/main
 * (`changedFiles`: committed, uncommitted and untracked), minus `.aletha/evidence/`.
 */
export function branchFiles(root = ROOT) {
  return keyedFiles(changedFiles(BASE_REF, root));
}

/**
 * The content key of #155: `hashEntries` of `files` (by default `branchFiles(root)`; a caller that
 * already holds that list passes it), a regular file's oid its working-tree blob id, a symlink's
 * the blob id of its target, a path that no longer holds either `deleted`. A merge of `main` that
 * touches none of these files leaves it unchanged; any edit of one of them, by the branch or by
 * such a merge, changes it. Records written before #263 hold it; the change key
 * (`tools/lib/change-key.mjs`) replaces it, and `branchKeys` there accepts both.
 */
export function branchHash(root = ROOT, files = branchFiles(root)) {
  const entries = worktreeObjects(files, root);
  return hashEntries(entries.map(({ path, oid }) => ({ path, oid: oid ?? "deleted" })));
}
