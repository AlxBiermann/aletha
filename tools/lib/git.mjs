import { loadPolicy } from "./policy.mjs";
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
 * Paths git would commit from the working tree at `root`: tracked plus untracked, minus ignored
 * (a tracked file counts even when ignored). Repo-relative POSIX paths, sorted, unique. Throws on
 * a name that is not valid UTF-8: decoded, it would become another name (U+FFFD), so checks would
 * read a different file or none.
 */
export function committablePaths(root = ROOT) {
  const paths = [
    ...new Set(splitZ(git(["ls-files", "-co", "--exclude-standard", "-z"], root))),
  ].sort();
  const lossy = paths.filter((path) => path.includes("\uFFFD"));
  if (lossy.length > 0) {
    throw new Error(
      `file names that are not valid UTF-8 (shown with U+FFFD): ${lossy.join(", ")}; rename them`,
    );
  }
  return paths;
}

/** Tracked paths that are deleted from the working tree at `root`. */
export function deletedPaths(root = ROOT) {
  return splitZ(git(["ls-files", "-d", "-z"], root));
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

/** `<prefix><N>-…`, the ticket branch pattern for messages. */
export function branchPattern(prefix) {
  return `${prefix}<N>-…`;
}

/**
 * Issue number from a `<prefix><N>-<slug>` branch, otherwise null. `prefix` is
 * `policy.branchPrefix`, matched literally.
 */
export function issueFromBranch(branch, prefix) {
  if (typeof prefix !== "string" || prefix === "") {
    throw new TypeError(`issueFromBranch needs policy.branchPrefix, got ${JSON.stringify(prefix)}`);
  }
  if (!branch.startsWith(prefix)) return null;
  const match = /^(\d+)-/.exec(branch.slice(prefix.length));
  return match ? Number(match[1]) : null;
}

/**
 * The ticket branch of the checkout at `root`: `{ branch, prefix, issue }`, `issue` null off a
 * `<prefix><N>-…` branch. `prefix` is `branchPrefix` of the policy under `policyRoot`, by default
 * this repo's, so in CI the judging tools' policy decides, not the judged tree's. Throws the policy
 * error when the policy cannot be read.
 */
export function ticketBranch({ root = ROOT, env = process.env, policyRoot = ROOT } = {}) {
  const prefix = loadPolicy(policyRoot).branchPrefix;
  const branch = currentBranch(root, env);
  return { branch, prefix, issue: issueFromBranch(branch, prefix) };
}

/**
 * `BASE_REF` of `tools/lib/bundle.mjs`, the base branch by its full ref (a tag or branch named
 * `origin/main` would win over the short name). Spelled here because this module stays free of
 * `bundle.mjs` and its imports (scratch trees copy it with `sh`, `glob` and `policy` only);
 * `git.test.mjs` pins it to `BASE_REF`.
 */
const BASE_BRANCH = "refs/remotes/origin/main";

/**
 * Files changed since the merge base with `base` (default the base branch by its full ref), plus
 * uncommitted and untracked files, in the checkout at `root`. Renames count as delete + add, so
 * both paths are listed. Repo-relative POSIX paths, sorted.
 */
export function changedFiles(base = BASE_BRANCH, root = ROOT) {
  const mergeBase = git(["merge-base", base, "HEAD"], root).trim();
  const files = new Set([
    ...splitZ(git(["diff", "--name-only", "--no-renames", "-z", mergeBase], root)),
    ...splitZ(git(["ls-files", "--others", "--exclude-standard", "-z"], root)),
  ]);
  return [...files].sort();
}

/**
 * Committer date (ISO 8601) of the oldest commit on `ref` that added `path`, in the checkout at
 * `root`; null when no commit on `ref` added it or `ref` is unknown.
 */
export function addedAt(path, ref, root = ROOT) {
  const args = ["log", "--diff-filter=A", "--format=%cI", ref, "--", path];
  const result = run("git", args, { cwd: root });
  if (result.code !== 0) return null;
  return result.stdout.trim().split("\n").at(-1) || null;
}

/**
 * The names at the root of `HEAD`'s tree in the checkout at `root` (files and directories git
 * tracks), so untracked or ignored folders such as `node_modules` never count.
 */
export function topLevelNames(root = ROOT) {
  return new Set(splitZ(git(["ls-tree", "--name-only", "-z", "HEAD"], root)));
}
