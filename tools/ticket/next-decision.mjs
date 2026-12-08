// What `ticket.mjs next` picks: the main-red issue, else the first Ready ticket by priority that
// has closed blockers and no Scope overlap with work in flight, else the ticket to groom. Pure: the
// tracker items, issues and the states of untracked blockers reach it through the callbacks the
// caller passes, which it calls lazily and in order, so `next` reads GitHub only as far as the
// decision needs.
import { parseBlockers } from "./body.mjs";
import { hasLabel } from "./github.mjs";
import { inFlightItems, nextChoice, nextOverlapRefusal, withScopes } from "./overlap.mjs";
import { authorText, blockerStates, openBlockerNumbers } from "./start-decision.mjs";

/** The refusal when nothing is Ready and nothing can be groomed. */
const NOTHING_TO_GROOM = {
  cause: "nothing Ready and nothing to groom with closed blockers",
  next: "file new work with node tools/ticket.mjs new <file.md>, or ask the owner for priorities",
};

/** `next`'s order: by the tracker's Priority rank (unset last), then by issue number. */
function priorityOrder(tracker) {
  return (a, b) =>
    tracker.rank("Priority", a.priority) - tracker.rank("Priority", b.priority) ||
    a.number - b.number;
}

/** The open Ready items of `items()` as `{ number, priority }`, in `next`'s order. */
export function readyQueue(tracker, items) {
  return items
    .filter((item) => item.state === "OPEN" && item.status === "Ready")
    .map((item) => ({ number: item.number, priority: item.priority }))
    .sort(priorityOrder(tracker));
}

/** `next`'s queue: the open Ready issues of `bodies` in `next`'s order, and the tickets in flight. */
function nextQueue(tracker, items, bodies) {
  const ready = readyQueue(tracker, items)
    .filter((candidate) => bodies.has(candidate.number))
    .map((candidate) => bodies.get(candidate.number));
  return { ready, flights: withScopes(inFlightItems(items), bodies) };
}

/**
 * The refusal of `next` with nothing Ready to start, `{ refusal, lines }`: the first of the
 * `grooming` issues without `needs-human`, by a trusted author (`stranger`: as `nextChoice` takes
 * it; its `skip` lines go to `lines`) and without an open blocker (`blocked`), by the Priority of
 * its tracker item in `items` and then by number, is the ticket to groom; without one,
 * `NOTHING_TO_GROOM`.
 */
function groomRefusal({ tracker, items, grooming, stranger, blocked }) {
  const priorities = new Map(items.map((item) => [item.number, item.priority]));
  const candidates = grooming
    .filter((candidate) => !hasLabel(candidate, "needs-human"))
    .map((candidate) => ({ ...candidate, priority: priorities.get(candidate.number) ?? null }))
    .sort(priorityOrder(tracker));
  const lines = [];
  for (const issue of candidates) {
    const line = stranger(issue);
    if (line !== null) lines.push(line);
    else if (!blocked(issue)) {
      const next = `run the groom-ticket skill on #${issue.number} (${issue.title})`;
      return { lines, refusal: { cause: "nothing Ready with closed blockers on the board", next } };
    }
  }
  return { lines, refusal: NOTHING_TO_GROOM };
}

/**
 * `next`'s `skip` line for `issue`, written by an untrusted author: its number and author only,
 * never its title, text a stranger controls that would reach the agent (#673).
 */
function strangerLine(issue) {
  return `skip #${issue.number}: written by ${authorText(issue)}, neither the code owner nor the agent App; the owner files its text as his own ticket`;
}

/**
 * `next`'s decision. `red`: the trusted main-red issue (null: none), picked first; `read()`:
 * `{ items, bodies }`, the tracker's items and the open issues by number (`openIssueBodies`), read
 * only without `red`; `trusted(issue)`: whether its author is trusted (`trustedAuthor`): a Ready
 * or grooming issue by anyone else is skipped with a `skip` line; `blockerState(n)`: the state of
 * blocker `n` when the tracker items do not hold it (a tracked blocker is judged from its item,
 * #421); `grooming()`: the open `needs-grooming` issues (`{ number, title, body, labels, author }`),
 * read only when no Ready ticket can start and none was skipped for an overlap; `tracker`: its
 * `rank` orders by Priority; `prUrl`, `repo`: as `nextChoice` takes them. Returns
 * `{ pick, red, lines, refusal }`: the issue to start (null: none), whether it is the main-red
 * one, the warning and `skip` lines to print, and `{ cause, next }` when nothing can start.
 */
export function pickNext({ red, read, trusted, blockerState, grooming, tracker, prUrl, repo }) {
  let items = [];
  const queue = () => {
    const tracked = read();
    items = tracked.items;
    return nextQueue(tracker, items, tracked.bodies);
  };
  const stranger = (issue) => (trusted(issue) ? null : strangerLine(issue));
  const blocked = (issue) => {
    const states = blockerStates(parseBlockers(issue.body ?? ""), items, blockerState);
    return openBlockerNumbers(states).length > 0;
  };
  const { skipped, ...choice } = nextChoice({ red, queue, stranger, blocked, prUrl, repo });
  if (choice.pick !== null) return { ...choice, refusal: null };
  if (skipped.length > 0) return { ...choice, refusal: nextOverlapRefusal(skipped) };
  const groom = groomRefusal({ tracker, items, grooming: grooming(), stranger, blocked });
  return { ...choice, lines: [...choice.lines, ...groom.lines], refusal: groom.refusal };
}
