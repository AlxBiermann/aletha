import { overrideLevel, printable } from "./policy.ts";
import type { Policy } from "./policy.ts";

// K-1, the level in force (#1209): what the numbers reach, what the tech lead confirmed in
// `.aletha/policy.json`, and a dated override. Pure; the day is a parameter, so a replay of an
// older day gives that day's answer. `docs/architecture/maturity-levels.md`, "Level in force".

/** What `effectiveLevel` reads of the policy; `null` without a file, `unreadable` why not. */
export type LevelPolicy =
  Pick<Policy, "level" | "overrides"> | { readonly unreadable: string } | null;

type Override = NonNullable<Policy["overrides"]>[number];

/** The level in force on one day, and everything that decided it. */
export interface EffectiveLevel {
  /** The day it holds for, `YYYY-MM-DD` in UTC. */
  readonly on: string;
  /** The level in force; `null` when none is. */
  readonly level: number | null;
  /** One line that says why `level` is what it is; wording may change. */
  readonly why: string;
  /** The confirmation in the policy, also one the reached level does not cover. */
  readonly confirmed: NonNullable<Policy["level"]> | null;
  /** The override that raised the level; `null` when none did. */
  readonly override: Override | null;
  /**
   * The assured level when it is above the confirmed one: what the tech lead may confirm. None while
   * the demotion rule is triggered: a repository that got worse is not promoted.
   */
  readonly proposed: number | null;
  /** Why the required checks were not read, so that they do not count here; null when they were. */
  readonly requiredChecksUnread: string | null;
}

interface EffectiveInput {
  /** The part of a `LevelEvaluation` this reads. */
  readonly evaluation: {
    readonly reached: number | null;
    readonly capped: boolean;
    readonly assured: number | null;
    readonly unread: string | null;
    readonly demotion: { readonly triggered: boolean };
  };
  readonly policy: LevelPolicy;
  readonly on: string;
}

/** The part of an `EffectiveLevel` that comes from the confirmation alone. */
type Confirmed = Pick<EffectiveLevel, "level" | "why">;

/** Why the confirmed level is not in force although it was confirmed. */
function uncovered({ reached, capped, assured }: EffectiveInput["evaluation"]): string {
  if (reached === null) return "no level is reached";
  if (assured !== reached) {
    const counts = assured === null ? "no level counts" : `only level ${String(assured)} counts`;
    return `level ${String(reached)} is reached, but ${counts}: the required checks are unread`;
  }
  return capped
    ? `the demotion rule caps it at level ${String(reached)}`
    : `level ${String(reached)} is reached`;
}

/** The lower of confirmed and assured; `assured` is already capped by a triggered demotion. */
function confirmedInForce(
  evaluation: EffectiveInput["evaluation"],
  confirmed: EffectiveLevel["confirmed"],
  on: string,
): Confirmed {
  if (confirmed === null) {
    return { level: null, why: "no level is confirmed in .aletha/policy.json" };
  }
  const { confirmed: level, confirmedBy, confirmedAt } = confirmed;
  if (confirmedAt > on) {
    return { level: null, why: `level ${String(level)} is confirmed only from ${confirmedAt} on` };
  }
  const { assured } = evaluation;
  const who = `by ${printable(confirmedBy)} on ${confirmedAt}`;
  if (assured !== null && level <= assured) return { level, why: `confirmed ${who}` };
  return {
    level: assured,
    why: `level ${String(level)}, confirmed ${who}, is not covered: ${uncovered(evaluation)}`,
  };
}

/** A level as a number to compare: none is below every level. */
const rank = (level: number | null) => level ?? -1;

/** The override of the highest level that holds on the day `on`: its last day is `until`. */
function overrideOn(overrides: readonly Override[], on: string): Override | null {
  const levelOf = ({ rule }: Override) => rank(overrideLevel(rule));
  return overrides
    .filter(
      (entry) => overrideLevel(entry.rule) !== null && entry.grantedAt <= on && on <= entry.until,
    )
    .reduce<Override | null>(
      (best, entry) => (best === null || levelOf(entry) > levelOf(best) ? entry : best),
      null,
    );
}

/** `own` raised by `override`; unchanged when that would not raise it. */
function raise(
  own: Confirmed,
  override: Override | null,
): Confirmed & Pick<EffectiveLevel, "override"> {
  const level = override === null ? null : overrideLevel(override.rule);
  if (override === null || rank(level) <= rank(own.level)) return { ...own, override: null };
  const { grantedBy, until, reason } = override;
  const granted = `override by ${printable(grantedBy)} until ${until}: ${printable(reason)}`;
  const without = own.level === null ? "none" : String(own.level);
  return { level, why: `${granted}; without it ${without}: ${own.why}`, override };
}

/**
 * The level in force on the day `on`: the lower of the confirmed level and the reached one, which
 * a triggered demotion caps, and `null` when nothing is confirmed. Fails closed: required checks
 * nobody read (`evaluation.unread`) do not count, whatever the workflow files say. An override with the rule
 * `level:<n>` raises it to `<n>` from `grantedAt` to `until`, both included, a triggered demotion
 * notwithstanding: whoever switches something off on a demotion reads `evaluation.demotion` too.
 */
export function effectiveLevel({ evaluation, policy, on }: EffectiveInput): EffectiveLevel {
  if (policy !== null && "unreadable" in policy) {
    const why = `.aletha/policy.json is not readable: ${printable(policy.unreadable)}`;
    const none = { confirmed: null, override: null, proposed: null };
    return { on, level: null, why, ...none, requiredChecksUnread: evaluation.unread };
  }
  const confirmed = policy?.level ?? null;
  const own = confirmedInForce(evaluation, confirmed, on);
  const { assured, demotion, unread } = evaluation;
  const higher = rank(assured) > rank(confirmed === null ? null : confirmed.confirmed);
  return {
    on,
    ...raise(own, overrideOn(policy?.overrides ?? [], on)),
    confirmed,
    proposed: higher && !demotion.triggered ? assured : null,
    requiredChecksUnread: unread,
  };
}

/** The lines `levelText` prints under `reached:`: the level in force, what it lacks, the proposal. */
export function effectiveLines(effective: EffectiveLevel): string[] {
  const { on, level, why, proposed, requiredChecksUnread: unread } = effective;
  const inForce = [
    `in force: ${level === null ? "none" : String(level)} (${why})`,
    ...(unread === null
      ? []
      : [`unread: the required checks, so they do not count for the level in force: ${unread}`]),
  ];
  if (proposed === null) return inForce;
  return [
    ...inForce,
    `proposed: level ${String(proposed)}; the tech lead confirms it with this key in .aletha/policy.json:`,
    `  "level": { "confirmed": ${String(proposed)}, "confirmedBy": "<login>", "confirmedAt": "${on}" }`,
  ];
}
