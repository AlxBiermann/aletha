import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { RoundsFileError, evidenceRoundsPath, roundsLine } from "@aletha/core";
import type { StopDecision } from "@aletha/core";
import type { StopVerdict } from "./codecs.ts";

// At each gated stop of a session on a ticket branch, `aletha hook stop` appends one line to the
// ticket's rounds file (#612, #865; docs/architecture/break-rate.md). Recording never changes the
// verdict: whatever goes wrong here records nothing and says so in one stderr line.

export interface RecordRoundOptions {
  /** The folder the ticket's rounds file is under: the state root (with `--local` the local folder). */
  readonly root: string;
  /** The checked-out ticket. */
  readonly issue: number;
  /** The harness's session id; undefined when the stop input named none. */
  readonly session: string | undefined;
  /** The gate's red checks in file order; null for a green gate. */
  readonly red: readonly string[] | null;
  /** The loop guard's decision on the stop. */
  readonly decision: StopDecision;
  /** The verdict after the loop guard. */
  readonly verdict: StopVerdict;
}

/**
 * The stop's verdict in the rounds file: `green` for a green gate, `handoff` for the block the
 * loop guard marks as the hand-over round, `red` for every other red stop (the release after the
 * hand-over round and one because the guard's state could not be saved included).
 */
function roundVerdict(options: RecordRoundOptions): "green" | "red" | "handoff" {
  if (options.red === null) return "green";
  const handoff = options.verdict.block && options.decision.next?.handoff === true;
  return handoff ? "handoff" : "red";
}

function message(error: unknown): string {
  if (error instanceof RoundsFileError) return error.issues.join("; ");
  return error instanceof Error ? error.message : String(error);
}

/**
 * Appends the stop's line to `.aletha/evidence/<N>/rounds.jsonl` under `root`, whatever the
 * policy's `usage`. One append per stop: sessions that stop at the same time keep their lines.
 * Returns the stderr note: "" when it recorded, else one line.
 */
export function recordRound(options: RecordRoundOptions): string {
  try {
    const file = join(options.root, evidenceRoundsPath(options.issue));
    const line = roundsLine({
      schema: 1,
      at: new Date().toISOString(),
      source: "stop",
      session: options.session ?? null,
      verdict: roundVerdict(options),
      red: [...(options.red ?? [])],
    });
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, line);
    return "";
  } catch (error) {
    return `hook stop: rounds not recorded: ${message(error)}\n`;
  }
}
