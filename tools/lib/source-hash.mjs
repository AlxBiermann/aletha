import { createHash } from "node:crypto";
import { lstatSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { ROOT, run } from "./sh.mjs";

const EXCLUDED_PREFIX = ".trellis/evidence/";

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
 * sha256 over `path\0oid\n` for every tracked or untracked-but-not-ignored file that exists,
 * excluding `.trellis/evidence/**`, sorted by path. `oid` is the git blob id of the file as git
 * would store it (filters applied); for symlinks, the blob id of the link target.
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
