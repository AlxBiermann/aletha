import { runGrouped } from "./propose-run.ts";
import type { Guard } from "./propose-run.ts";
import { CorrectFailure, runGit } from "./queue.ts";
import type { GitResult } from "./queue.ts";

/**
 * Runs a git command in `cwd` that writes nothing to the repository; the caller judges the exit.
 * Synchronous: only before the signal handlers are installed (`guardSignals`).
 */
export function git(
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): GitResult {
  return runGit("correct propose", args, cwd, env);
}

/** A git command line run in one repository, awaited while the signal handlers are installed. */
export type GitRunner = (args: readonly string[]) => Promise<GitResult>;

/**
 * Git in `cwd` on the process-group runner (`runGrouped`), its group in `guard.groups`: a signal
 * that arrives while it runs kills it and ends `propose` (#417). The caller judges the exit.
 */
export function groupGit(
  cwd: string,
  guard: Guard,
  env: NodeJS.ProcessEnv = process.env,
): GitRunner {
  return async (args) => {
    const result = await runGrouped("git", args, { cwd, env }, guard);
    if (result.error !== null) {
      throw new CorrectFailure([`correct propose: cannot run git: ${result.error}`]);
    }
    return result;
  };
}

/**
 * Git in the bare repository `gitDir` (`groupGit`), without the caller's `GIT_*` variables (a
 * hook's `GIT_DIR` or `GIT_OBJECT_DIRECTORY` would point it at the working repository) and
 * without the user's and the system's git config (no `core.autocrlf`, filter driver or other
 * setting of theirs applies).
 */
export function bareGit(gitDir: string, guard: Guard): GitRunner {
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const run = groupGit(gitDir, guard, env);
  return (args) => run(["--git-dir", gitDir, ...args]);
}

/** Where a refusal points for the proposal format and the checks. */
export const FORMAT_HINT = 'docs/architecture.md, "Correction loop"';

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
