import { runGit } from "./queue.ts";
import type { GitResult } from "./queue.ts";

/** Runs a git command in `cwd` that writes nothing to the repository; the caller judges the exit. */
export function git(
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): GitResult {
  return runGit("correct propose", args, cwd, env);
}

/** A git command line run in one repository. */
export type GitRunner = (args: readonly string[]) => GitResult;

/**
 * Git in the bare repository `gitDir`, without the caller's `GIT_*` variables (a hook's `GIT_DIR`
 * or `GIT_OBJECT_DIRECTORY` would point it at the working repository) and without the user's and
 * the system's git config (no `core.autocrlf`, filter driver or other setting of theirs applies).
 */
export function bareGit(gitDir: string): GitRunner {
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  return (args) => git(["--git-dir", gitDir, ...args], gitDir, env);
}

/** Where a refusal points for the proposal format and the checks. */
export const FORMAT_HINT = 'docs/architecture.md, "Correction loop"';

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
