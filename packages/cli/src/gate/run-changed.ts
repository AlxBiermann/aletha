import { spawnSync } from "node:child_process";

/** The changed files of a `--changed` run, or the one-line refusal when they cannot be listed. */
type ChangedFiles = { readonly files: string[] } | { readonly refusal: string };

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

/** How a refusal names the directory git ran in: as the subject, and as a suffix after a ref. */
interface Place {
  /** `the working directory`, or `--root <dir>` as given. */
  readonly where: string;
  /** Empty without `--root`, else ` in --root <dir>`. */
  readonly within: string;
}

/** The commit `--changed` diffs against, or the refusal: no work tree, not its top level, bad base. */
function mergeBase(
  cwd: string,
  base: string,
  env: NodeJS.ProcessEnv,
  { where, within }: Place,
): ChangedFiles | string {
  const inside = git(["rev-parse", "--is-inside-work-tree"], cwd, env);
  if (!inside.ok || inside.out.trim() !== "true") {
    return { refusal: `gate: --changed needs a git work tree; ${where} is not in one` };
  }
  const prefix = git(["rev-parse", "--show-prefix"], cwd, env).out.trim();
  if (prefix !== "") {
    return {
      refusal: `gate: --changed runs from the work tree's top level; ${where} is ${prefix} below it`,
    };
  }
  const resolved = base.startsWith("-")
    ? undefined
    : git(["rev-parse", "--verify", "--quiet", `${base}^{commit}`], cwd, env);
  if (resolved?.ok !== true) {
    return {
      refusal: `gate: base ${base} does not resolve to a commit${within}; run git fetch or pass --base <ref>`,
    };
  }
  const found = git(["merge-base", resolved.out.trim(), "HEAD"], cwd, env);
  if (!found.ok) {
    return {
      refusal: `gate: ${base} and HEAD have no merge base${within}; fetch more history or pass another --base`,
    };
  }
  return found.out.trim();
}

/**
 * The files `--changed` hands to the checks, sorted, relative to the work tree's top level (`cwd`,
 * the judged tree): files changed since the merge base of `base` and HEAD, committed or not,
 * deletions left out and renames under their new name, plus untracked files that are not ignored.
 * A refusal names `root` (the `--root` argument as given) when there is one.
 */
export function listChangedFiles(
  cwd: string,
  base: string,
  env: NodeJS.ProcessEnv,
  root: string | undefined,
): ChangedFiles {
  const place =
    root === undefined
      ? { where: "the working directory", within: "" }
      : { where: `--root ${root}`, within: ` in --root ${root}` };
  const since = mergeBase(cwd, base, env, place);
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
