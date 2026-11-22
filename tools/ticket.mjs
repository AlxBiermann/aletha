import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  OUTSIDE_AGENT_PATHS,
  outsideAgentPaths,
  protectedFiles,
} from "./gate/checks/protected-paths.mjs";
import { BASE_REF } from "./lib/bundle.mjs";
import {
  CRITERIA_FILE,
  bundleDir,
  criteriaPath,
  judgeBundleSource,
  readBundle,
  readCriteria,
  readSummary,
  runFailure,
  textHash,
} from "./lib/evidence-bundle.mjs";
import {
  addedAt,
  branchPattern,
  changedFiles,
  currentBranch,
  issueFromBranch,
} from "./lib/git.mjs";
import { POLICY_FILE, loadPolicy, validatePolicy } from "./lib/policy.mjs";
import { EXPECTED_RULESET_FILE, expectedRulesetFromText } from "./lib/ruleset.mjs";
import { ROOT, run } from "./lib/sh.mjs";
import { branchFiles } from "./lib/source-hash.mjs";
import {
  REVIEW_HINT,
  changedHash,
  prReview,
  readReview,
  reviewRequired,
  reviewedFiles,
} from "./review.mjs";
import { actorFor, announceIdentity, identityOf } from "./ticket/actor.mjs";
import { ArmedRefusal, shipWait, syncBranch } from "./ticket/catch-up.mjs";
import { trackerFor } from "./ticket/tracker/index.mjs";
import { migrateLabels } from "./ticket/tracker/migrate.mjs";
import {
  PLAYBOOKS,
  lintTicketBody,
  mergePrBody,
  parseBlockers,
  parseRelated,
  parseSections,
  parseTicketFile,
  prNeedsEdit,
  prTitle,
  proofIds,
  relatedStatusLines,
  renderIdentitySection,
  renderPrBody,
  shipPrBody,
  slug,
} from "./ticket/body.mjs";
import {
  checksOverlap,
  inFlightItems,
  nextChoice,
  nextOverlapRefusal,
  startOverlap,
  withScopes,
  worktreeStartArgs,
} from "./ticket/overlap.mjs";
import { SCOPE_GRAMMAR_FILE, legacyScopeNotice, predatesScopeGrammar } from "./ticket/scope.mjs";
import {
  OVERLAP_COMMENT,
  judgeKnowsSummary,
  overlapAuthors,
  overlapTodo,
  summaryDecision,
} from "./ticket/summary.mjs";
import {
  criteriaHash,
  criteriaRequired,
  criteriaSection,
  criteriaVerdict,
  freezeCriteria,
  normaliseCriteria,
  recordCriteriaChange,
} from "./ticket/criteria.mjs";
import {
  MergeRefusal,
  Refusal,
  checkBuckets,
  disarmAutoMerge,
  fetchIssue,
  fetchRelated,
  gh,
  ghJson,
  ghOk,
  git,
  gitOk,
  hasLabel,
  mergePr,
  openBlockers,
  openIssueBodies,
  openIssues,
  openPr,
  parsePorcelainZ,
  readLiveRuleset,
  tail,
  ticketPr,
  ticketPrUrls,
  trustedMainRed,
  upsertPr,
  useActor,
  withTempFile,
} from "./ticket/github.mjs";
import {
  PROTECTED_CHECK,
  humanMergeHint,
  mergeCallFlags,
  protectedCheckConclusion,
  rulesetVerdict,
  shipPlan,
} from "./ticket/plan.mjs";
import {
  CHECK_START_LIMIT_MS,
  MERGE_TIMEOUT_MS,
  checkStartDecision,
  mergeWaitDecision,
} from "./ticket/wait.mjs";
import {
  GIT_DIRS,
  finishPlan,
  keptLines,
  linkedWorktree,
  markerRoot,
  parseWorktrees,
  removeTicketWorktree,
  sessionLine,
  startHolderRefusal,
  startWorktree,
  worktreeDir,
  worktreePlan,
} from "./ticket/worktree.mjs";

// The module's public surface: the CLI below, plus these exports, which tests import from here.
export {
  CHECK_START_LIMIT_MS,
  Refusal,
  checkStartDecision,
  criteriaHash,
  criteriaRequired,
  criteriaSection,
  criteriaVerdict,
  freezeCriteria,
  humanMergeHint,
  lintTicketBody,
  mergePrBody,
  mergeWaitDecision,
  normaliseCriteria,
  parseBlockers,
  parsePorcelainZ,
  parseRelated,
  parseSections,
  parseTicketFile,
  prNeedsEdit,
  prTitle,
  proofIds,
  protectedCheckConclusion,
  recordCriteriaChange,
  relatedStatusLines,
  renderPrBody,
  renderIdentitySection,
  rulesetVerdict,
  shipPlan,
  slug,
  trustedMainRed,
};

const USAGE = `usage:
  node tools/ticket.mjs lint <N>
  node tools/ticket.mjs new <file.md> [--status Backlog|Ready] [--priority P0|P1|P2]
                                      [--size XS|S|M|L|XL] [--milestone <name>] [--label a,b]
  node tools/ticket.mjs next
  node tools/ticket.mjs start <N> [--worktree] [--allow-overlap "<reason>"]
  node tools/ticket.mjs coverage [--root <dir>]
  node tools/ticket.mjs ship [--criteria-changed "<reason>"]
  node tools/ticket.mjs block <N> "<question>"
  node tools/ticket.mjs migrate-labels [--from <board-export.json>] [--apply]`;

/** How long ship waits for GitHub to report the pushed commit as the PR head. */
const HEAD_WAIT_MS = 60 * 1000;
/** Poll interval while no (required) check has started on the PR head. */
const CHECK_START_POLL_MS = 10_000;
const FAILED_LOG_LINES = 80;
/** Fields of listed `main-red` issues: `trustedMainRed` reads the labels and the author. */
const RED_FIELDS = "number,title,labels,author";
/** Commits `start` lists when it resumes a branch. */
const RESUME_COMMITS = 20;
/** Statuses `new` files tickets with; an existing issue in another status is in work. */
const NEW_STATUSES = ["Backlog", "Ready"];
const CHECKS_GREEN = ["pass", "skipping"];
/** A cancelled check may be superseded by a newer run (`cancel-in-progress`); wait this long. */
const CANCELLED_GRACE_MS = 2 * 60 * 1000;
const HOOKS_DIR = ".githooks";
const PRE_PUSH_HOOK = `${HOOKS_DIR}/pre-push`;

// ---------------------------------------------------------------------------------------------
// Pure helpers (exported for tests)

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
 * One state for a set of check buckets (`gh pr checks --json bucket`): `fail` when one failed or
 * is unknown, else `cancel` when one was cancelled, else `pending` when one is pending or none
 * is reported, else `pass` (every bucket `pass` or `skipping`).
 */
export function checksState(buckets) {
  const known = [...CHECKS_GREEN, "pending", "cancel"];
  if (buckets.some((b) => !known.includes(b))) return "fail";
  if (buckets.includes("cancel")) return "cancel";
  if (buckets.length === 0 || buckets.includes("pending")) return "pending";
  return "pass";
}

/**
 * What ship does when `gh pr checks --watch` ended with exit 0 (it also ends on cancelled checks):
 * `green` (every check passed), `wait` (still pending, or cancelled for less than the grace period a
 * superseding run needs to appear), or `red`. `sinceStart`/`sinceCancel`: ms since the first check
 * was reported and since a cancelled check was first seen.
 */
