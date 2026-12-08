// Tickets with overlapping Scope stay apart (#160): which tickets occupy files, what `next` skips
// and what `start` refuses. Pure; no IO: callers pass the tracker items, the open issues' bodies
// and a lookup of the tickets' PRs.
import { parseSections } from "./body.mjs";
import { parseScope, scopeOverlap } from "./scope.mjs";
import { OVERLAP_COMMENT } from "./summary.mjs";

/** The Statuses of the tickets in flight: their PR is open or about to be, so they occupy files. */
const IN_FLIGHT = ["In progress", "In review"];
/** What a Scope that does not parse counts as: it overlaps everything. */
const EVERYTHING = [{ glob: "**", shared: false, note: "" }];

/**
 * The Scope of a ticket `body` for the overlap check: `{ entries, problem }`. A missing section
 * or one with any error counts as `**` (`problem` names why), never as "nothing".
 */
export function overlapScope(body) {
  const text = parseSections(body ?? "").sections.get("Scope");
  if (text === undefined) return { entries: EVERYTHING, problem: 'no "## Scope" section' };
  const { entries, errors } = parseScope(text);
  if (errors.length > 0) return { entries: EVERYTHING, problem: errors[0] };
  return { entries, problem: null };
}

/** The tracker `items` in flight, other than ticket `n`: open, Status In progress or In review. */
export function inFlightItems(items, n = null) {
  return items.filter(
    (item) => item.state === "OPEN" && IN_FLIGHT.includes(item.status) && item.number !== n,
  );
}

/** `items` with the Scope of their body in `bodies` (a map number → issue; absent: `**`). */
export function withScopes(items, bodies) {
  return items.map((item) => ({
    number: item.number,
    status: item.status,
    scope: overlapScope(bodies.get(item.number)?.body),
  }));
}

/** The tickets of `flights` (from `withScopes`) that `scope` overlaps: `[{ ticket, pairs }]`. */
function conflictsOf(scope, flights) {
  return flights
    .map((ticket) => ({ ticket, pairs: scopeOverlap(scope.entries, ticket.scope.entries) }))
    .filter((conflict) => conflict.pairs.length > 0);
}

function pairsText(pairs) {
  return pairs.map(({ a, b }) => `\`${a.glob}\` ∩ \`${b.glob}\``).join(", ");
}

/** `#<f> (<status>, <PR URL or "no PR">) on <a> ∩ <b>[, …]` (`prUrl`: number → URL or null). */
function conflictText({ ticket, pairs }, prUrl) {
  return `#${ticket.number} (${ticket.status}, ${prUrl(ticket.number) ?? "no PR"}) on ${pairsText(pairs)}`;
}

/**
 * One warning per ticket with an unreadable Scope among `candidate` (`{ number, scope }`) and the
 * tickets of `conflicts`, skipping the numbers in `warned` (and adding the new ones).
 */
function warningLines(candidate, conflicts, repo, warned) {
  const tickets = [candidate, ...conflicts.map((conflict) => conflict.ticket)];
  const lines = [];
  for (const { number, scope } of tickets) {
    if (scope.problem === null || warned.has(number)) continue;
    warned.add(number);
    lines.push(
      `warning: #${number} has no machine-readable Scope (${scope.problem}); treated as overlapping everything. Rewrite it: gh issue edit ${number} -R ${repo} --body-file <file>`,
    );
  }
  return lines;
}

/**
 * `next`'s choice. `red`: a trusted main-red issue, chosen first whatever the overlap; `queue()`:
 * `{ ready, flights }`, the open Ready issues (`{ number, title, body, author }`) in `next`'s
 * order and the tickets in flight (from `withScopes`), read only without `red`; `stranger(issue)`:
 * the `skip` line of an issue an untrusted author wrote, null for a trusted one; `blocked(issue)`:
 * whether a blocker is open; `prUrl`: ticket number → its open PR's URL or null. Returns
 * `{ pick, red, lines, skipped }`: the issue to start (null: none), whether it is the main-red
 * one, the warning and `skip` lines to print, and the numbers skipped for an overlap (a stranger's
 * issue is no overlap skip).
 */
export function nextChoice({ red, queue, stranger, blocked, prUrl, repo }) {
  if (red) return { pick: red, red: true, lines: [], skipped: [] };
  const { ready, flights } = queue();
  const lines = [];
  const skipped = [];
  const warned = new Set();
  for (const issue of ready) {
    const strangerLine = stranger(issue);
    if (strangerLine !== null) {
      lines.push(strangerLine);
      continue;
    }
    if (blocked(issue)) continue;
    const scope = overlapScope(issue.body);
    const conflicts = conflictsOf(scope, flights);
    if (conflicts.length === 0) return { pick: issue, red: false, lines, skipped };
    lines.push(...warningLines({ number: issue.number, scope }, conflicts, repo, warned));
    const why = conflicts.map((conflict) => conflictText(conflict, prUrl)).join("; ");
    lines.push(`skip #${issue.number} ${issue.title}: Scope overlaps ${why}`);
    skipped.push(issue.number);
  }
  return { pick: null, red: false, lines, skipped };
}

/** `next`'s refusal when every Ready ticket with closed blockers was skipped (`skipped`). */
export function nextOverlapRefusal(skipped) {
  return {
    cause: `every Ready ticket with closed blockers overlaps work in flight (skipped: ${skipped.map((n) => `#${n}`).join(", ")})`,
    next: 'wait until the tickets in flight named above merge, or start one anyway: node tools/ticket.mjs start <N> --allow-overlap "<reason>"',
  };
}

/** Whether `start` checks the overlap: on a Ready ticket that is no trusted main-red issue. */
export function checksOverlap({ status, mainRed }) {
  return status === "Ready" && !mainRed;
}

/**
 * `start`'s overlap verdict for `issue` (`{ number, body }`) against `flights` (from
 * `withScopes`): `{ warnings, refusal, comment }`. Without `reason` an overlap is a refusal
 * `{ cause, next }` naming each ticket in flight, its PR (`prUrl`) and the overlapping globs; with
 * one it is the issue comment `start` posts and prints. No overlap: neither.
 */
export function startOverlap({ issue, flights, reason, prUrl, repo }) {
  const n = issue.number;
  const scope = overlapScope(issue.body);
  const conflicts = conflictsOf(scope, flights);
  if (conflicts.length === 0) return { warnings: [], refusal: null, comment: null };
  const warnings = warningLines({ number: n, scope }, conflicts, repo, new Set());
  if (reason === undefined) {
    const lines = conflicts.map((conflict) => `  ${conflictText(conflict, prUrl)}`);
    const refusal = {
      cause: `#${n}'s Scope overlaps work in flight:\n${lines.join("\n")}`,
      next: `wait until those tickets merge (or are parked with block), or pick another ticket: node tools/ticket.mjs next; to start anyway: node tools/ticket.mjs start ${n} --allow-overlap "<reason>"`,
    };
    return { warnings, refusal, comment: null };
  }
  const what = conflicts.map(({ ticket, pairs }) => `#${ticket.number} ${pairsText(pairs)}`);
  return {
    warnings,
    refusal: null,
    comment: `${OVERLAP_COMMENT}${what.join("; ")}\nReason: ${reason}`,
  };
}

/** The arguments of the worktree's own `start` that `start <n> --worktree` runs. */
export function worktreeStartArgs(n, reason) {
  const override = reason === undefined ? [] : ["--allow-overlap", reason];
  return ["start", String(n), ...override];
}
