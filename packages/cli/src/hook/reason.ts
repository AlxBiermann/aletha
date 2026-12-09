import { blockedMarkerPath } from "@aletha/core";

/** Lines of the report a blocked stop shows. */
const MAX_REASON_LINES = 60;

/**
 * `report` trimmed and cut to 60 lines: the first 58, then `… <n> more lines` and the last line
 * (the gate's verdict).
 */
export function capReport(report: string): string {
  const lines = report.trimEnd().split("\n");
  if (lines.length <= MAX_REASON_LINES) return lines.join("\n");
  const omitted = lines.length - (MAX_REASON_LINES - 1);
  const head = lines.slice(0, MAX_REASON_LINES - 2);
  return [...head, `… ${String(omitted)} more lines`, lines.at(-1)].join("\n");
}

/**
 * The next step after a red gate on the ticket branch of issue `issue` when the gate config names
 * none (`stop.next`), or cannot be read. `marker`: the blocked marker as the text names it (with
 * `--local` its path in the local folder).
 */
export function ticketNext(issue: number, marker: string = blockedMarkerPath(issue)): string {
  return (
    "Fix the cause; the session can end once the gate is green. Blocked on a human decision: " +
    `record it as your workflow says (\`${marker}\` lets the session stop).`
  );
}

/**
 * The hand-over step of round `round` on the ticket branch of issue `issue` (the last round's
 * reason ends with it) when the gate config names none (`stop.handoff`), or cannot be read;
 * `marker` as for `ticketNext`.
 */
export function ticketHandoff(
  issue: number,
  round: number,
  marker: string = blockedMarkerPath(issue),
): string {
  return (
    `Round ${String(round)} and the gate is still red: stop fixing. Hand over to a human: say what ` +
    "each round tried and what is still red, as your workflow says " +
    `(\`${marker}\` lets the session stop).`
  );
}

/** Appended to the next step of a failure without a ticket number in its last round. */
export const LAST_ROUND = "Last round: the next stop is let through.";

/**
 * The stderr line when the gate's budget ended before `checks` finished and no check that finished
 * was red: the stop goes through without a verdict on them, which the gate before the merge gives.
 */
export function unfinishedNote(checks: readonly string[]): string {
  const them = checks.length === 1 ? "it" : "them";
  return (
    `hook stop: the gate's budget ended before ${checks.join(", ")} finished and no check that ` +
    `finished is red, so the stop goes through without a verdict on ${them}; leave ${them} to the ` +
    "gate before the merge. The loop guard's count is unchanged.\n"
  );
}

/** The next step when the hook could not judge the session (policy, git, an internal error). */
export const ERROR_NEXT =
  "The stop gate could not judge this session: fix the cause above; the session can end once the gate is green.";

/** The next step when the policy that names the ticket branches cannot be read. */
export const POLICY_NEXT =
  "A policy that cannot be read keeps the stop gate closed: without its branch prefix no branch is known to be safe. Fix it, then check it with `aletha policy check`.";
