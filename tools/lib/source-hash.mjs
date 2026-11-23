import { createHash } from "node:crypto";
import { lstatSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { BASE_REF } from "./bundle.mjs";
import { changedFiles } from "./git.mjs";
import { ROOT, run } from "./sh.mjs";

const EXCLUDED_PREFIX = ".trellis/evidence/";
const OID = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
/** Paths per `git hash-object` call, well below any argument-length limit. */
const HASH_BATCH = 200;

function git(args, root, input, env) {
  const result = run("git", args, { cwd: root, input, env });
  if (result.code !== 0) {
    throw new Error(`git ${args.join(" ")} failed (exit ${result.code}): ${result.out.trim()}`);
  }
  return result.stdout;
}

function entryKind(path) {
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) return "symlink";
    if (stat.isFile()) return "file";
    return "other";
  } catch {
    return "missing";
  }
}

/**
 * The whole-tree hash, a run's `sourceHash`: sha256 over `path\0oid\n` for every tracked or
 * untracked-but-not-ignored file that exists, excluding `.trellis/evidence/**`, sorted by path.
 * `oid` is the git blob id of the file as git would store it (filters applied); for symlinks, the
 * blob id of the link target. Still written and format-checked, but no Stage 0 check compares it:
 * a run is current by its `changeHash` (`branchKeys` of `tools/lib/change-key.mjs`, #155, #263).
 */
export function sourceHash(root = ROOT) {
  const listed = git(["ls-files", "-co", "--exclude-standard", "-z"], root)
    .split("\0")
    .filter((path) => path !== "" && !path.startsWith(EXCLUDED_PREFIX));
  const files = [];
  const links = [];
  for (const path of [...new Set(listed)].sort()) {
    const kind = entryKind(join(root, path));
    if (kind === "file") files.push(path);
    else if (kind === "symlink") links.push(path);
  }

  const oids = new Map();
  if (files.length > 0) {
    const out = git(["hash-object", "--stdin-paths"], root, files.join("\n") + "\n");
    const hashes = out.split("\n").filter((line) => line !== "");
    if (hashes.length !== files.length) {
      throw new Error(`git hash-object returned ${hashes.length} ids for ${files.length} files`);
    }
    files.forEach((path, i) => oids.set(path, hashes[i]));
  }
  for (const path of links) {
    const target = readlinkSync(join(root, path));
    oids.set(path, git(["hash-object", "--stdin"], root, target).trim());
  }

  const hash = createHash("sha256");
  for (const path of [...oids.keys()].sort()) hash.update(`${path}\0${oids.get(path)}\n`);
  return hash.digest("hex");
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
 * What the working tree at `root` holds at each of `paths` (repo-relative), in input order:
 * `{ path, mode, oid }` with git's mode (`100644`, `100755`, `120000`) and blob id (a regular
 * file's `git hash-object` of its content, a symlink's of its target), or mode and oid `null` when
 * the path no longer holds a file or symlink (missing, under a file, now a directory). `how`:
 * `options`, global git options of the `hash-object` calls; `write`, store the regular files'
 * blobs in the object database (`-w`), so a later `git diff` can read them; `env` for git.
 */
export function worktreeObjects(paths, root = ROOT, how = { options: [], write: false }) {
  const objects = [];
  const regular = [];
  for (const path of paths) {
    const stat = lstatOrNull(join(root, path));
    const object = { path, mode: null, oid: null };
    objects.push(object);
    if (stat?.isSymbolicLink()) {
      const args = [...how.options, "hash-object", "--stdin"];
      object.mode = "120000";
      object.oid = git(args, root, readlinkSync(join(root, path)), how.env).trim();
    } else if (stat?.isFile()) {
      object.mode = fileMode(stat);
      regular.push(object);
    }
  }
  const oids = hashFiles(
    root,
    regular.map((object) => object.path),
    how,
  );
  regular.forEach((object, i) => (object.oid = oids[i]));
  return objects;
}

/** `paths` without `.trellis/evidence/`, which no key covers. Pure. */
export function keyedFiles(paths) {
  return paths.filter((path) => !path.startsWith(EXCLUDED_PREFIX));
}

/**
 * The files the branch at `root` changes: every file changed since the merge base with origin/main
 * (`changedFiles`: committed, uncommitted and untracked), minus `.trellis/evidence/`.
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
