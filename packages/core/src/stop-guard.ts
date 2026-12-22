import { z } from "zod";

/** The blocks in a row a red session gets when the gate config sets no `stop.rounds` (PRD H-1). */
export const DEFAULT_STOP_ROUNDS = 3;

/**
 * The most `stop.rounds` can be: Claude Code overrides the next block after eight continuations in
 * a row and ends the turn, so a ninth round would never reach the agent there.
 */
export const MAX_STOP_ROUNDS = 8;

/** The loop guard's state file, relative to the git work tree's top level (git-ignored). */
export const STOP_STATE_PATH = ".aletha/.cache/stop-state.json";

/** The marker that lets the session of ticket `issue` stop: a human decision is pending. */
export function blockedMarkerPath(issue: number): string {
  return `.aletha/.cache/blocked-${String(issue)}`;
}

/** A `{name}` in a `stop` text: a placeholder it may hold, or a misspelt one the schema refuses. */
const PLACEHOLDER = /\{[\w.-]*\}/g;

/**
 * A `stop` text: one non-blank line without a NUL byte whose only `{name}`s are `placeholders`. It
 * is data from whichever file `--config` names, printed as the reason's last line, never run; one
 * line, so the reason stays the capped report plus one line.
 */
function stopText(placeholders: readonly string[]) {
  const verb = placeholders.length === 1 ? "is" : "are";
  const only = `only ${placeholders.join(" and ")} ${verb} replaced`;
  return z
    .string()
    .regex(/\S/, "must not be blank")
    .regex(/^[^\0]*$/, "must not contain a NUL byte")
    .regex(/^[^\r\n]*$/, "must be one line")
    .superRefine((text, ctx) => {
      const names = [...new Set(text.match(PLACEHOLDER))];
      const unknown = names.filter((name) => !placeholders.includes(name));
      if (unknown.length === 0) return;
      const noun = unknown.length === 1 ? "placeholder" : "placeholders";
      ctx.addIssue({ code: "custom", message: `unknown ${noun} ${unknown.join(", ")}; ${only}` });
    });
}

const AFTER_MINUTES = "must be a whole number of minutes, at least 1";

const ROUNDS = `must be a whole number from 1 to ${String(MAX_STOP_ROUNDS)}`;

/**
 * `stop` of `.aletha/gate.json`: what `aletha hook stop` says after a red gate of a ticket branch,
 * how many rounds it gives, and which checks it leaves out. `next`: the next step of every round
 * but the last (`{issue}`). `rounds`: the blocks in a row a session gets, 1 to 8. `handoff`: the
 * last round's step, which tells the agent to stop fixing and hand over (`{issue}`, `{rounds}`).
 * `skip`: ids of checks the stop gate does not run, left to the gate before the merge; that each
 * is a check of the config, none twice and not every check, `gate-config.ts` checks. `reflect`: a
 * session older than `afterMinutes` is asked once, on a green gate, to look back at what was
 * corrected twice; without it no session is asked.
 */
export const stopConfigSchema = z.strictObject({
  next: stopText(["{issue}"]).optional(),
  rounds: z.number().int(ROUNDS).min(1, ROUNDS).max(MAX_STOP_ROUNDS, ROUNDS).optional(),
  handoff: stopText(["{issue}", "{rounds}"]).optional(),
  skip: z.array(z.string()).min(1, "must name at least one check").optional(),
  reflect: z
    .strictObject({
      afterMinutes: z.number({ error: AFTER_MINUTES }).int(AFTER_MINUTES).min(1, AFTER_MINUTES),
    })
    .optional(),
});

export type StopConfig = z.infer<typeof stopConfigSchema>;

/** A gate config as the stop hook reads it: its `stop` key, if any. */
interface StopConfigured {
  readonly stop?: StopConfig | undefined;
}

/**
 * The config's `stop.next` for the ticket branch of issue `issue`, every `{issue}` replaced by the
 * number and nothing else touched; undefined when the config sets none.
 */
export function stopNext(config: StopConfigured, issue: number): string | undefined {
  // A replacer function, so `$&` or `$'` in the text stays literal.
  return config.stop?.next?.replaceAll("{issue}", () => String(issue));
}

/** The config's `stop.rounds`, else `DEFAULT_STOP_ROUNDS`. */
export function stopRounds(config: StopConfigured): number {
  return config.stop?.rounds ?? DEFAULT_STOP_ROUNDS;
}

/**
 * The config's `stop.handoff` for the hand-over round `round` of issue `issue`: every `{issue}`
 * the issue number, every `{rounds}` the round's number (the blocks in a row, this one included),
 * nothing else touched; undefined when the config sets none.
 */
export function stopHandoff(
  config: StopConfigured,
  issue: number,
  round: number,
): string | undefined {
  const numbers: Readonly<Record<string, number>> = { "{issue}": issue, "{rounds}": round };
  return config.stop?.handoff?.replace(/\{issue\}|\{rounds\}/g, (name) => String(numbers[name]));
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
 * of the last blocked report (null after a fresh stop), the blocks given in a row, and whether the
 * last block was the hand-over round (then the next red continuation is released).
 */
export interface StopState {
  readonly session: string | null;
  readonly hash: string | null;
  readonly blocks: number;
  readonly handoff: boolean;
}

/** The gate's verdict as the guard needs it: green, and the hash of the normalised report. */
export interface StopGate {
  readonly green: boolean;
  readonly hash: string;
}

/**
 * The guard's answer: block or allow, and the state to save (null: remove it). A block whose state
 * says `handoff: true` is the hand-over round.
 */
export interface StopDecision {
  readonly block: boolean;
  readonly next: StopState | null;
}

const stopStateSchema = z
  .object({
    session: z.string().min(1).nullable(),
    hash: z.string().min(1).nullable(),
    blocks: z.number().int().positive(),
    // A state saved before the hand-over round existed has no `handoff`: not told yet.
    handoff: z.boolean().default(false),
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
 * The loop guard, giving a red session `rounds` blocks in a row. Green: allow and clear. A saved
 * state of another session counts as none. A stop is a continuation when `active` is true, or when
 * `active` is absent and a state is saved, so it never depends on a field only one harness sends.
 * Red and not a continuation: block, counting 1 without a hash. Red and a continuation: allow and
 * clear only when the saved state is the hand-over round's; else block, saving the hash. A block
 * is the hand-over round when it reaches `rounds`, or when the report hash equals the saved one
 * (no progress). So no red session is released before it was told to hand over.
 */
export function guardStop(
  stop: StopInput,
  gate: StopGate,
  saved: StopState | null,
  rounds: number,
): StopDecision {
  if (gate.green) return { block: false, next: null };
  const session = stop.session ?? null;
  const previous = saved?.session === session ? saved : null;
  if (!(stop.active ?? previous !== null)) {
    return { block: true, next: { session, hash: null, blocks: 1, handoff: rounds <= 1 } };
  }
  return continuation(previous, session, gate.hash, rounds);
}

/** A red continuation: released after the hand-over round, else blocked with its hash. */
function continuation(
  previous: StopState | null,
  session: string | null,
  hash: string,
  rounds: number,
): StopDecision {
  if (previous?.handoff === true) return { block: false, next: null };
  const blocks = (previous?.blocks ?? 0) + 1;
  const handoff = previous?.hash === hash || blocks >= rounds;
  return { block: true, next: { session, hash, blocks, handoff } };
}
