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
export function git(args: readonly string[], cwd: string): GitResult {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: GIT_MAX_BUFFER });
  if (result.error) {
    throw new ProposeRefusal([`correct propose: cannot run git: ${result.error.message}`]);
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
