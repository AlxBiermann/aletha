import { spawnSync } from "node:child_process";

/** A refusal of `correct propose`: its lines go to stderr and the command exits 1. */
export class ProposeRefusal extends Error {
  readonly lines: readonly string[];

  constructor(lines: readonly string[]) {
    super(lines.join("\n"));
    this.lines = lines;
  }
}

export interface GitResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** `git ls-files` of a large tree prints more than `spawnSync`'s default of 1 MiB. */
const GIT_MAX_BUFFER = 256 * 1024 * 1024;

/** Runs a git command in `cwd` that writes nothing to the repository; the caller judges the exit. */
export function git(
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): GitResult {
  const result = spawnSync("git", args, { cwd, env, encoding: "utf8", maxBuffer: GIT_MAX_BUFFER });
  if (result.error) {
    throw new ProposeRefusal([`correct propose: cannot run git: ${result.error.message}`]);
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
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
