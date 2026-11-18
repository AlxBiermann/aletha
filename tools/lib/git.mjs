import { ROOT, run } from "./sh.mjs";

function git(args, root) {
  const result = run("git", args, { cwd: root });
  if (result.code !== 0) {
    throw new Error(`git ${args.join(" ")} failed (exit ${result.code}): ${result.out.trim()}`);
  }
  return result.stdout;
}

function splitZ(out) {
  return out.split("\0").filter((entry) => entry !== "");
}

/**
 * Current branch name of the checkout at `root`. `GITHUB_HEAD_REF` names the PR branch only inside
 * GitHub Actions (`GITHUB_ACTIONS=true`), where the checkout is a detached head; elsewhere it is
 * ignored. `HEAD` when detached.
 */
export function currentBranch(root = ROOT, env = process.env) {
  if (env.GITHUB_ACTIONS === "true" && env.GITHUB_HEAD_REF) return env.GITHUB_HEAD_REF;
  const symbolic = run("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], { cwd: root });
  if (symbolic.code === 0) return symbolic.stdout.trim();
  const parsed = run("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root });
  return parsed.code === 0 ? parsed.stdout.trim() : "HEAD";
}

/** Issue number from an `agent/<N>-<slug>` branch, otherwise null. */
export function issueFromBranch(branch = currentBranch()) {
  const match = /^agent\/(\d+)-/.exec(branch);
  return match ? Number(match[1]) : null;
}

/**
 * Files changed since the merge base with `base`, plus uncommitted and untracked files, in the
 * checkout at `root`. Renames count as delete + add, so both paths are listed. Repo-relative POSIX
 * paths, sorted.
 */
export function changedFiles(base = "origin/main", root = ROOT) {
  const mergeBase = git(["merge-base", base, "HEAD"], root).trim();
  const files = new Set([
    ...splitZ(git(["diff", "--name-only", "--no-renames", "-z", mergeBase], root)),
    ...splitZ(git(["ls-files", "--others", "--exclude-standard", "-z"], root)),
  ]);
  return [...files].sort();
}
