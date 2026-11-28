// Whether `ticket.mjs start` takes a ticket: every refusal from reading the issue to the dirty-tree
// check, in the order `start` reads what they judge, and what `start` prints on resuming a branch.
// Pure; no IO.
import { checksState } from "./wait.mjs";

/** Commits `start` lists when it resumes a branch. */
const RESUME_COMMITS = 20;
/** The next step of a refusal that leaves the ticket alone. */
const PICK_ANOTHER = "pick another ticket: node tools/ticket.mjs next";
/** The states of a blocker that no longer blocks: a closed issue, a merged PR. */
const ENDED = ["CLOSED", "MERGED"];

/**
 * The state of each blocker in `numbers` as a map number → state (#421): a tracked blocker's from
 * its item in `items` (the tracker's read, which `next` and `start` make anyway), any other's from
 * `lookup(n)` (one `gh issue view` per untracked number).
 */
export function blockerStates(numbers, items, lookup) {
  const tracked = new Map(items.map((item) => [item.number, item.state]));
  return new Map(numbers.map((n) => [n, tracked.has(n) ? tracked.get(n) : lookup(n)]));
}

/** The numbers of `states` (from `blockerStates`) whose blocker is neither closed nor merged. */
export function openBlockerNumbers(states) {
  return [...states].filter(([, state]) => !ENDED.includes(state)).map(([n]) => n);
}

/**
 * What `start` prints when it checks out an existing ticket branch: the branch, how many commits
 * it has that main lacks, and the newest `RESUME_COMMITS` of them (`commits`: `git log` lines,
 * newest first).
 */
export function resumeNotice(branch, commits) {
  const k = commits.length;
  const more = k > RESUME_COMMITS ? ` (newest ${RESUME_COMMITS} shown)` : "";
  const head = `resuming ${branch}: ${k} commit${k === 1 ? "" : "s"} not on main${more}`;
  return [head, ...commits.slice(0, RESUME_COMMITS).map((commit) => `  ${commit}`)].join("\n");
}

/**
 * Whether `start` takes a ticket with board `status`. `pr` matters for `In review` only: the
 * ticket's open PR as `{ url, checks }` (`checks`: buckets of its required checks from
 * `gh pr checks --required`), or null without one. A `mainRed` ticket (filed by CI, maybe without
 * a board item or status) starts from any status except a green `In review` PR. Returns
 * `{ start: true, setStatus, disarm }` (`disarm`: cancel a pending auto-merge on the PR before
 * work resumes) or `{ start: false, cause }`.
 */
export function startStatusDecision({ status, pr, mainRed = false }) {
  if (status === "In progress") return { start: true, setStatus: false, disarm: false };
  if (status === "In review") {
    if (pr === null) return { start: true, setStatus: true, disarm: false };
    if (checksState(pr.checks) !== "pass") return { start: true, setStatus: true, disarm: true };
    return { start: false, cause: `awaiting human merge: ${pr.url}` };
  }
  if (status === "Ready" || mainRed) return { start: true, setStatus: true, disarm: false };
  return {
    start: false,
    cause: `status is "${status ?? "none"}"; start takes Ready, In progress, or In review with a red or pending PR`,
  };
}

/** The items of `items()` in progress other than issue `n`: what `start`'s WIP limit counts. */
export function othersInProgress(items, n) {
  return items.filter((item) => item.status === "In progress" && item.number !== n);
}

function closedIssue({ n, issue }) {
  if (issue.state === "OPEN") return null;
  return { cause: `#${n} is ${issue.state.toLowerCase()}`, next: PICK_ANOTHER };
}

function lintFailure({ n, repo, lintErrors }) {
  if (lintErrors.length === 0) return null;
  return {
    cause: `#${n} fails ticket lint:\n${lintErrors.map((e) => `  - ${e}`).join("\n")}`,
    next: `fix the body (gh issue edit ${n} -R ${repo} --body-file <file>) or groom it with the groom-ticket skill`,
  };
}

// main-red issues are filed by CI: they may lack a tracker item or a status. A label set by anyone
// else makes an ordinary ticket.
function untracked({ issue, item, mainRed, where, addCommand }) {
  if (item !== null || mainRed) return null;
  return {
    cause: `#${issue.number} is not on ${where}`,
    next: `add it as Ready (${addCommand}), or ${PICK_ANOTHER}`,
  };
}

function statusRefusal({ issue, status, pr, mainRed }) {
  const decision = startStatusDecision({ status, pr, mainRed });
  if (decision.start) return null;
  const next =
    status === "Backlog"
      ? `groom it with the groom-ticket skill, or ${PICK_ANOTHER}`
      : PICK_ANOTHER;
  return { cause: `#${issue.number}: ${decision.cause}`, next };
}

function wipLimit({ others, wip }) {
  if (others.length + 1 <= wip) return null;
  return {
    cause: `WIP limit ${wip} reached: ${others.map((o) => `#${o.number}`).join(", ")} in progress`,
    next: 'finish it on its branch with node tools/ticket.mjs ship, or park it with node tools/ticket.mjs block <N> "<question>"',
  };
}

function mainIsRed({ red }) {
  if (red.length === 0) return null;
  return {
    cause: `main is red (#${red[0].number} ${red[0].title})`,
    next: `fix main first: node tools/ticket.mjs start ${red[0].number}`,
  };
}

function blockedByOpen({ issue, blockers }) {
  const open = openBlockerNumbers(blockers);
  if (open.length === 0) return null;
  return {
    cause: `#${issue.number} is blocked by open ${open.map((b) => `#${b}`).join(", ")}`,
    next: `finish the blockers first, or ${PICK_ANOTHER}`,
  };
}

function dirtyTree({ dirty }) {
  if (!dirty) return null;
  return {
    cause: "working tree is not clean",
    next: "commit or stash your changes, then start again",
  };
}

/** The rules of `startRefusal` in `start`'s order, each with the field whose read it waits for. */
const RULES = [
  ["issue", closedIssue],
  ["lintErrors", lintFailure],
  ["item", untracked],
  ["pr", statusRefusal],
  ["others", wipLimit],
  ["red", mainIsRed],
  ["blockers", blockedByOpen],
  ["dirty", dirtyTree],
];

/**
 * `start`'s refusal `{ cause, next }` for what it has read of ticket `n` so far, or null. `state`:
 * `n` (the number asked for) and `repo`, then, in the order `start` reads them: `issue` (its
 * `state`, `number`); `lintErrors` (the ticket lint); `item` (its tracker item, null when
 * untracked) with `mainRed` (a trusted main-red issue may start untracked), `where` and
 * `addCommand` (the tracker's name and the command that puts the issue on it); `pr` (the open PR
 * of an `In review` ticket with its check buckets, else null) with `status` (the item's status,
 * null without one), judged by `startStatusDecision`; `others` (`othersInProgress`) with `wip`
 * (`wip.maxInProgress`); `red` (the open trusted main-red issues other than this one); `blockers`
 * (the state of each of its blockers, from `blockerStates`); `dirty` (whether the working tree is
 * dirty; `start --worktree` passes false). The first of these fields still undefined ends the
 * check: `start` asks after each read, so it reads nothing that an earlier refusal makes moot.
 */
export function startRefusal(state) {
  for (const [field, rule] of RULES) {
    if (state[field] === undefined) return null;
    const refusal = rule(state);
    if (refusal !== null) return refusal;
  }
  return null;
}