export function watchVerdict(state, { sinceStart, sinceCancel }) {
  if (state === "pass") return "green";
  if (state === "cancel") return sinceCancel < CANCELLED_GRACE_MS ? "wait" : "red";
  if (state === "pending") return sinceStart < MERGE_TIMEOUT_MS ? "wait" : "red";
  return "red";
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

/**
 * Whether `ship` runs the gate itself before `git push`. It does not when the push runs it: git
 * uses this repo's hooks (`hooksPath` resolves to `<root>/.githooks`), the pre-push hook is
 * executable, and the push publishes commits (the hook skips the gate for an up-to-date push).
 */
export function shipRunsGate({ root, hooksPath, hookExecutable, publishes }) {
  const hooksDir = resolve(root, HOOKS_DIR);
  const hookActive = hooksPath !== "" && resolve(root, hooksPath) === hooksDir;
  return !(hookActive && hookExecutable && publishes);
}

/**
 * Files among `files` that need a human merge, by the rule of `humanMergeFiles` applied to the
 * base branch's and the working tree's policies together: a file matching the union of both
 * `protectedPaths` gets its first such pattern; otherwise a file outside the `agentPaths` of
 * either policy that has them gets `(outside agentPaths)`. A PR can add protection and narrow the
 * allowlist, but never drop protection or widen the allowlist for its own files.
 */
export function shipProtectedHits(files, basePolicy, headPolicy) {
  const protectedPaths = [...new Set([...basePolicy.protectedPaths, ...headPolicy.protectedPaths])];
  const allowlists = [basePolicy.agentPaths, headPolicy.agentPaths].filter(
    (list) => list !== undefined,
  );
  return files.flatMap((file) => {
    const hits = protectedFiles([file], { protectedPaths });
    if (hits.length > 0) return hits;
    const outside = allowlists.some((list) => outsideAgentPaths(file, list));
    return outside ? [{ file, pattern: OUTSIDE_AGENT_PATHS }] : [];
  });
}

// ---------------------------------------------------------------------------------------------
// Process helpers

class UsageError extends Error {}

function say(text) {
  process.stdout.write(`${text}\n`);
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function isExecutable(path) {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** `--name value` for `valueFlags`, `--name` alone (true) for `switches`; the rest positional. */
function parseArgs(argv, valueFlags = [], switches = []) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const name = arg.slice(2);
    if (switches.includes(name)) {
      flags[name] = true;
      continue;
    }
    if (!valueFlags.includes(name)) throw new UsageError(`unknown flag ${arg}`);
    const value = argv[++i];
    if (value === undefined || value === "") throw new UsageError(`${arg} needs a value`);
    flags[name] = value;
  }
  return { positional, flags };
}

function issueNumber(raw) {
  const match = /^#?(\d+)$/.exec(raw ?? "");
  if (!match) throw new UsageError(`expected an issue number, got "${raw ?? ""}"`);
  return Number(match[1]);
}

function markerPath(n, root = ROOT) {
  return join(root, ".trellis", ".cache", `blocked-${n}`);
}

/** This repository's worktrees (`parseWorktrees`); the first is the main checkout. */
function worktrees() {
  return parseWorktrees(gitOk(["worktree", "list", "--porcelain", "-z"]));
}

/** The toplevel of the checkout these tools run in, as git spells it in `worktree list`. */
function toplevel() {
  return gitOk(["rev-parse", "--show-toplevel"]).trim();
}

/** Whether these tools run in a linked worktree (`linkedWorktree`). */
function inLinkedWorktree() {
  return linkedWorktree(gitOk(GIT_DIRS));
}

/**
 * `path` with its nearest existing ancestor resolved to its real path, as git spells worktree
 * paths: a symlinked `<name>-worktrees` directory must still match its own worktree.
 */
function realDir(path) {
  const rest = [];
  let at = path;
  while (!existsSync(at)) {
    rest.unshift(basename(at));
    at = dirname(at);
  }
  return join(realpathSync(at), ...rest);
}

/**
 * Ticket lint of the fetched `issue` of `repo`. An issue created before the Scope grammar reached
 * `origin/main` (#158) keeps a `## Scope` that does not parse; the notice saying so is printed.
 */
function lintIssue(repo, issue) {
  const body = issue.body ?? "";
  const legacyScope = predatesScopeGrammar(issue.createdAt, addedAt(SCOPE_GRAMMAR_FILE, BASE_REF));
  if (legacyScope) {
    const scope = parseSections(body).sections.get("Scope") ?? "";
    const notice = legacyScopeNotice(issue.number, scope, repo);
    if (notice !== null) say(notice);
  }
  return lintTicketBody(body, { legacyScope });
}

// ---------------------------------------------------------------------------------------------
// Commands

function cmdLint(args, ctx) {
  const { positional } = parseArgs(args);
  if (positional.length !== 1) throw new UsageError("lint takes exactly one issue number");
  const n = issueNumber(positional[0]);
  const repo = ctx.policy.board.repo;
  const errors = lintIssue(repo, fetchIssue(repo, n));
  if (errors.length) {
    for (const error of errors) process.stderr.write(`#${n}: ${error}\n`);
    throw new Refusal(
      `#${n} is not agent-ready (${errors.length} problem(s))`,
      `fix the body following .github/ISSUE_TEMPLATE/ticket.md: gh issue edit ${n} -R ${repo} --body-file <file>`,
    );
  }
  say(`#${n}: ok`);
}

/**
 * `new` once the ticket file is valid, safe to re-run: an open issue with exactly `title` is reused
 * instead of created again (unless work on it has started); then the issue goes on the tracker with
 * its fields, Status last. A refusal after the issue exists names it and the command that puts it
 * on the tracker.
 * `ops`: `findOpenIssue(title)` → `{ number, url }` or null; `itemStatus(number)` → tracked Status
 * or null; `createIssue()` → `{ number, url }`; `addItem(url)` → the tracker's ref;
 * `set(ref, option)`; `settle()`; `ensureStatus(number, url, option)`; `itemAddCommand(url)` → the
 * command that adds the issue by hand; `say(text)`. Returns the number.
 */
export function newTicket({ title, fieldOptions, statusOption }, ops) {
  const existing = ops.findOpenIssue(title);
  if (existing) {
    const n = existing.number;
    const status = ops.itemStatus(n);
    if (status !== null && !NEW_STATUSES.includes(status)) {
      throw new Refusal(
        `#${n} has this title and is ${status}; new does not touch a ticket in work`,
        `give the new ticket another title, or follow #${n} instead`,
      );
    }
    ops.say(
      `new: #${n} has this title and is open; reusing it (body, labels, milestone unchanged)`,
    );
  }
  const issue = existing ?? ops.createIssue();
  let itemId = null;
  try {
    itemId = ops.addItem(issue.url);
    for (const option of fieldOptions) ops.set(itemId, option);
    // Built-in project workflows may overwrite Status right after item-add: set it last, verify.
    ops.set(itemId, statusOption);
    ops.settle();
    ops.ensureStatus(issue.number, issue.url, statusOption);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    const what = existing ? `#${issue.number} reused` : `#${issue.number} created`;
    const where = itemId === null ? "not on board" : "on board, fields not set";
    throw new Refusal(
      `${what}, ${where}:\n${error.message}`,
      `${error.next}; then run the same new command again (it reuses #${issue.number}), or add it by hand: \`${ops.itemAddCommand(issue.url)}\``,
    );
  }
  return issue.number;
}

/** The ticket file of `new`: `{ title, body }`; a Ready ticket must pass the ticket lint. */
function readTicketFile(path, status) {
  const file = resolve(process.cwd(), path);
  if (!existsSync(file)) throw new UsageError(`ticket file not found: ${path}`);
  const ticket = parseTicketFile(readFileSync(file, "utf8"));
  if (!ticket) {
    throw new Refusal(
      `${path} does not start with a "# <title>" line`,
      "put the issue title on the first line as a level-1 heading",
    );
  }
  const errors = status === "Ready" ? lintTicketBody(ticket.body) : [];
  if (errors.length) {
    throw new Refusal(
      `${path} is not agent-ready:\n${errors.map((e) => `  - ${e}`).join("\n")}`,
      "fix the file following .github/ISSUE_TEMPLATE/ticket.md, or file it with --status Backlog",
    );
  }
  return ticket;
}

/** The tracker values `new` writes; unknown names refuse before anything is created. */
function newOptions(tracker, status, flags) {
  const statusOption = tracker.option("Status", status);
  if (!NEW_STATUSES.includes(status)) {
    throw new Refusal(
      `new files tickets as Backlog or Ready, not "${status}"`,
      "use --status Backlog or --status Ready",
    );
  }
  const fieldOptions = [];
  if (flags.priority !== undefined) fieldOptions.push(tracker.option("Priority", flags.priority));
  if (flags.size !== undefined) fieldOptions.push(tracker.option("Size", flags.size));
  return { statusOption, fieldOptions };
}

/** `{ number, url }` of the issue URL in `text` (gh's output); refuses without one. */
function issueUrl(text, repo) {
  const match = /(https:\/\/\S+\/issues\/(\d+))/.exec(text);
  if (!match) {
    throw new Refusal(
      `gh issue create printed no issue URL:\n${tail(text, 20)}`,
      `find the issue with gh issue list -R ${repo}, then add it to the tracker`,
    );
  }
  return { number: Number(match[2]), url: match[1] };
}

/** `gh issue create` of the ticket, with the milestone and labels of the flags. */
function createIssue(repo, ticket, flags) {
  const extra = [
    ...(flags.milestone === undefined ? [] : ["--milestone", flags.milestone]),
    ...(flags.label === undefined ? [] : ["--label", flags.label]),
  ];
  const create = (bodyFile) =>
    ghOk([
      "issue",
      "create",
      "-R",
      repo,
      "--title",
      ticket.title,
      "--body-file",
      bodyFile,
      ...extra,
    ]);
  return issueUrl(withTempFile(ticket.body, create), repo);
}

/** The `ops` of `newTicket` on GitHub and `tracker`. */
function newOps(tracker, ticket, flags) {
  const repo = tracker.repo;
  const issueOf = (url) => issueUrl(url, repo);
  const list = ["issue", "list", "-R", repo, "--state", "open", "--json", "number,title,url"];
  return {
    findOpenIssue: (title) =>
      ghJson([...list, "--limit", "1000"]).find((issue) => issue.title === title) ?? null,
    createIssue: () => createIssue(repo, ticket, flags),
    itemStatus: (number) => tracker.item(number)?.status ?? null,
    addItem: (url) => tracker.add(issueOf(url)),
    set: (ref, option) => tracker.set(ref, option),
    settle: () => sleep(tracker.settleMs),
    ensureStatus: (number, url, option) => tracker.ensureStatus(number, url, option),
    itemAddCommand: (url) => tracker.addCommand(issueOf(url)),
    say,
  };
}

function cmdNew(args, ctx) {
  const valueFlags = ["status", "priority", "size", "milestone", "label"];
  const { positional, flags } = parseArgs(args, valueFlags);
  if (positional.length !== 1) throw new UsageError("new takes exactly one ticket file");
  const status = flags.status ?? "Backlog";
  const ticket = readTicketFile(positional[0], status);
  const tracker = trackerFor(ctx.policy);
  const options = newOptions(tracker, status, flags);
  const number = newTicket({ title: ticket.title, ...options }, newOps(tracker, ticket, flags));
  say(`#${number}`);
}

/** `next`'s order: by the tracker's Priority rank (unset last), then by issue number. */
export function priorityOrder(tracker) {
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

/** The items of `items()` in progress other than issue `n`: what `start`'s WIP limit counts. */
export function othersInProgress(items, n) {
  return items.filter((item) => item.status === "In progress" && item.number !== n);
}

/** `next`'s queue: the open Ready issues of `bodies` in `next`'s order, and the tickets in flight. */
function nextQueue(tracker, items, bodies) {
  const ready = readyQueue(tracker, items)
    .filter((candidate) => bodies.has(candidate.number))
    .map((candidate) => bodies.get(candidate.number));
  return { ready, flights: withScopes(inFlightItems(items), bodies) };
}

/** `next` with nothing Ready to start: names the ticket to groom, else refuses. Always throws. */
function refuseNothingReady(repo, tracker, items, cache) {
  const priorities = new Map(items.map((item) => [item.number, item.priority]));
  const grooming = openIssues(repo, "needs-grooming", "number,title,body,labels")
    .filter((issue) => !hasLabel(issue, "needs-human"))
    .map((issue) => ({ ...issue, priority: priorities.get(issue.number) ?? null }))
    .sort(priorityOrder(tracker));
  for (const issue of grooming) {
    if (openBlockers(repo, parseBlockers(issue.body ?? ""), cache).length) continue;
    throw new Refusal(
      "nothing Ready with closed blockers on the board",
      `run the groom-ticket skill on #${issue.number} (${issue.title})`,
    );
  }
  throw new Refusal(
    "nothing Ready and nothing to groom with closed blockers",
    "file new work with node tools/ticket.mjs new <file.md>, or ask the owner for priorities",
  );
}

function cmdNext(args, ctx) {
  const { positional } = parseArgs(args);
  if (positional.length) throw new UsageError("next takes no arguments");
  const policy = ctx.policy;
  const repo = policy.board.repo;
  const tracker = trackerFor(policy);
  const cache = new Map();
  let items = [];
  const choice = nextChoice({
    red: openIssues(repo, "main-red", RED_FIELDS).find(trustedMainRed) ?? null,
    queue: () => {
      items = tracker.items();
      return nextQueue(tracker, items, openIssueBodies(repo));
    },
    blocked: (issue) => openBlockers(repo, parseBlockers(issue.body ?? ""), cache).length > 0,
    prUrl: ticketPrUrls(policy),
    repo,
  });
  for (const line of choice.lines) say(line);
  if (choice.pick !== null) {
    const { number, title } = choice.pick;
    say(`#${number} ${title}`);
    say(`${choice.red ? "main is red; start" : "start"}: node tools/ticket.mjs start ${number}`);
    return;
  }
  if (choice.skipped.length > 0) {
    const refusal = nextOverlapRefusal(choice.skipped);
    throw new Refusal(refusal.cause, refusal.next);
  }
  refuseNothingReady(repo, tracker, items, cache);
}

/**
 * Checks out the ticket's branch: an existing local one, else a remote one, else a new one from
 * origin/main. Returns `{ name, resumed }`; `resumed` is true for an existing branch.
 */
function checkoutBranch(policy, n, title) {
  const prefix = `${policy.branchPrefix}${n}-`;
  const refs = (pattern) =>
    gitOk(["for-each-ref", "--format=%(refname:short)", pattern])
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  const local = refs(`refs/heads/${prefix}*`);
  if (local.length) {
    gitOk(["checkout", local[0]]);
    return { name: local[0], resumed: true };
  }
  const remote = refs(`refs/remotes/origin/${prefix}*`);
  if (remote.length) {
    const name = remote[0].replace(/^origin\//, "");
    gitOk(["checkout", "-b", name, "--track", remote[0]]);
    return { name, resumed: true };
  }
  const name = `${prefix}${slug(title)}`;
  gitOk(["checkout", "--no-track", "-b", name, "origin/main"]);
  return { name, resumed: false };
}

/** Commits on HEAD that origin/main lacks, newest first, as `<short sha> <subject>`. */
function commitsNotOnMain() {
  return gitOk(["log", "--no-color", "--format=%h %s", "origin/main..HEAD"])
    .split("\n")
    .filter((line) => line !== "");
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

/** The issue's normalised proof criteria and their hash; refuses when the section is missing. */
function liveCriteria(n, body) {
  try {
    const text = normaliseCriteria(body);
    return { text, hash: textHash(text) };
  } catch (error) {
    throw new Refusal(
      `#${n}: ${error.message}`,
      `add "- [ ] **P1** <behavior>" lines under "## Proof criteria" with gh issue edit ${n}`,
    );
  }
}

/** The validated `criteria.json` of #n under `root` (null: none); refuses when it is invalid. */
function frozenCriteria(n, root = ROOT) {
  const { criteria, errors } = readCriteria(root, n);
  if (errors.length) {
    const file = criteriaPath(n);
    throw new Refusal(
      `the frozen proof criteria of #${n} are invalid:\n${errors.map((e) => `  ${e}`).join("\n")}`,
      `restore ${file} from git history (git log -p -- ${file}); record a change of the criteria with ship --criteria-changed "<reason>", never by editing the file`,
    );
  }
  return criteria;
}

/**
 * `start`'s freeze: writes and commits `criteria.json` when the branch has none (and the judge on
 * origin/main knows the file); never overwrites one, and never writes one again after a commit of
 * this branch deleted it. Returns the line `start` prints.
 */
function freezeOnStart(n, body) {
  const file = criteriaPath(n);
  const { criteria: frozen, errors } = readCriteria(ROOT, n);
  if (errors.length) {
    return `warning: ${file} is invalid, so coverage and the gate refuse:\n${errors.map((e) => `  ${e}`).join("\n")}`;
  }
  const live = liveCriteria(n, body);
  if (frozen !== null) {
    const line = `criteria frozen ${frozen.frozenAt}: ${frozen.hash.slice(0, 12)} (${file})`;
    const verdict = criteriaVerdict({ frozen, liveHash: live.hash, issue: n });
    return verdict.ok ? line : `${line}\nwarning: ${verdict.cause}\nnext: ${verdict.next}`;
  }
  const deletedIn = gitOk([
    "log",
    "-1",
    "--format=%h",
    "refs/remotes/origin/main..HEAD",
    "--",
    file,
  ]).trim();
  if (deletedIn !== "") {
    throw new Refusal(
      `${file} was frozen on this branch and deleted in ${deletedIn}; start does not freeze #${n} again`,
      `restore it: git checkout ${deletedIn}^ -- ${file} && git commit -m "chore(evidence): #${n} restore frozen criteria" -- ${file}; record changed criteria with ship --criteria-changed "<reason>"`,
    );
  }
  if (!criteriaRequired(judgeBundleSource())) {
    return `criteria not frozen: the judge on origin/main does not know ${CRITERIA_FILE} yet`;
  }
  const record = freezeCriteria({ issue: n, criteria: live.text, at: today() });
  mkdirSync(join(ROOT, bundleDir(n)), { recursive: true });
  writeFileSync(join(ROOT, file), `${JSON.stringify(record, null, 2)}\n`);
  gitOk(["add", "--", file]);
  gitOk(["commit", "--quiet", "-m", `chore(evidence): #${n} freeze proof criteria`, "--", file]);
  return `criteria frozen now: ${record.hash.slice(0, 12)} (${file}, committed)`;
}

const PICK_ANOTHER = "pick another ticket: node tools/ticket.mjs next";

/** Issue `n` for `start`: open and passing the ticket lint, else a refusal. */
function startableIssue(repo, n) {
  const issue = fetchIssue(repo, n);
  if (issue.state !== "OPEN") {
    throw new Refusal(`#${n} is ${issue.state.toLowerCase()}`, PICK_ANOTHER);
  }
  const errors = lintIssue(repo, issue);
  if (errors.length) {
    throw new Refusal(
      `#${n} fails ticket lint:\n${errors.map((e) => `  - ${e}`).join("\n")}`,
      `fix the body (gh issue edit ${n} -R ${repo} --body-file <file>) or groom it with the groom-ticket skill`,
    );
  }
  return issue;
}

/** `startStatusDecision` for the tracked `status` of `issue`, with its PR when In review. */
function statusDecision(policy, issue, status, mainRed) {
  let pr = null;
  if (status === "In review") {
    const open = ticketPr(policy, issue.number);
    pr = open && { ...open, checks: checkBuckets(policy.board.repo, open.number, true) };
  }
  const decision = startStatusDecision({ status, pr, mainRed });
  if (!decision.start) {
    const next =
      status === "Backlog"
        ? `groom it with the groom-ticket skill, or ${PICK_ANOTHER}`
        : PICK_ANOTHER;
    throw new Refusal(`#${issue.number}: ${decision.cause}`, next);
  }
  return { decision, pr };
}

/**
 * The tracker's side of `start`: the issue's item (null when untracked; only a CI-filed main-red
 * issue may start so), its status decision, and the WIP limit. Returns
 * `{ item, items, status, mainRed, decision, pr }` (`items`: every tracker item).
 */
function trackedStart(policy, tracker, issue) {
  const n = issue.number;
  // main-red issues are filed by CI: they may lack a tracker item or a status. A label set by
  // anyone else makes an ordinary ticket.
  const mainRed = trustedMainRed(issue);
  const items = tracker.items();
  const item = items.find((candidate) => candidate.number === n) ?? null;
  if (!item && !mainRed) {
    throw new Refusal(
      `#${n} is not on ${tracker.where}`,
      `add it as Ready (${tracker.addCommand(issue)}), or ${PICK_ANOTHER}`,
    );
  }
  const status = item?.status ?? null;
  const started = statusDecision(policy, issue, status, mainRed);
  const others = othersInProgress(items, n);
  if (others.length + 1 > policy.wip.maxInProgress) {
    throw new Refusal(
      `WIP limit ${policy.wip.maxInProgress} reached: ${others.map((o) => `#${o.number}`).join(", ")} in progress`,
      'finish it on its branch with node tools/ticket.mjs ship, or park it with node tools/ticket.mjs block <N> "<question>"',
    );
  }
  return { item, items, status, mainRed, ...started };
}

/**
 * `start`'s overlap check (#160), before any state changes: on a Ready ticket that is no trusted
 * main-red issue, refuses when `issue`'s Scope overlaps a ticket in flight (`started`: from
 * `trackedStart`), unless `reason` is given. Returns the issue comment to post (null: none).
 */
function refuseOverlap(policy, issue, started, reason) {
  if (!checksOverlap(started)) return null;
  const others = inFlightItems(started.items, issue.number);
  if (others.length === 0) return null;
  const repo = policy.board.repo;
  const flights = withScopes(others, openIssueBodies(repo));
  const verdict = startOverlap({ issue, flights, reason, prUrl: ticketPrUrls(policy), repo });
  for (const line of verdict.warnings) say(line);
  if (verdict.refusal) throw new Refusal(verdict.refusal.cause, verdict.refusal.next);
  return verdict.comment;
}

/** Posts `text` as a comment on issue `n` of `repo`. */
function postComment(repo, n, text) {
  withTempFile(text, (bodyFile) =>
    ghOk(["issue", "comment", String(n), "-R", repo, "--body-file", bodyFile]),
  );
}

/**
 * `start`'s refusals outside the tracker: a red main, open blockers, and (`clean`) a dirty working
 * tree. `start --worktree` passes `clean: false`: the tree it works in is the new one.
 */
function refuseOtherWork(repo, issue, { clean = true } = {}) {
  const red = openIssues(repo, "main-red", RED_FIELDS)
    .filter(trustedMainRed)
    .filter((r) => r.number !== issue.number);
  if (red.length) {
    throw new Refusal(
      `main is red (#${red[0].number} ${red[0].title})`,
      `fix main first: node tools/ticket.mjs start ${red[0].number}`,
    );
  }
  const blockers = openBlockers(repo, parseBlockers(issue.body ?? ""));
  if (blockers.length) {
    throw new Refusal(
      `#${issue.number} is blocked by open ${blockers.map((b) => `#${b}`).join(", ")}`,
      `finish the blockers first, or ${PICK_ANOTHER}`,
    );
  }
  if (clean && gitOk(["status", "--porcelain"]).trim()) {
    throw new Refusal(
      "working tree is not clean",
      "commit or stash your changes, then start again",
    );
  }
}

/** What `start` prints once the branch is checked out: freeze, ticket, related tickets. */
function printStarted(tracker, issue, branch, resumed) {
  say(`branch: ${branch}`);
  if (resumed) say(resumeNotice(branch, commitsNotOnMain()));
  say(freezeOnStart(issue.number, issue.body ?? ""));
  say("");
  say(`# ${issue.title}`);
  say("");
  say((issue.body ?? "").trim());
  const related = relatedStatusLines(fetchRelated(tracker, parseRelated(issue.body ?? "")));
  if (related.length) {
    say("");
    say(related.join("\n"));
  }
}

const FETCH_HINT = "check the network and `git remote -v`, then start again";
const RETRY_WORKTREE = "fix the cause shown above, then run start --worktree again";

/** `start --worktree` step 4: the worktree's own dependencies; pnpm's output only on failure. */
function installIn(dir) {
  const args = ["install", "--frozen-lockfile", "--prefer-offline"];
  say(`start: pnpm ${args.join(" ")} in ${dir}`);
  const result = run("pnpm", args, { cwd: dir });
  if (result.code !== 0) {
    throw new Refusal(
      `pnpm install in ${dir} exited ${result.code}:\n${tail(result.out, 20)}`,
      RETRY_WORKTREE,
    );
  }
}

/** `start --worktree` step 5: the worktree's own `start <n>`, run there, its output shown. */
function startIn(dir, n, reason) {
  const args = [join(dir, "tools", "ticket.mjs"), ...worktreeStartArgs(n, reason)];
  const result = run(process.execPath, args, { cwd: dir });
  process.stdout.write(result.out);
  if (result.code !== 0) {
    throw new Refusal(
      `node tools/ticket.mjs start ${n} in ${dir} exited ${result.code}`,
      RETRY_WORKTREE,
    );
  }
}

/**
 * `start <n> --worktree`: ticket `n` in its own linked worktree beside the main checkout (the
 * first of `list`), added or resumed, with its dependencies and its own `start` (which gets
 * `reason`, the `--allow-overlap` text, and posts its comment); prints the worktree and the line
 * that starts a session there.
 */
function startInWorktree(ctx, n, list, reason) {
  const policy = ctx.policy;
  const repo = policy.board.repo;
  const dir = realDir(worktreeDir(list[0].path, n));
  const prefix = policy.branchPrefix;
  const plan = worktreePlan({ list, prefix, n, dir, dirExists: existsSync(dir) });
  if (plan.refusal) throw new Refusal(plan.refusal.cause, plan.refusal.next);
  announceIdentity("start", ctx.identity, say);
  const issue = startableIssue(repo, n);
  const started = trackedStart(policy, trackerFor(policy), issue);
  refuseOtherWork(repo, issue, { clean: false });
  refuseOverlap(policy, issue, started, reason);
  gitOk(["fetch", "--prune", "origin"], FETCH_HINT);
  say(`start: ${plan.create ? "adding" : "resuming"} the worktree ${dir}`);
  startWorktree(plan, {
    add: (path) => gitOk(["worktree", "add", "--detach", path, BASE_REF]),
    install: installIn,
    start: (path) => startIn(path, n, reason),
    remove: (path) => run("git", ["worktree", "remove", path]),
  });
  say(`worktree: ${dir}`);
  say(sessionLine(dir, ctx.identity.kind));
}

/** start's arguments: `{ n, worktree, reason }`, `reason` the `--allow-overlap` text or undefined. */
function startArgs(args) {
  const { positional, flags } = parseArgs(args, ["allow-overlap"], ["worktree"]);
  if (positional.length !== 1) throw new UsageError("start takes exactly one issue number");
  // One line: the comment's second line carries it, and ship's owner to-do reads that line.
  const reason = flags["allow-overlap"]?.replace(/\s+/g, " ").trim();
  if (reason === "") throw new UsageError("--allow-overlap needs a value");
  return { n: issueNumber(positional[0]), worktree: flags.worktree === true, reason };
}

function cmdStart(args, ctx) {
  const { n, worktree, reason } = startArgs(args);
  const policy = ctx.policy;
  // First, offline and before the identity mints: a branch checked out in another worktree cannot
  // be checked out here.
  const list = worktrees();
  if (worktree) {
    startInWorktree(ctx, n, list, reason);
    return;
  }
  const held = startHolderRefusal({ list, prefix: policy.branchPrefix, n, current: toplevel() });
  if (held !== null) throw new Refusal(held.cause, held.next);
  const repo = policy.board.repo;
  announceIdentity("start", ctx.identity, say);
  const issue = startableIssue(repo, n);
  const tracker = trackerFor(policy);
  const started = trackedStart(policy, tracker, issue);
  refuseOtherWork(repo, issue);
  const comment = refuseOverlap(policy, issue, started, reason);

  const inProgress = tracker.option("Status", "In progress");
  gitOk(["fetch", "--prune", "origin"], FETCH_HINT);
  const { name: branch, resumed } = checkoutBranch(policy, n, issue.title);
  // Resuming a red or pending PR: nothing may merge while the work continues.
  if (started.decision.disarm) disarmAutoMerge(repo, started.pr.number);
  // Before the status: a failure in between leaves a Ready ticket, whose rerun checks again.
  if (comment !== null) {
    postComment(repo, n, comment);
    say(comment);
  }
  if (started.decision.setStatus) tracker.set(started.item?.ref ?? tracker.add(issue), inProgress);
  rmSync(markerPath(n), { force: true });
  printStarted(tracker, issue, branch, resumed);
}

function evidenceIds(n, root = ROOT) {
  const { bundle, errors } = readBundle(root, n);
  if (errors.length) {
    throw new Refusal(
      `the evidence bundle of #${n} is invalid:\n${errors.map((e) => `  ${e}`).join("\n")}`,
      'fix or remove the named entries, then re-capture: node tools/evidence.mjs run <P-id> "<claim>" -- <command>',
    );
  }
  return bundle === null ? [] : bundle.runs.map((r) => r.id);
}

function missingProofs(n, body, root = ROOT) {
  const ids = proofIds(body);
  if (ids.length === 0) {
    throw new Refusal(
      `#${n} has no proof criteria`,
      `add "- [ ] **P1** <behavior>" lines under "## Proof criteria" with gh issue edit ${n}`,
    );
  }
  const captured = new Set(evidenceIds(n, root));
  return { ids, missing: ids.filter((id) => !captured.has(id)) };
}

/**
 * Coverage: every proof id of #n has a run in the bundle under `root`, and the issue's criteria
 * are the frozen ones (or a recorded change of them). Returns the ids and the criteria line.
 */
function requireCoverage(n, body, root = ROOT) {
  const { ids, missing } = missingProofs(n, body, root);
  if (missing.length) {
    throw new Refusal(
      `no evidence for ${missing.join(", ")} of #${n}`,
      'capture each: node tools/evidence.mjs run <P-id> "<claim>" -- <command>',
    );
  }
  const frozen = frozenCriteria(n, root);
  if (frozen === null && !criteriaRequired(judgeBundleSource())) {
    return { ids, criteria: `not frozen; the judge on origin/main does not know ${CRITERIA_FILE}` };
  }
  const verdict = criteriaVerdict({ frozen, liveHash: liveCriteria(n, body).hash, issue: n });
  if (!verdict.ok) throw new Refusal(verdict.cause, verdict.next);
  const criteria =
    verdict.reason === null
      ? "the ones frozen at start"
      : `changed after start: ${verdict.reason.replace(/\s*\n\s*/g, " ")}`;
  return { ids, criteria };
}

/**
 * `coverage [--root <dir>]`: every proof id of the branch's issue has a run in the evidence bundle
 * of the checkout at `--root` (default: this one), and the issue's proof criteria are the ones
 * frozen in its `criteria.json` (or the last change recorded there). Branch, bundle and criteria
 * come from that tree, read as data; the policy (which repo's issue defines the proof ids) comes
 * from this checkout, so in CI the default branch's tools and policy judge the PR.
 */
function cmdCoverage(args, ctx) {
  const { positional, flags } = parseArgs(args, ["root"]);
  if (positional.length) throw new UsageError("coverage takes no arguments besides --root <dir>");
  const root = flags.root === undefined ? ROOT : resolve(process.cwd(), flags.root);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new Refusal(`--root ${flags.root}: ${root} is not a directory`, "pass a checkout");
  }
  const prefix = ctx.policy.branchPrefix;
  const n = issueFromBranch(currentBranch(root), prefix);
  if (n === null) {
    say(`coverage: not an ${branchPattern(prefix)} branch, nothing to check`);
    return;
  }
  const { ids, criteria } = requireCoverage(
    n,
    fetchIssue(ctx.policy.board.repo, n).body ?? "",
    root,
  );
  say(`coverage: ${ids.join(", ")} captured for #${n}`);
  say(`coverage: proof criteria are ${criteria}`);
}

/** Names and logs of the checks that are neither green nor pending (required ones only with `required`). */
function failedCheckLogs(repo, pr, required = false) {
  const args = ["pr", "checks", String(pr), "-R", repo, "--json", "name,bucket,link"];
  const result = gh(required ? [...args, "--required"] : args);
  let checks;
  try {
    checks = JSON.parse(result.stdout);
  } catch {
    return `could not list checks:\n${tail(result.out, 20)}`;
  }
  const failed = checks.filter((c) => c.bucket !== "pending" && !CHECKS_GREEN.includes(c.bucket));
  const links = failed.map((c) => /\/actions\/runs\/(\d+)/.exec(c.link ?? "")?.[1]);
  const runIds = [...new Set(links.filter(Boolean))];
  const parts = [
    `failed checks: ${failed.map((c) => `${c.name} (${c.bucket})`).join(", ") || "(none listed)"}`,
  ];
  for (const runId of runIds) {
    const log = gh(["run", "view", runId, "-R", repo, "--log-failed"]);
    parts.push(
      `--- run ${runId} (last ${FAILED_LOG_LINES} lines) ---`,
      tail(log.out, FAILED_LOG_LINES),
    );
  }
  return parts.join("\n");
}

/** Waits until GitHub reports `sha` as the PR head, so checks of an older push are never read. */
function waitForHead(repo, pr, sha) {
  const deadline = Date.now() + HEAD_WAIT_MS;
  for (;;) {
    const view = ghJson(["pr", "view", String(pr), "-R", repo, "--json", "headRefOid"]);
    if (view.headRefOid === sha) return;
    if (Date.now() > deadline) {
      throw new Refusal(
        `PR #${pr} head is ${String(view.headRefOid).slice(0, 7)}, not the pushed ${sha.slice(0, 7)}, after ${HEAD_WAIT_MS / 1000} s`,
        `inspect gh pr view ${pr} -R ${repo}, then ship again`,
      );
    }
    sleep(5000);
  }
}

/**
 * Waits for the checks on the PR head `sha` (only the required ones with `required`) and returns
 * once all are green. GitHub may start the workflows minutes after a push: while no check is
 * reported, `checkStartDecision` decides to wait (with a progress line per minute) or refuse.
 * `gh pr checks --watch` also ends on cancelled checks, so its exit 0 is confirmed against the
 * buckets; a cancelled check gets a grace period for a superseding run.
 */
function waitForChecks(repo, pr, sha, required) {
  waitForHead(repo, pr, sha);
  const started = Date.now();
  // The pending budget of watchVerdict starts when the first check appeared, not with the wait.
  let watchStarted = null;
  let cancelledSince = null;
  let printed = 0;
  for (;;) {
    // Each watch refresh is a GraphQL request; poll every 20 s instead of gh's default 10 s.
    const watch = [
      "--watch",
      "--fail-fast",
      "--interval",
      "20",
      ...(required ? ["--required"] : []),
    ];
    const called = Date.now();
    const result = gh(["pr", "checks", String(pr), "-R", repo, ...watch], {
      timeout: MERGE_TIMEOUT_MS,
    });
    const noChecks = result.code !== 0 && /no (required )?checks reported/i.test(result.out);
    const start = checkStartDecision({
      elapsedMs: Date.now() - started,
      seen: !noChecks,
      printed,
      pr,
      required,
    });
    if (start.action === "refuse") throw new Refusal(start.cause, start.next);
    if (start.action === "wait") {
      if (start.progress !== null) say(start.progress);
      printed = start.printed;
      sleep(CHECK_START_POLL_MS);
      continue;
    }
    watchStarted ??= called;
    if (result.code === 0) {
      const state = checksState(checkBuckets(repo, pr, required));
      cancelledSince = state === "cancel" ? (cancelledSince ?? Date.now()) : null;
      const verdict = watchVerdict(state, {
        sinceStart: Date.now() - watchStarted,
        sinceCancel: cancelledSince === null ? 0 : Date.now() - cancelledSince,
      });
      if (verdict === "green") return;
      if (verdict === "wait") {
        sleep(10_000);
        continue;
      }
      say(tail(result.out, 20));
      say(failedCheckLogs(repo, pr, required));
      throw new Refusal(
        `the ${required ? "required " : ""}checks ended ${state}, not green (log above)`,
        "re-run or fix the named checks on this branch, commit if needed, then ship again",
      );
    }
    if (result.code === 124) {
      throw new Refusal(
        "checks did not finish within 15 min",
        `inspect gh pr checks ${pr} -R ${repo}, then ship again`,
      );
    }
    say(tail(result.out, 20));
    say(failedCheckLogs(repo, pr, required));
    throw new Refusal(
      `a ${required ? "required " : ""}check failed (log above)`,
      "fix the cause on this branch, commit, then ship again",
    );
  }
}

/** The PR's `reviewDecision`, or null when it cannot be read: the line it feeds is a hint only. */
function reviewDecision(repo, pr) {
  const view = gh(["pr", "view", String(pr), "-R", repo, "--json", "reviewDecision"]);
  if (view.code !== 0) return null;
  try {
    return JSON.parse(view.stdout).reviewDecision ?? null;
  } catch {
    return null;
  }
}

/** Paths with uncommitted changes (tracked or untracked) outside `exceptDir`. */
function dirtyOutside(exceptDir) {
  const porcelain = gitOk(["status", "--porcelain=v1", "-z", "-uall"]);
  return parsePorcelainZ(porcelain).filter((path) => !path.startsWith(exceptDir));
}

/**
 * Step 10 of ship, ticket Done. In the main checkout: back on an up-to-date main, ticket branch
 * deleted. In a linked worktree (`finishPlan`): `main` stays where the main checkout has it, and the
 * worktree and its branch are removed through the main checkout as the very last step, since
 * every later git or gh call would run in the removed directory.
 */
function finishMerged({ board, n, issueUrl, branch, prUrl, done }) {
  const plan = finishPlan({ linked: inLinkedWorktree(), merged: true });
  if (plan.checkoutMain) gitOk(["checkout", "main"]);
  if (plan.pullMain) gitOk(["pull", "--ff-only", "origin", "main"]);
  if (plan.deleteBranch) git(["branch", "-D", branch]);
  const place = plan.removeWorktree ? { main: worktrees()[0].path, dir: toplevel(), branch } : null;
  board.ensureStatus(n, issueUrl, done);
  say(`merged: ${prUrl}`);
  if (place === null) return;
  const gitIn = (args, cwd) => run("git", args, { cwd });
  for (const line of removeTicketWorktree(place, gitIn)) say(line);
}

/** The policy on origin/main: its `protectedPaths` hold even when the PR edits the policy. */
function basePolicy() {
  const ref = `origin/main:${POLICY_FILE}`;
  const next = `fix ${POLICY_FILE} on main (a human-merged PR), then ship again`;
  const shown = git(["show", ref]);
  if (shown.code !== 0) throw new Refusal(`cannot read ${ref}:\n${tail(shown.out, 20)}`, next);
  try {
    return validatePolicy(JSON.parse(shown.stdout));
  } catch (error) {
    throw new Refusal(`${ref}: ${error.message}`, next);
  }
}

/** Conclusion of the `protected-paths` check on `sha` (`protectedCheckConclusion`), once known. */
function waitForProtectedCheck(repo, sha) {
  const deadline = Date.now() + MERGE_TIMEOUT_MS;
  const runsPath = `repos/${repo}/commits/${sha}/check-runs?check_name=${PROTECTED_CHECK}`;
  const jq = "[.check_runs[] | {id, status, conclusion}]";
  for (;;) {
    const conclusion = protectedCheckConclusion(ghJson(["api", runsPath, "--jq", jq]));
    if (conclusion !== null) return conclusion;
    if (Date.now() > deadline) {
      throw new Refusal(
        `check ${PROTECTED_CHECK} did not complete on ${sha.slice(0, 7)} within 15 min (cancelled runs are skipped)`,
        `inspect the Actions tab (workflow ${PROTECTED_CHECK}), then ship again`,
      );
    }
    sleep(10_000);
  }
}

/**
 * The live ruleset of `main` against `.github/ruleset-main.json` on origin/main (never the branch's
 * copy; spelled as a full ref, so a tag named `origin/main` cannot stand in), as `shipPlan`'s
 * `ruleset` input with a `note`. REST only, with the caller's token; whether the rulesets' bypass
 * actors are read depends on the identity `kind` (`rulesetVerdict`). Any failure is an `error`,
 * so the plan takes the human path.
 */
function rulesetCheck(repo, kind) {
  const ref = `${BASE_REF}:${EXPECTED_RULESET_FILE}`;
  try {
    const expected = expectedRulesetFromText(gitOk(["show", ref]), ref);
    const read = (options) => readLiveRuleset(repo, expected.branch, options);
    return rulesetVerdict({ kind, expected, read });
  } catch (error) {
    return { problems: [], error: tail(error.message, 1), note: null };
  }
}

/**
 * The plan once the inputs it waits for are in: the protected-paths check, then the ruleset, read
 * as identity `kind`. A ruleset that sends the PR to a human is named now, before the wait for
 * checks.
 */
function settlePlan(inputs, repo, head, kind) {
  let plan = shipPlan(inputs);
  if (plan.path === "await-check") {
    say(`ship: waiting for the ${PROTECTED_CHECK} check on ${head.slice(0, 7)}`);
    inputs.protectedCheck = waitForProtectedCheck(repo, head);
    plan = shipPlan(inputs);
  }
  if (plan.path === "read-ruleset") {
    say(`ship: checking the ruleset on main against ${EXPECTED_RULESET_FILE}`);
    inputs.ruleset = rulesetCheck(repo, kind);
    if (inputs.ruleset.note !== null) say(`ship: ${inputs.ruleset.note}`);
    plan = shipPlan(inputs);
    say(`ship: ${plan.reason ?? "ruleset as expected"}`);
  }
  return plan;
}

/** The summary of #n for the PR body (`summaryDecision`); refuses when it is missing or invalid. */
function shipSummary(n) {
  const decision = summaryDecision({
    issue: n,
    read: readSummary(ROOT, n),
    judgeKnows: judgeKnowsSummary(judgeBundleSource()),
    changed: changedFiles(),
  });
  if (decision.refuse) throw new Refusal(decision.cause, decision.next);
  return decision;
}

/** The PR's evidence: the markdown of `evidence.mjs summary`, the run count, the failing ids. */
function shipEvidence(n) {
  const summary = run("node", ["tools/evidence.mjs", "summary"]);
  if (summary.code !== 0) {
    throw new Refusal(
      `evidence summary failed:\n${tail(summary.out, 20)}`,
      "fix the evidence bundle, then ship again",
    );
  }
  const runs = readBundle(ROOT, n).bundle?.runs ?? [];
  const failed = runs
    .filter((r) => runFailure(r, readFileSync(join(ROOT, r.transcript), "utf8")) !== null)
    .map((r) => r.id);
  return { summary: summary.stdout, total: runs.length, failed };
}

/** Runs the whole gate and prints its report; refuses when it is red. */
function runGate() {
  const gate = run("node", ["tools/gate/run.mjs"]);
  process.stdout.write(gate.out);
  if (gate.code !== 0) {
    throw new Refusal(
      "gate is red",
      "fix each failing check at its cause (the report names the fix), commit, then ship again",
    );
  }
}

/**
 * `ship --criteria-changed "<reason>"`: appends the issue's current criteria to `criteria.json`
 * with `reason`, before the evidence commit carries it; records nothing when they already match.
 */
function recordChange(n, body, reason) {
  const frozen = frozenCriteria(n);
  if (frozen === null) {
    if (!criteriaRequired(judgeBundleSource())) {
      throw new Refusal(
        `--criteria-changed: the criteria of #${n} are not frozen, so there is nothing to record`,
        "ship again without --criteria-changed",
      );
    }
    const { cause, next } = criteriaVerdict({ frozen, liveHash: "", issue: n });
    throw new Refusal(cause, next);
  }
  const updated = recordCriteriaChange(frozen, {
    liveHash: liveCriteria(n, body).hash,
    reason,
    at: today(),
  });
  if (updated === null) {
    say("ship: the proof criteria pass as they are; --criteria-changed records nothing");
    return;
  }
  writeFileSync(join(ROOT, criteriaPath(n)), `${JSON.stringify(updated, null, 2)}\n`);
  say(`ship: criteria change recorded in ${criteriaPath(n)}: ${reason}`);
}

/** ship's arguments: the `--criteria-changed` reason, trimmed, or undefined. */
function shipArgs(args) {
  const { positional, flags } = parseArgs(args, ["criteria-changed"]);
  if (positional.length) {
    throw new UsageError('ship takes no arguments besides --criteria-changed "<reason>"');
  }
  const criteriaChange = flags["criteria-changed"]?.trim();
  if (criteriaChange === "") throw new UsageError("--criteria-changed needs a reason");
  return criteriaChange;
}

/**
 * (1) agent branch, clean except this ticket's evidence. Returns the state the later steps share:
 * `{ policy, repo, facts, branch, n, earlier, evidenceDir, board, inReview, done, issue }`.
 */
function shipStart(ctx) {
  const policy = ctx.policy;
  const repo = policy.board.repo;
  const facts = announceIdentity("ship", ctx.identity, say);
  const branch = currentBranch();
  const n = issueFromBranch(branch, policy.branchPrefix);
  if (n === null) {
    throw new Refusal(
      `"${branch}" is not an ${branchPattern(policy.branchPrefix)} branch`,
      "start a ticket first: node tools/ticket.mjs start <N>",
    );
  }
  // An open PR from an earlier ship may still hold an auto-merge request: cancel it before
  // anything else is decided, so nothing merges while this ship re-checks the change.
  const earlier = openPr(repo, branch);
  if (earlier) disarmAutoMerge(repo, earlier.number);
  const evidenceDir = bundleDir(n);
  const dirty = dirtyOutside(evidenceDir);
  if (dirty.length) {
    throw new Refusal(
      `uncommitted changes outside ${evidenceDir}:\n${dirty.map((p) => `  ${p}`).join("\n")}`,
      "commit them as small conventional commits (or stash them), then ship again",
    );
  }
  const board = trackerFor(policy);
  const inReview = board.option("Status", "In review");
  const done = board.option("Status", "Done");
  const issue = fetchIssue(repo, n, { comments: true });
  return { policy, repo, facts, branch, n, earlier, evidenceDir, board, inReview, done, issue };
}

/** A closed ticket: resume after a merge whose follow-up (step 10) did not finish, else refuse. */
function resumeAfterMerge(s) {
  const merged = ghJson([
    "pr",
    "list",
    "-R",
    s.repo,
    "--head",
    s.branch,
    "--state",
    "merged",
    "--json",
    "number,url",
    "--limit",
    "1",
  ]);
  if (merged.length) {
    finishMerged({ ...s, issueUrl: s.issue.url, prUrl: merged[0].url });
    return;
  }
  throw new Refusal(
    `#${s.n} is ${s.issue.state.toLowerCase()}`,
    "pick the next ticket: node tools/ticket.mjs next",
  );
}

/** The PR title, or a refusal when the ticket has no valid playbook. */
function shipTitle(s) {
  const title = prTitle(s.issue);
  if (title === null) {
    throw new Refusal(
      `#${s.n} has no valid "## Playbook" (${PLAYBOOKS.join(", ")}), so the PR title has no type`,
      `fix the body (gh issue edit ${s.n} -R ${s.repo} --body-file <file>), then ship again`,
    );
  }
  return title;
}

/**
 * (2) up to date with origin/<branch> (GitHub may have updated it: `syncBranch`), then with
 * origin/main
 */
function catchUpWithMain(branch) {
  gitOk(["fetch", "origin"], "check the network and `git remote -v`, then ship again");
  const synced = syncBranch(git, branch);
  if (synced !== null) say(synced);
  if (git(["merge-base", "--is-ancestor", "origin/main", "HEAD"]).code !== 0) {
    say("ship: merging origin/main");
    const merge = git(["merge", "--no-edit", "origin/main"]);
    if (merge.code !== 0) {
      throw new Refusal(
        `merging origin/main failed:\n${tail(merge.out, 20)}`,
        "resolve the conflicts, commit the merge, then ship again",
      );
    }
  }
}

/** (3) evidence re-run, a criteria change recorded, both committed */
function rerunEvidence(s, criteriaChange) {
  const { n, evidenceDir } = s;
  say("ship: re-running evidence");
  const rerun = run("node", ["tools/evidence.mjs", "rerun"]);
  process.stdout.write(rerun.out);
  if (rerun.code !== 0) {
    throw new Refusal(
      "evidence re-run failed",
      'fix the cause, re-capture with node tools/evidence.mjs run <P-id> "<claim>" -- <command>, commit, then ship again',
    );
  }
  if (criteriaChange !== undefined) recordChange(n, s.issue.body ?? "", criteriaChange);
  if (gitOk(["status", "--porcelain", "-uall", "--", evidenceDir]).trim()) {
    gitOk(["add", "-A", "--", evidenceDir]);
    gitOk(["commit", "-m", `chore(evidence): #${n}`, "--", evidenceDir]);
  }
  const leftovers = dirtyOutside(evidenceDir);
  if (leftovers.length) {
    throw new Refusal(
      `proof commands left changes in the working tree:\n${leftovers.map((p) => `  ${p}`).join("\n")}`,
      "proof commands must not modify the repo; run them against temp copies, restore these files, then ship again",
    );
  }
}

/**
 * (4) coverage, then the gate: here, or in the pre-push hook when the push runs it anyway; and the
 * review record. Returns `{ head, runsGate, changed, review }`.
 */
function gateBeforePush(s) {
  const { n, branch } = s;
  requireCoverage(n, s.issue.body ?? "");
  const head = gitOk(["rev-parse", "HEAD"]).trim();
  const remote = git(["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`]);
  const runsGate = shipRunsGate({
    root: ROOT,
    hooksPath: git(["config", "core.hooksPath"]).stdout.trim(),
    hookExecutable: isExecutable(join(ROOT, PRE_PUSH_HOOK)),
    publishes: remote.code !== 0 || remote.stdout.trim() !== head,
  });
  if (runsGate) {
    say("ship: running the gate");
    runGate();
  } else {
    say("ship: gate runs in the pre-push hook");
  }
  // The review shown on the PR: required for code changes (the gate checked it), validated when
  // present on a Markdown-only diff, and settled before anything leaves this machine.
  const changed = changedFiles(BASE_REF);
  const reviewed = reviewedFiles(changed);
  const { review, errors: reviewErrors } = prReview({
    read: readReview(ROOT, n),
    required: reviewRequired(reviewed),
    issue: n,
    currentHash: changedHash(ROOT, reviewed),
  });
  if (reviewErrors.length) {
    throw new Refusal(
      `review record is invalid:\n${reviewErrors.join("\n")}`,
      `${REVIEW_HINT}, commit, then ship again`,
    );
  }
  return { head, runsGate, changed, review };
}

/** (5) push */
function pushBranch({ branch, runsGate }) {
  const push = git(["push", "-u", "origin", "HEAD"]);
  if (push.code !== 0) {
    // The hook's gate report is the cause: show it whole, as ship's own gate run would.
    throw new Refusal(
      `git push failed:\n${runsGate ? tail(push.out, 40) : push.out.trimEnd()}`,
      "fix the cause shown (the pre-push hook runs the gate), then ship again",
    );
  }
  const hookVerdict = [...push.out.matchAll(/^gate: .*$/gm)].at(-1)?.[0];
  if (hookVerdict) say(hookVerdict);
  say(`ship: pushed ${branch}`);
  if (!runsGate && hookVerdict !== "gate: GREEN") {
    // The skip was a prediction (remote branch not at HEAD); the hook ran no gate after all.
    say("ship: the pre-push hook ran no gate; running it now");
    runGate();
  }
}

/** The login the ambient `gh` acts as (the shared identity), or null when it cannot be read. */
function ambientLogin() {
  const result = gh(["api", "user", "--jq", ".login"]);
  return result.code === 0 ? result.stdout.trim() || null : null;
}

/** The owner's to-do of an `--allow-overlap` start (null: none); reads a login only for one. */
function shipOverlapTodo({ issue, facts, policy }) {
  const comments = issue.comments ?? [];
  if (!comments.some((comment) => (comment.body ?? "").startsWith(OVERLAP_COMMENT))) return null;
  return overlapTodo(comments, overlapAuthors(facts, policy.codeOwner, ambientLogin));
}

/**
 * (6) pull request; protection comes from main's policy and this branch's, never this one alone.
 * A new PR shows the to-dos known now and is edited once the plan settles only if they change;
 * an open one keeps its body until then, so a re-ship edits it (and restarts CI) at most once.
 * Returns `{ parts, inputs, opened, pr }`.
 */
function openShipPr(s) {
  const { n, policy, facts, earlier } = s;
  const hits = shipProtectedHits(s.changed, basePolicy(), policy);
  const frozen = frozenCriteria(n);
  const parts = {
    issue: n,
    summary: s.owned,
    evidence: shipEvidence(n),
    hits,
    review: s.review,
    criteria: criteriaSection(frozen, liveCriteria(n, s.issue.body ?? "").text),
    frozen,
    facts,
    opener: earlier?.author?.login ?? (facts.kind === "app" ? facts.login : null),
    overlap: shipOverlapTodo(s),
    policy,
  };
  const inputs = { hits, autoMerge: policy.autoMerge, protectedCheck: null, armed: false };
  const opened = earlier === null ? shipPrBody(parts, shipPlan(inputs)) : null;
  const pr = opened === null ? earlier : upsertPr(s.repo, s.branch, s.title, opened);
  say(`ship: PR ${pr.url}`);
  return { parts, inputs, opened, pr };
}

/**
 * (8) protected paths, a failed protected-paths check, auto-merge disabled, or a ruleset on main
 * that differs from the expected one: a human merges. A linked worktree stays (`finishPlan`).
 */
function awaitHumanMerge(s, plan) {
  const { n, board, pr } = s;
  const closing = finishPlan({ linked: inLinkedWorktree(), merged: false });
  if (closing.checkoutMain) gitOk(["checkout", "main"]);
  // Built-in project workflows may overwrite Status after PR linking: verify once more.
  sleep(board.settleMs);
  board.ensureStatus(n, s.issue.url, s.inReview);
  const hint = humanMergeHint(reviewDecision(s.repo, pr.number), s.policy.codeOwner);
  say(`awaiting human merge: ${pr.url}`);
  for (const line of plan.reason.split("\n")) say(`  ${line}`);
  if (hint !== null) say(`  ${hint}`);
  if (!closing.keepWorktree) return;
  const place = { main: worktrees()[0].path, dir: toplevel(), branch: s.branch, n };
  for (const line of keptLines(place)) say(line);
}

/** `gate --only evidence,review` in this checkout as `{ green, failed }`; prints the report when red. */
function localChecks() {
  const gate = run("node", ["tools/gate/run.mjs", "--only", "evidence,review"]);
  if (gate.code === 0) return { green: true, failed: [] };
  process.stdout.write(gate.out);
  const red = /^gate: RED \(([^)]*)\)$/m.exec(gate.stdout);
  return { green: false, failed: red ? red[1].split(", ") : ["gate"] };
}

/** The IO `shipWait` runs on for this ship (`tools/ticket/catch-up.mjs`). */
function shipWaitOps(s, plan) {
  const { repo, policy } = s;
  const pr = s.pr.number;
  return {
    git,
    sleep,
    now: Date.now,
    say,
    branchFiles: () => branchFiles(ROOT),
    waitForChecks: (sha) => waitForChecks(repo, pr, sha, plan.wait === "required"),
    staticChecks: localChecks,
    rerunProofs: () => rerunEvidence(s),
    disarm: () => disarmAutoMerge(repo, pr),
    mergeNow: () => mergePr(repo, pr, mergeCallFlags(policy.autoMerge)),
  };
}

/** (7)–(9): settle the plan, arm or disarm, wait for checks; returns "human" or "merged". */
function settleAndWait(s) {
  const { repo, policy, inputs } = s;
  const plan = settlePlan(inputs, repo, s.head, s.facts.kind);
  const settled = shipPrBody(s.parts, plan);
  if (settled !== s.opened) s.pr = upsertPr(repo, s.branch, s.title, settled);
  if (plan.disarm) disarmAutoMerge(repo, s.pr.number);
  if (plan.arm) {
    inputs.armed = true;
    mergePr(repo, s.pr.number, mergeCallFlags(policy.autoMerge));
  }
  const { pr, branch, head } = s;
  const waited = {
    repo,
    pr: pr.number,
    url: pr.url,
    branch,
    head,
    plan,
    mode: policy.autoMerge.mode,
  };
  if (shipWait(waited, shipWaitOps(s, plan)).path === "merged") return "merged";
  awaitHumanMerge(s, plan);
  return "human";
}

/**
 * A refusal after the PR exists: cancel auto-merge and move back to In progress, except after a
 * refused merge call (the PR stays open for a merge, so the ticket stays In review) or a refusal
 * that keeps auto-merge armed (the catch-up limit). Rethrows.
 */
function refuseAfterPr(s, error) {
  const plan = shipPlan({
    ...s.inputs,
    refused: true,
    mergeRefused: error instanceof MergeRefusal,
    keepArmed: error instanceof ArmedRefusal,
  });
  const followUps = [];
  try {
    if (plan.disarm) disarmAutoMerge(s.repo, s.pr.number);
  } catch (disarmError) {
    followUps.push(disarmError.message);
  }
  try {
    s.board.ensureStatus(s.n, s.issue.url, s.board.option("Status", plan.status));
  } catch (statusError) {
    followUps.push(`could not set #${s.n} to ${plan.status}: ${statusError.message}`);
  }
  if (followUps.length) error.message += `\nalso: ${followUps.join("\nalso: ")}`;
  throw error;
}

/** (7) In review; from here on every refusal goes through `refuseAfterPr`. */
function settleShip(s) {
  s.board.ensureStatus(s.n, s.issue.url, s.inReview);
  try {
    return settleAndWait(s);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return refuseAfterPr(s, error);
  }
}

function cmdShip(args, ctx) {
  const criteriaChange = shipArgs(args);
  const s = shipStart(ctx);
  if (s.issue.state !== "OPEN") {
    resumeAfterMerge(s);
    return;
  }
  s.title = shipTitle(s);
  catchUpWithMain(s.branch);
  s.owned = shipSummary(s.n);
  rerunEvidence(s, criteriaChange);
  Object.assign(s, gateBeforePush(s));
  pushBranch(s);
  Object.assign(s, openShipPr(s));
  if (settleShip(s) === "human") return;
  // (10) ticket Done; back on an up-to-date main, or the worktree removed
  finishMerged({ ...s, issueUrl: s.issue.url, prUrl: s.pr.url });
}

/**
 * `block`, safe to re-run: label, status and marker first, the comment last, and no second comment
 * when the issue's last comment already has this text. `ops`: `addLabel()`, `setStatus()`,
 * `writeMarker()`, `lastComment()` → body or null, `postComment(text)`. Returns whether it posted.
 */
export function blockTicket(comment, ops) {
  ops.addLabel();
  ops.setStatus();
  ops.writeMarker();
  if (ops.lastComment()?.trim() === comment.trim()) return false;
  ops.postComment(comment);
  return true;
}

/** `block`'s marker, in the worktree that holds #n's branch (its stop hook reads it), else here. */
function writeBlockedMarker(prefix, n, question) {
  const root = markerRoot(worktrees(), prefix, n, ROOT);
  mkdirSync(join(root, ".trellis", ".cache"), { recursive: true });
  writeFileSync(markerPath(n, root), `${question}\n`);
}

function cmdBlock(args, ctx) {
  const { positional } = parseArgs(args);
  if (positional.length !== 2) throw new UsageError('block takes <N> and "<question>"');
  const n = issueNumber(positional[0]);
  const question = positional[1].trim();
  if (!question) throw new UsageError("question must not be empty");
  const policy = ctx.policy;
  const repo = policy.board.repo;

  const issue = fetchIssue(repo, n);
  const board = trackerFor(policy);
  const backlog = board.option("Status", "Backlog");
  const comment = [
    "**Blocked: needs a human decision.**",
    "",
    question,
    "",
    "Answer here, remove the `needs-human` label, and move the ticket back to Ready.",
    "",
  ].join("\n");
  const posted = blockTicket(comment, {
    addLabel: () => ghOk(["issue", "edit", String(n), "-R", repo, "--add-label", "needs-human"]),
    setStatus: () => board.ensureStatus(n, issue.url, backlog),
    writeMarker: () => writeBlockedMarker(policy.branchPrefix, n, question),
    lastComment: () => {
      const view = ghJson(["issue", "view", String(n), "-R", repo, "--json", "comments"]);
      return (view.comments ?? []).at(-1)?.body ?? null;
    },
    postComment: (text) => postComment(repo, n, text),
  });
  if (!posted) say(`block: #${n} already has this question as its last comment`);
  say(`blocked: #${n} (label needs-human, status Backlog); stop here`);
}

function cmdMigrateLabels(args, ctx) {
  const apply = args.includes("--apply");
  const { positional, flags } = parseArgs(
    args.filter((arg) => arg !== "--apply"),
    ["from"],
  );
  if (positional.length) {
    throw new UsageError("migrate-labels takes only --from <board-export.json> and --apply");
  }
  const from = flags.from === undefined ? undefined : resolve(process.cwd(), flags.from);
  migrateLabels({ policy: ctx.policy, from, apply, say });
}

function readPolicy() {
  try {
    return { policy: loadPolicy() };
  } catch (error) {
    return { error };
  }
}

const COMMANDS = {
  lint: cmdLint,
  new: cmdNew,
  next: cmdNext,
  start: cmdStart,
  coverage: cmdCoverage,
  ship: cmdShip,
  block: cmdBlock,
  "migrate-labels": cmdMigrateLabels,
};

function main(argv) {
  const [name, ...args] = argv;
  const command = Object.hasOwn(COMMANDS, name ?? "") ? COMMANDS[name] : undefined;
  if (!command) {
    process.stderr.write(`${USAGE}\n`);
    return 1;
  }
  let policy;
  let identity;
  const ctx = {
    get policy() {
      if (policy === undefined) {
        const loaded = readPolicy();
        if (loaded.error) throw new Refusal(loaded.error.message, "fix .trellis/policy.json");
        policy = loaded.policy;
      }
      return policy;
    },
    get identity() {
      identity ??= identityOf(ctx.policy, name);
      return identity;
    },
  };
  useActor(() => actorFor(ctx.identity));
  try {
    command(args, ctx);
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`ticket ${name}: ${error.message}\n${USAGE}\n`);
      return 1;
    }
    if (error instanceof Refusal) {
      process.stderr.write(`ticket ${name}: ${error.message}\nnext: ${error.next}\n`);
      return 1;
    }
    throw error;
  }
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
