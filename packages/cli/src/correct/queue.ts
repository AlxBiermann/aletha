// What every `correct` command shares: its refusal, the one git runner, and the queue's one reader
// and one writer.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import type { Stats } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  CORRECTIONS_PATH,
  CorrectionError,
  formatCorrectionIssue,
  parseCorrectionQueue,
  queueAppendix,
} from "@aletha/core";
import type { Correction } from "@aletha/core";
import { LocalError, stateRoot } from "../local/index.ts";
import { lookupPath } from "./propose-paths.ts";

/** Where an agent or human reads how to triage `unclassified` entries. */
export const TRIAGE_GUIDE = ".agents/skills/correct/references/triage.md";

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

/** The queue to work on: `--file` relative to the cwd, else the queue under the state root. */
export interface Queue {
  /** As the user names it in messages. */
  readonly shown: string;
  readonly path: string;
}

/** A command that reads committed history or a cited commit, so it is not part of local mode. */
export interface NotLocal {
  /** `correct collect`, `correct propose`. */
  readonly command: string;
  /** What it reads: `committed history`, `a cited commit`. */
  readonly reads: string;
}

/** The queue at the repo-relative path in `dir`, named by that path; no git needed. */
export function queueIn(dir: string): Queue {
  return { shown: CORRECTIONS_PATH, path: join(dir, CORRECTIONS_PATH) };
}

/**
 * The queue: `--file` relative to the cwd, else `.aletha/corrections.jsonl` under the state root
 * of the repository at `root` (default: the working directory's), named by its absolute path when
 * that is the local folder. A command passing `notLocal` is refused without `--file` there.
 */
export function queueAt(file: string | undefined, root?: string, notLocal?: NotLocal): Queue {
  if (file !== undefined) return { shown: file, path: resolve(file) };
  const repo = root ?? repoRoot("correct", "run it in one, or pass --file <path>");
  let state: string;
  try {
    state = stateRoot(repo);
  } catch (error) {
    if (!(error instanceof LocalError)) throw error;
    throw new CorrectFailure([`${notLocal?.command ?? "correct"}: ${error.message}`]);
  }
  if (state === repo) return queueIn(repo);
  if (notLocal !== undefined) {
    throw new CorrectFailure([
      `${notLocal.command}: not part of local mode: it reads ${notLocal.reads}, and this repository keeps its Aletha files in ${state}; pass --file <path> for a queue of your choice`,
    ]);
  }
  const path = join(state, CORRECTIONS_PATH);
  return { shown: path, path };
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

/**
 * The file a write of `path` replaces: an existing queue's real path (through a symlink) with its
 * permission bits, else `path` itself.
 */
function writeTarget(path: string): { path: string; mode: number | undefined } {
  const real = lookupPath<string>(path, realpathSync);
  if (real === null) return { path, mode: undefined };
  const stat = lookupPath<Stats>(real, statSync);
  return stat === null ? { path, mode: undefined } : { path: real, mode: stat.mode & 0o7777 };
}

/**
 * Writes the queue at `path` as `existing` plus `entries` (`replaceText`). Without entries nothing
 * is checked or written.
 */
export function publishQueue(
  path: string,
  existing: string,
  entries: readonly Correction[],
  check: () => void = () => undefined,
): void {
  if (entries.length > 0) replaceText(path, existing + queueAppendix(existing, entries), check);
}

/**
 * Writes `text` at `path`, creating the file and its directory when missing: once, through a new
 * temp file next to it renamed over it (a symlinked file's target, keeping its mode), so a failed
 * write leaves the file as it was and throws the cause. `check` runs before the first write and
 * again right before the rename; its throw ends the write too.
 */
export function replaceText(path: string, text: string, check: () => void): void {
  check();
  const target = writeTarget(path);
  const temp = `${target.path}.${randomUUID()}.tmp`;
  try {
    mkdirSync(dirname(target.path), { recursive: true });
    writeFileSync(temp, text, { flag: "wx", mode: target.mode ?? 0o666 });
    // The umask may have taken bits of the mode away.
    if (target.mode !== undefined) chmodSync(temp, target.mode);
    check();
    renameSync(temp, target.path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Today's date in the local time zone, `YYYY-MM-DD`. */
export function localToday(): string {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((part, i) => String(part).padStart(i === 0 ? 4 : 2, "0"))
    .join("-");
}
