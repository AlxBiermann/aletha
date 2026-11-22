import { z } from "zod";

/** Blocks in a row after which the next continuation is released, whatever the report says. */
export const STOP_BLOCK_CAP = 8;

/** The loop guard's state file, relative to the git work tree's top level (git-ignored). */
export const STOP_STATE_PATH = ".trellis/.cache/stop-state.json";

/** The marker that lets the session of ticket `issue` stop: a human decision is pending. */
export function blockedMarkerPath(issue: number): string {
  return `.trellis/.cache/blocked-${String(issue)}`;
}

/**
 * A stop as every harness can describe it. `active`: `true` when this stop follows a continuation
 * the hook asked for, `false` when the harness says it is a fresh stop, absent when the harness
 * does not say. `session`: the harness's session id, when it sends one.
 */
export interface StopInput {
  readonly active?: boolean | undefined;
  readonly session?: string | undefined;
}

/**
 * What the guard remembers between stops: the session it counted for (null: none sent), the hash
 * of the last blocked report (null after a fresh stop) and the blocks given in a row.
 */
export interface StopState {
  readonly session: string | null;
  readonly hash: string | null;
  readonly blocks: number;
}

/** The gate's verdict as the guard needs it: green, and the hash of the normalised report. */
export interface StopGate {
  readonly green: boolean;
  readonly hash: string;
}

/** The guard's answer: block or allow, and the state to save (null: remove it). */
export interface StopDecision {
  readonly block: boolean;
  readonly next: StopState | null;
}

const stopStateSchema = z
  .object({
    session: z.string().min(1).nullable(),
    hash: z.string().min(1).nullable(),
    blocks: z.number().int().positive(),
  })
  .strict();

/** The saved state, or null when `input` is not a valid one: unreadable state counts as none. */
export function parseStopState(input: unknown): StopState | null {
  const parsed = stopStateSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

/** Durations and clock times differ between otherwise identical gate runs (Stage 0's rule, #106). */
const VOLATILE = /\d+(\.\d+)?\s?(ms|s)\b|\d{1,2}:\d{2}:\d{2}/g;

/**
 * The full gate report with durations and clock times replaced by `<t>`: what the guard compares.
 * The whole report counts, so a difference past the reason's 60-line cap is progress.
 */
export function normalizeReport(report: string): string {
  return report.replace(VOLATILE, "<t>");
}

/**
 * The loop guard. Green: allow and clear. A saved state of another session counts as none. A stop
 * is a continuation when `active` is true, or when `active` is absent and a state is saved, so it
 * never depends on a field only one harness sends. Red and not a continuation: block, counting 1
 * without a hash. Red and a continuation: allow and clear when the report hash equals the saved one
 * (no progress) or `STOP_BLOCK_CAP` blocks were given in a row; else block, saving the hash.
 */
export function guardStop(stop: StopInput, gate: StopGate, saved: StopState | null): StopDecision {
  if (gate.green) return { block: false, next: null };
  const session = stop.session ?? null;
  const previous = saved?.session === session ? saved : null;
  if (!(stop.active ?? previous !== null)) {
    return { block: true, next: { session, hash: null, blocks: 1 } };
  }
  return continuation(previous, session, gate.hash);
}

/** A red continuation: released without progress or at the cap, else blocked with its hash. */
function continuation(
  previous: StopState | null,
  session: string | null,
  hash: string,
): StopDecision {
  const blocks = previous?.blocks ?? 0;
  if (previous?.hash === hash || blocks >= STOP_BLOCK_CAP) return { block: false, next: null };
  return { block: true, next: { session, hash, blocks: blocks + 1 } };
}
