import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { EVIDENCE_ROOT } from "@trellis/core";

/** A refusal with its reason and next step; the command prints it and exits 1. */
export class EvidenceFailure extends Error {}

/** Runs git in `cwd`; returns stdout or throws an `EvidenceFailure` with git's message. */
function git(args: readonly string[], cwd: string, input?: string): string {
  const result = spawnSync("git", args, {
    cwd,
    input,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error) throw new EvidenceFailure(`cannot run git: ${result.error.message}`);
  if (result.status !== 0) {
    throw new EvidenceFailure(`\`git ${args.join(" ")}\` failed: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

/** Root of the git repository that contains `cwd`. */
export function repoRoot(cwd: string): string {
  return git(["rev-parse", "--show-toplevel"], cwd).trim();
}

/**
 * Current branch of the checkout at `cwd`. `GITHUB_HEAD_REF` names the PR branch only inside
 * GitHub Actions (`GITHUB_ACTIONS=true`), where the checkout is a detached head; elsewhere it is
 * ignored. `HEAD` when detached; any other git failure (no repository, no git) throws.
 */
export function currentBranch(cwd: string, env: NodeJS.ProcessEnv): string {
  const headRef = env.GITHUB_HEAD_REF;
  if (env.GITHUB_ACTIONS === "true" && headRef) return headRef;
  const result = spawnSync("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], {
    cwd,
    encoding: "utf8",
  });
  if (result.error) throw new EvidenceFailure(`cannot run git: ${result.error.message}`);
  // `--quiet`: exit 1 without a message means HEAD is detached, not a failure.
  if (result.status === 1 && result.stderr.trim() === "") return "HEAD";
  if (result.status !== 0) {
    throw new EvidenceFailure(`\`git symbolic-ref HEAD\` failed: ${result.stderr.trim()}`);
  }
  return result.stdout.trim();
}

function entryKind(path: string): "file" | "symlink" | "other" {
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) return "symlink";
    return stat.isFile() ? "file" : "other";
  } catch {
    return "other";
  }
}

/**
 * sha256 over `path\0oid\n` for every tracked or untracked-but-not-ignored file that exists in the
 * repo at `root`, excluding `.trellis/evidence/**`, sorted by path. `oid` is the git blob id of the
 * file as git would store it (filters applied); for a symlink, the blob id of its target. Equal to
 * `sourceHash()` of `tools/lib/source-hash.mjs`.
 */
export function sourceHash(root: string): string {
  const listed = git(["ls-files", "-co", "--exclude-standard", "-z"], root)
    .split("\0")
    .filter((path) => path !== "" && !path.startsWith(EVIDENCE_ROOT));
  const files: string[] = [];
  const links: string[] = [];
  for (const path of [...new Set(listed)].sort()) {
    const kind = entryKind(join(root, path));
    if (kind === "file") files.push(path);
    else if (kind === "symlink") links.push(path);
  }

  const oids = new Map<string, string>();
  if (files.length > 0) {
    const hashes = git(["hash-object", "--stdin-paths"], root, `${files.join("\n")}\n`)
      .split("\n")
      .filter((line) => line !== "");
    if (hashes.length !== files.length) {
      throw new EvidenceFailure(
        `git hash-object returned ${String(hashes.length)} ids for ${String(files.length)} files`,
      );
    }
    files.forEach((path, i) => oids.set(path, hashes[i] ?? ""));
  }
  for (const path of links) {
    oids.set(path, git(["hash-object", "--stdin"], root, readlinkSync(join(root, path))).trim());
  }

  const hash = createHash("sha256");
  for (const path of [...oids.keys()].sort()) hash.update(`${path}\0${oids.get(path) ?? ""}\n`);
  return hash.digest("hex");
}
