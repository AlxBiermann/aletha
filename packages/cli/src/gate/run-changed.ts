import { spawnSync } from "node:child_process";

/** Where `--changed` measures from when no `--base` is given: a full ref, so no tag shadows it. */
export const DEFAULT_BASE = "refs/remotes/origin/main";

/** The changed files of a `--changed` run, or the one-line refusal when they cannot be listed. */
export type ChangedFiles = { readonly files: string[] } | { readonly refusal: string };

interface GitResult {
  readonly ok: boolean;
  readonly out: string;
  readonly err: string;
}

function git(args: readonly string[], cwd: string, env: NodeJS.ProcessEnv): GitResult {
  const result = spawnSync("git", args, {
    cwd,
    env,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  // @types/node types both as strings, but they are null when git could not be spawned.
  const streams: { stdout: string | null; stderr: string | null } = result;
  const err = result.error?.message ?? streams.stderr ?? "";
  return { ok: result.status === 0, out: streams.stdout ?? "", err };
}

/** NUL-separated names as a list; a trailing NUL leaves no empty entry. */
function nulList(out: string): string[] {
  return out.split("\0").filter((name) => name !== "");
}

/** The commit `--changed` diffs against, or the refusal: no work tree, not its top level, bad base. */
function mergeBase(cwd: string, base: string, env: NodeJS.ProcessEnv): ChangedFiles | string {
  const inside = git(["rev-parse", "--is-inside-work-tree"], cwd, env);
  if (!inside.ok || inside.out.trim() !== "true") {
    return {
      refusal: "gate: --changed needs a git work tree; the working directory is not in one",
    };
  }
  const prefix = git(["rev-parse", "--show-prefix"], cwd, env).out.trim();
  if (prefix !== "") {
    return {
      refusal: `gate: --changed runs from the work tree's top level; the working directory is ${prefix} below it`,
    };
  }
  const resolved = base.startsWith("-")
    ? undefined
    : git(["rev-parse", "--verify", "--quiet", `${base}^{commit}`], cwd, env);
  if (resolved?.ok !== true) {
    return {
      refusal: `gate: base ${base} does not resolve to a commit; run git fetch or pass --base <ref>`,
    };
  }
  const found = git(["merge-base", resolved.out.trim(), "HEAD"], cwd, env);
  if (!found.ok) {
    return {
      refusal: `gate: ${base} and HEAD have no merge base; fetch more history or pass another --base`,
    };
  }
  return found.out.trim();
}

/**
 * The files `--changed` hands to the checks, sorted, relative to the work tree's top level (the
 * working directory): files changed since the merge base of `base` and HEAD, committed or not,
 * deletions left out and renames under their new name, plus untracked files that are not ignored.
 */
export function listChangedFiles(cwd: string, base: string, env: NodeJS.ProcessEnv): ChangedFiles {
  const since = mergeBase(cwd, base, env);
  if (typeof since !== "string") return since;
  const diff = git(
    ["diff", "--name-only", "-z", "--no-renames", "--diff-filter=d", since, "--"],
    cwd,
    env,
  );
  const untracked = git(["ls-files", "-o", "--exclude-standard", "-z"], cwd, env);
  const failed = [diff, untracked].find((result) => !result.ok);
  if (failed !== undefined) {
    const message = failed.err.split("\n").find((line) => line.trim() !== "") ?? "no message";
    return { refusal: `gate: cannot list the changed files: ${message}` };
  }
  return { files: [...new Set([...nulList(diff.out), ...nulList(untracked.out)])].sort() };
}
