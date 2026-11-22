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

function git(args, root, input) {
  const result = run("git", args, { cwd: root, input });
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
 * a run is current by `branchHash` (#155).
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

/** Blob ids of regular files, passed as arguments (never `--stdin-paths`, which unquotes `"…"`). */
function hashFiles(root, paths) {
  const oids = [];
  for (let i = 0; i < paths.length; i += HASH_BATCH) {
    const batch = paths.slice(i, i + HASH_BATCH);
    const out = git(["hash-object", "--", ...batch], root).split("\n");
    if (out.at(-1) === "") out.pop();
    if (out.length !== batch.length || !out.every((oid) => OID.test(oid))) {
      throw new Error(`git hash-object returned ${out.length} ids for ${batch.length} files`);
    }
    oids.push(...out);
  }
  return oids;
}

/**
 * `hashEntries` of `paths` (repo-relative, under `root`): a regular file's oid is the
 * `git hash-object` of its working-tree content, a symlink's the blob id of its target; a path that
 * no longer holds a file or symlink (missing, under a file, now a directory) is `deleted`.
 */
function pathsHash(paths, root) {
  const entries = [];
  const regular = [];
  for (const path of paths) {
    let stat = null;
    try {
      stat = lstatSync(join(root, path));
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
    }
    if (stat?.isSymbolicLink()) {
      const oid = git(["hash-object", "--stdin"], root, readlinkSync(join(root, path))).trim();
      entries.push({ path, oid });
    } else if (stat?.isFile()) {
      regular.push(path);
    } else {
      entries.push({ path, oid: "deleted" });
    }
  }
  const oids = hashFiles(root, regular);
  regular.forEach((path, i) => entries.push({ path, oid: oids[i] }));
  return hashEntries(entries);
}

/**
 * The files the branch at `root` changes: every file changed since the merge base with origin/main
 * (`changedFiles`: committed, uncommitted and untracked), minus `.trellis/evidence/`.
 */
export function branchFiles(root = ROOT) {
  return changedFiles(BASE_REF, root).filter((path) => !path.startsWith(EXCLUDED_PREFIX));
}

/**
 * The hash of what the branch at `root` changes: `pathsHash` of `files`, by default
 * `branchFiles(root)` (a caller that already holds that list passes it). A merge of `main` that
 * touches none of these files leaves it unchanged; an edit of one of them, by the branch or by such
 * a merge, changes it. A run's `changeHash` and the review record's `changedHash` are this value.
 */
export function branchHash(root = ROOT, files = branchFiles(root)) {
  return pathsHash(files, root);
}
