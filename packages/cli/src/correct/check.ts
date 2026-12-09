import { readFileSync } from "node:fs";
import { CorrectionError, parseCorrectionQueue } from "@aletha/core";
import { CorrectFailure, NotInRepository, queueAt, queueIn } from "./queue.ts";
import type { Queue } from "./queue.ts";

/** The verdict of `correct check` on one queue file: its result line, or its problem lines. */
export type QueueVerdict =
  | { readonly ok: true; readonly line: string }
  | { readonly ok: false; readonly problems: readonly string[] };

/** One problem in Stage 0's words: `<shown>:<line>: "<key>" <message>`, no key for a whole line. */
function stage0Problem(
  shown: string,
  { line, key, message }: CorrectionError["issues"][number],
): string {
  const where = `${shown}:${String(line)}`;
  return key === null ? `${where}: ${message}` : `${where}: "${key}" ${message}`;
}

/**
 * Judges the queue file at `path`, named `shown` in every line, with the rules and messages of
 * Stage 0's former check `gate:corrections` (the gate row runs this command since #593): green with
 * `corrections ok: <n> line(s)` (an empty file is `0`), else one problem per line and key in file
 * order. A missing file is red with Stage 0's `<shown> is missing; create it empty`. Only reads.
 */
export function checkQueueFile(path: string, shown: string): QueueVerdict {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { ok: false, problems: [`${shown} is missing; create it empty`] };
    }
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, problems: [`correct check: cannot read ${shown}: ${reason}`] };
  }
  try {
    const entries = parseCorrectionQueue(text);
    return { ok: true, line: `corrections ok: ${String(entries.length)} line(s)` };
  } catch (error) {
    if (!(error instanceof CorrectionError)) throw error;
    return { ok: false, problems: error.issues.map((issue) => stage0Problem(shown, issue)) };
  }
}

/**
 * The queue `check` reads: `--file`, else the one under the state root of the git repository
 * (`queueAt`: the local folder's in local mode), else (outside a git repository: a judged tree
 * need not be one, and Stage 0 needs no git either) the one in the working directory. A git that
 * cannot run is still a refusal.
 */
function checkedQueue(file: string | undefined): Queue {
  try {
    return queueAt(file);
  } catch (error) {
    if (!(error instanceof NotInRepository)) throw error;
    return queueIn(process.cwd());
  }
}

/**
 * `aletha correct check [--file <path>]`: prints the result line and returns 0, or prints each
 * problem to stderr and returns 1. Never writes.
 */
export function runCorrectCheck({ file }: { readonly file?: string | undefined }): number {
  let verdict: QueueVerdict;
  try {
    const queue = checkedQueue(file);
    verdict = checkQueueFile(queue.path, queue.shown);
  } catch (error) {
    if (!(error instanceof CorrectFailure)) throw error;
    verdict = { ok: false, problems: error.lines };
  }
  if (verdict.ok) {
    console.log(verdict.line);
    return 0;
  }
  for (const problem of verdict.problems) console.error(problem);
  return 1;
}
