import { spawnSync } from "node:child_process";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import type { Stats } from "node:fs";
import { join } from "node:path";
import { DEFAULT_BASE, DELOS_FILE_CAPS, PolicyError, gitEnv, parsePolicy } from "@aletha/core";
import type { DelosFile, Policy } from "@aletha/core";
import { EvidenceFailure } from "../evidence/index.ts";
import { DEFAULT_POLICY_PATH } from "../policy/index.ts";

// The receipt check's reads: the receipt and bundle from the working tree, the policy and the
// pinned keys from the base ref. Every file is sized before it is read and never read past its cap;
// nothing is fetched.

/** The policy on the base ref is read up to this many bytes; a larger one is no usable policy. */
const POLICY_CAP = 1_048_576;

/** The base ref's side of the check: `board.repo` and `protectedPaths` of its policy, its pinned keys. */
export interface Base {
  readonly repo: string;
  readonly protectedPaths: readonly string[];
  readonly key: (keyId: string) => DelosFile;
}

/**
 * Reads the open file `fd` up to `cap` bytes: oversize when it holds more, also when it grew past
 * the size its `fstat` gave. The buffer starts at that size and grows only while the file does.
 */
function readCapped(fd: number, cap: number): DelosFile {
  const stat = fstatSync(fd);
  if (!stat.isFile()) return "irregular";
  if (stat.size > cap) return "oversize";
  let buffer = Buffer.alloc(stat.size + 1);
  let length = 0;
  for (;;) {
    if (length === buffer.length) {
      if (length > cap) return "oversize";
      buffer = Buffer.concat([buffer], cap + 1);
    }
    const read = readSync(fd, buffer, length, buffer.length - length, null);
    if (read === 0) break;
    length += read;
  }
  return { text: buffer.toString("utf8", 0, length) };
}

/** `lstat` of `path`, or null when it or a parent is absent. */
function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

/** Opens `path` without following a link and without blocking; null when it is a link now. */
function openPlain(path: string): number | null {
  try {
    return openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ELOOP") return null;
    throw error;
  }
}

/**
 * The file `path` (relative, `/`-separated) of the working tree at `root`, each of its parts
 * `lstat`ed first: an absent one is missing; a parent that is no directory (a symlink out of the
 * tree) or a file that is not regular is irregular, a larger one than `cap` oversize, neither
 * read. The file is opened without following a link and judged again by its `fstat`, so a file
 * swapped in after the `lstat` is never read past `cap`.
 */
export function workTreeFile(root: string, path: string, cap: number): DelosFile {
  const parts = path.split("/");
  for (let depth = 1; depth <= parts.length; depth++) {
    const stat = lstatOrNull(join(root, ...parts.slice(0, depth)));
    if (stat === null) return "missing";
    const regular = depth === parts.length ? stat.isFile() : stat.isDirectory();
    if (!regular) return "irregular";
    if (depth === parts.length && stat.size > cap) return "oversize";
  }
  const fd = openPlain(join(root, path));
  if (fd === null) return "irregular";
  try {
    return readCapped(fd, cap);
  } finally {
    closeSync(fd);
  }
}

/** Runs git in `root` with `gitEnv(env)`; `{ status, stdout }`, or a refusal if git cannot run. */
function git(
  root: string,
  env: NodeJS.ProcessEnv,
  args: readonly string[],
  options: { input?: string; maxBuffer?: number } = {},
): { status: number | null; stdout: string } {
  const result = spawnSync("git", ["--no-optional-locks", ...args], {
    cwd: root,
    env: gitEnv(env),
    encoding: "utf8",
    ...options,
  });
  if (result.error) throw new EvidenceFailure(`cannot run git: ${result.error.message}`);
  return { status: result.status, stdout: result.stdout };
}

/** The commit `DEFAULT_BASE` points at, or null when it does not resolve to one. */
function baseCommit(root: string, env: NodeJS.ProcessEnv): string | null {
  const args = ["rev-parse", "--verify", "--quiet", "--end-of-options", `${DEFAULT_BASE}^{commit}`];
  const { status, stdout } = git(root, env, args);
  return status === 0 ? stdout.trim() : null;
}

/**
 * The file `path` in `commit`, sized (`git cat-file --batch-check`) before it is read: absent is
 * missing, anything but a blob irregular and a blob larger than `cap` oversize, neither read.
 */
function blobAt(
  root: string,
  env: NodeJS.ProcessEnv,
  spec: { commit: string; path: string },
  cap: number,
): DelosFile {
  const input = `${spec.commit}:${spec.path}\n`;
  const format = "--batch-check=%(objectname) %(objecttype) %(objectsize)";
  const checked = git(root, env, ["cat-file", format], { input });
  if (checked.status !== 0) throw new EvidenceFailure(`\`git cat-file ${format}\` failed`);
  // `<oid> <type> <size>`, or `<spec> missing` (also `ambiguous`): no third field.
  const [oid = "", type, size] = checked.stdout.trim().split(" ");
  if (size === undefined) return "missing";
  if (type !== "blob") return "irregular";
  if (Number(size) > cap) return "oversize";
  const blob = git(root, env, ["cat-file", "blob", oid], { maxBuffer: cap + 1 });
  if (blob.status !== 0) throw new EvidenceFailure(`\`git cat-file blob ${oid}\` failed`);
  return { text: blob.stdout };
}

/** The policy file `policy` parsed, or null when it is no valid policy. */
function policyOf(policy: DelosFile): Policy | null {
  if (typeof policy === "string") return null;
  try {
    return parsePolicy(JSON.parse(policy.text));
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof PolicyError) return null;
    throw error;
  }
}

/**
 * The base ref's side, read from the commit `DEFAULT_BASE` points at now, never from the branch:
 * null when that ref is missing or its `.aletha/policy.json` does not pass `parsePolicy` or names
 * no repository (a local-tracker policy without `board`). The key of `keyId` `<origin>:<name>` is
 * `.delos/keys/<origin>/<name>.pub` in that same commit.
 */
export function readBase(root: string, env: NodeJS.ProcessEnv): Base | null {
  const commit = baseCommit(root, env);
  if (commit === null) return null;
  const policy = policyOf(blobAt(root, env, { commit, path: DEFAULT_POLICY_PATH }, POLICY_CAP));
  const repo = policy?.board?.repo;
  if (policy === null || repo === undefined) return null;
  const key = (keyId: string): DelosFile => {
    const [origin = "", name = ""] = keyId.split(":");
    const path = `.delos/keys/${origin}/${name}.pub`;
    return blobAt(root, env, { commit, path }, DELOS_FILE_CAPS.key);
  };
  return { repo, protectedPaths: policy.protectedPaths, key };
}
