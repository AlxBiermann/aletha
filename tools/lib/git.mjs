import { run } from "./sh.mjs";

function git(args) {
  const result = run("git", args);
  if (result.code !== 0) {
    throw new Error(`git ${args.join(" ")} failed (exit ${result.code}): ${result.out.trim()}`);
  }
  return result.out;
}

function splitZ(out) {
  return out.split("\0").filter((entry) => entry !== "");
}

/** Current branch name; `GITHUB_HEAD_REF` wins in CI, `HEAD` when detached. */
export function currentBranch() {
  if (process.env.GITHUB_HEAD_REF) return process.env.GITHUB_HEAD_REF;
  const symbolic = run("git", ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (symbolic.code === 0) return symbolic.out.trim();
  const parsed = run("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
  return parsed.code === 0 ? parsed.out.trim() : "HEAD";
}

/** Issue number from an `agent/<N>-<slug>` branch, otherwise null. */
export function issueFromBranch(branch = currentBranch()) {
  const match = /^agent\/(\d+)-/.exec(branch);
  return match ? Number(match[1]) : null;
}

/**
 * Files changed since the merge base with `base`, plus uncommitted and untracked files.
 * Renames count as delete + add, so both paths are listed. Repo-relative POSIX paths, sorted.
 */
export function changedFiles(base = "origin/main") {
  const mergeBase = git(["merge-base", base, "HEAD"]).trim();
  const files = new Set([
    ...splitZ(git(["diff", "--name-only", "--no-renames", "-z", mergeBase])),
    ...splitZ(git(["ls-files", "--others", "--exclude-standard", "-z"])),
  ]);
  return [...files].sort();
}
