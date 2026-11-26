// What every `correct` command shares: its refusal, the one git runner, and the queue reader.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  CORRECTIONS_PATH,
  CorrectionError,
  formatCorrectionIssue,
  parseCorrectionQueue,
} from "@aletha/core";
import type { Correction } from "@aletha/core";

/** A refusal of a `correct` command: its lines go to stderr and the command exits 1. */
export class CorrectFailure extends Error {
  readonly lines: readonly string[];

  constructor(lines: readonly string[]) {
    super(lines.join("\n"));
    this.lines = lines;
  }
}

/** The refusal outside a git repository (git ran and found none). */
export class NotInRepository extends CorrectFailure {}

export interface GitResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** `git ls-files` of a large tree prints more than `spawnSync`'s default of 1 MiB. */
const GIT_MAX_BUFFER = 256 * 1024 * 1024;

/**
 * Runs git in `cwd` for `command` (what a refusal starts with: `correct`, `correct propose`); the
 * caller judges the exit. A git that cannot run at all is a refusal.
 */
export function runGit(
  command: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): GitResult {
  const result = spawnSync("git", args, { cwd, env, encoding: "utf8", maxBuffer: GIT_MAX_BUFFER });
  if (result.error) {
    throw new CorrectFailure([`${command}: cannot run git: ${result.error.message}`]);
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/**
 * The top directory of the git repository of the working directory; outside one a
 * `NotInRepository` refusal of `command` that ends with `hint`.
 */
export function repoRoot(command: string, hint: string): string {
  const result = runGit(command, ["rev-parse", "--show-toplevel"], process.cwd());
  if (result.status !== 0) {
    throw new NotInRepository([`${command}: not inside a git repository; ${hint}`]);
  }
  return result.stdout.trim();
}

/** The queue to work on: `--file` relative to the cwd, else the queue at the repo root. */
export interface Queue {
  /** As the user names it in messages. */
  readonly shown: string;
  readonly path: string;
}

export function queueAt(file: string | undefined, root?: string): Queue {
  if (file !== undefined) return { shown: file, path: resolve(file) };
  const repo = root ?? repoRoot("correct", "run it in one, or pass --file <path>");
  return { shown: CORRECTIONS_PATH, path: join(repo, CORRECTIONS_PATH) };
}

/** How a command names itself in a refusal, and what an invalid queue means for its run. */
export interface QueueReader {
  /** `correct`, `correct propose`. */
  readonly command: string;
  /** `nothing written`, `check not run`. */
  readonly consequence: string;
}

/** Reads and validates the queue; a missing file is an empty queue. */
export function readQueue(
  queue: Queue,
  { command, consequence }: QueueReader,
): { text: string; entries: Correction[] } {
  let text: string;
  try {
    text = readFileSync(queue.path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { text: "", entries: [] };
    const reason = error instanceof Error ? error.message : String(error);
    throw new CorrectFailure([`${command}: cannot read ${queue.shown}: ${reason}`]);
  }
  try {
    return { text, entries: parseCorrectionQueue(text) };
  } catch (error) {
    if (!(error instanceof CorrectionError)) throw error;
    throw new CorrectFailure([
      `${command}: ${queue.shown} is invalid; ${consequence}`,
      ...error.issues.map(({ line, key, message }) =>
        line === null
          ? `  ${formatCorrectionIssue({ line, key, message })}`
          : `  ${queue.shown}:${String(line)}: ${formatCorrectionIssue({ line: null, key, message })}`,
      ),
      "fix: correct each named line; the line format is in the `correct` skill",
    ]);
  }
}
