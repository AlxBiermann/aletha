import { spawnSync } from "node:child_process";
import { PolicyError, localPolicy } from "@aletha/core";

/** Runs git in `top` without the caller's `GIT_*` variables; its trimmed stdout, null on failure. */
function git(top: string, args: readonly string[], env: NodeJS.ProcessEnv): string | null {
  const clean = Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith("GIT_")));
  const result = spawnSync("git", args, { cwd: top, encoding: "utf8", env: clean });
  return result.status === 0 ? result.stdout.trim() : null;
}

/** `--base` as the policy reader takes it, or the problem naming the flag. */
function checkedBase(option: string): { readonly base: string } | { readonly problem: string } {
  try {
    localPolicy({ base: option });
    return { base: option };
  } catch (error) {
    if (!(error instanceof PolicyError)) throw error;
    const why = error.issues.map((issue) => issue.replace(/^base: /, "")).join("; ");
    return { problem: `--base ${JSON.stringify(option)}: ${why}, such as refs/heads/main` };
  }
}

/**
 * The base of the work tree `top` for its local policy: `--base`, else the ref the local symbolic
 * ref `refs/remotes/origin/HEAD` points to when that resolves to a commit, else
 * `refs/heads/<current branch>`. Nothing is fetched. A detached `HEAD` without `origin/HEAD` is
 * refused naming `--base`.
 */
export function resolveBase(
  top: string,
  option: string | undefined,
  env: NodeJS.ProcessEnv,
): { readonly base: string } | { readonly problem: string } {
  if (option !== undefined) return checkedBase(option);
  const origin = git(top, ["symbolic-ref", "-q", "refs/remotes/origin/HEAD"], env);
  if (
    origin !== null &&
    origin !== "" &&
    git(top, ["rev-parse", "--verify", "-q", `${origin}^{commit}`], env) !== null
  ) {
    return checkedBase(origin);
  }
  const head = git(top, ["symbolic-ref", "-q", "HEAD"], env);
  if (head !== null && head !== "") return checkedBase(head);
  return {
    problem:
      "--base: HEAD is detached and refs/remotes/origin/HEAD does not resolve, so no base branch is known: pass --base <full ref>, such as --base refs/heads/main",
  };
}
