// `node tools/ticket.mjs keep-current --dry-run [<PR>…]` (#325): which open PRs the code owner
// approved and armed himself, and why every other one is left alone. Without `--dry-run`
// (`tools/ticket/keep-current-run.mjs`, #326) the same selection, read again before every update,
// lets through the PRs that get the one write, `update-branch`; this module makes no write call on
// GitHub and changes no working tree, index or local branch (`git fetch origin` moves
// remote-tracking refs only; the #263 trial merge writes objects only).
//
// The rules are pure (`qualify`, over a PR's data); the command reads that data lazily, so a PR
// that fails an early rule costs no later read, and prints only once every PR was judged: a read
// that fails refuses the whole command.
import { BASE_REF } from "../lib/bundle.mjs";
import { mergeKeepsKey } from "../lib/change-key.mjs";
import { bundlePath, reviewPath } from "../lib/evidence-bundle.mjs";
import { issueFromBranch } from "../lib/git.mjs";
import { RULESET_BRANCH } from "../lib/ruleset.mjs";
import { ROOT } from "../lib/sh.mjs";
import { keyedFiles } from "../lib/source-hash.mjs";
import { announceIdentity } from "./actor.mjs";
import {
  Refusal,
  gh,
  ghJson,
  ghOk,
  git,
  openIssues,
  parseGhJson,
  readLiveRuleset,
  tail,
  trustedMainRed,
} from "./github.mjs";
import { CHECKS_GREEN, catchUpDecision, checksState, fileList, overlapOf } from "./wait.mjs";

export const KEEP_CURRENT_USAGE = "node tools/ticket.mjs keep-current [--dry-run] [<PR>…]";

/** Review states that say nothing about approval: comments, and a review not yet submitted. */
const SILENT_REVIEW_STATES = new Set(["COMMENTED", "PENDING"]);
/** Check buckets that are not red (`checksState` calls every other bucket a failure). */
export const NOT_RED = [...CHECKS_GREEN, "pending", "cancel"];
const NO_CHECKS = /no (required )?checks reported/i;
const VIEW_FIELDS = [
  "number",
  "state",
  "isDraft",
  "baseRefName",
  "headRefName",
  "headRefOid",
  "isCrossRepository",
  "reviewDecision",
  "autoMergeRequest",
  "mergeStateStatus",
].join(",");
/** Open PRs read at most; the command refuses rather than judge a truncated list. */
const PR_LIMIT = 200;
/** GitHub computes `mergeStateStatus` on demand: `UNKNOWN` is read again this often. */
const MERGE_STATE_READS = 5;
const MERGE_STATE_PAUSE_MS = 2000;
const RUN_AGAIN = "nothing was changed; run node tools/ticket.mjs keep-current --dry-run again";
const THREADS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $endCursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $endCursor) {
        nodes { isResolved }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

/**
 * Whether `login` is the code owner's: the whole login, case ignored (GitHub logins are
 * case-insensitive); never a prefix or a part, so `<owner>-bot`, `<owner>[bot]` and `app/<owner>`
 * are other accounts. Pure.
 */
function isCodeOwner(login, codeOwner) {
  if (typeof login !== "string" || typeof codeOwner !== "string") return false;
  return login.toLowerCase() === codeOwner.toLowerCase();
}

/**
 * The code owner's latest review that decides (neither `COMMENTED` nor `PENDING`) in `reviews`
 * (GitHub's order, oldest first: `{ user: { login }, state, commit_id }`), or null. Pure.
 */
function ownerReview(reviews, codeOwner) {
  const decisive = reviews.filter(
    (review) =>
      isCodeOwner(review.user?.login, codeOwner) && !SILENT_REVIEW_STATES.has(review.state),
  );
  return decisive.at(-1) ?? null;
}

/** The issue of a PR's head (`view`) when it is a ticket branch of this repository, else null. */
function ticketIssue(view, prefix) {
  if (view.isCrossRepository !== false) return null;
  return issueFromBranch(view.headRefName, prefix);
}

function openRule({ view }) {
  if (view.state !== "OPEN") return `not open (${view.state})`;
  return view.isDraft === true ? "draft" : null;
}

function baseRule({ view }) {
  if (view.baseRefName === RULESET_BRANCH) return null;
  return `base is ${view.baseRefName}, not ${RULESET_BRANCH}`;
}

function branchRule({ view }, { prefix }) {
  return ticketIssue(view, prefix) === null ? `not a ticket branch (${view.headRefName})` : null;
}

/**
 * GitHub's verdict (`reviewDecision`) and the code owner's own latest review, at the head: an
 * approval GitHub keeps across an update merge moves its `commit_id` to the new head (#211), so
 * one at an older commit is one GitHub did not carry forward.
 */
function approvalRule(pr, { codeOwner }) {
  const { view } = pr;
  const review = view.reviewDecision === "APPROVED" ? ownerReview(pr.reviews, codeOwner) : null;
  if (review?.state === "APPROVED" && review.commit_id === view.headRefOid) return null;
  return `no approval by @${codeOwner} at its head ${String(view.headRefOid).slice(0, 7)}`;
}

function autoMergeRule({ view }, { codeOwner }) {
  const request = view.autoMergeRequest ?? null;
  if (request === null) return "auto-merge not enabled";
  const login = request.enabledBy?.login;
  if (isCodeOwner(login, codeOwner)) return null;
  const by = typeof login === "string" ? `@${login}` : "an unknown login";
  return `auto-merge enabled by ${by}, not @${codeOwner}`;
}

/**
 * What the code owner gave a PR that an update must keep (#326): his approval at its head and his
 * armed auto-merge. Returns null while both hold, else `{ what: "approval" | "auto-merge", reason }`
 * (`reason`: the rule's). `pr` as `qualify` takes it; reads `view` and `reviews` only. Pure.
 */
export function ownerHold(pr, options) {
  const approval = approvalRule(pr, options);
  if (approval !== null) return { what: "approval", reason: approval };
  const armed = autoMergeRule(pr, options);
  return armed === null ? null : { what: "auto-merge", reason: armed };
}

function threadRule(pr, options) {
  if (!options.resolveThreads) return null;
  const open = pr.unresolvedThreads;
  if (open === 0) return null;
  return `${open} unresolved review thread${open === 1 ? "" : "s"}: its agent resolves them`;
}

function checksRule({ checks }) {
  if (checksState(checks.map((check) => check.bucket)) !== "fail") return null;
  const failed = checks.find((check) => !NOT_RED.includes(check.bucket));
  return `required check ${failed.name} failed: its agent re-ships`;
}

function dirtyRule({ mergeState }) {
  return mergeState === "DIRTY" ? "conflicts with main: its agent re-ships" : null;
}

/**
 * The rules in their documented order; the first that returns a reason leaves the PR alone. Each
 * reads only the fields it needs, so a lazy PR (`keepCurrent`) is read no further than that.
 */
const RULES = [
  openRule,
  baseRule,
  branchRule,
  approvalRule,
  autoMergeRule,
  threadRule,
  checksRule,
  dirtyRule,
];

const UP_TO_DATE = {
  qualifies: true,
  action: "wait",
  reason: "up to date: would wait for its merge",
};

/** The verdict on a PR that passed every rule, by its merge state and, when behind, `catchUp`. */
function passVerdict(pr) {
  if (pr.mergeState !== "BEHIND") return { ...UP_TO_DATE };
  const decision = pr.catchUp;
  if (decision.action === "update") {
    return { qualifies: true, action: "update", reason: "behind main: would update" };
  }
  if (decision.action === "merge-here") {
    const files = fileList(decision.overlap);
    const reason = `behind main, and main changed ${files} next to its change: its agent re-ships`;
    return { qualifies: true, action: "agent", reason };
  }
  return { ...UP_TO_DATE };
}

/**
 * Whether keep-current may act on a PR, as `{ qualifies, action, reason }`. `action`: `leave` (a
 * rule failed; `reason` is the first in `RULES` order), `wait` (up to date, or GitHub lags behind
 * main already in its head), `update` (behind; main left the PR's own change as it is) or `agent`
 * (behind; main changed lines next to its change, so only its agent's re-ship keeps proofs and
 * review current). `pr`: `view` (`gh pr view --json` of `VIEW_FIELDS`), `reviews` (`ownerReview`),
 * `unresolvedThreads` (a count), `checks` (required checks, `{ name, bucket }`), `mergeState`
 * (`mergeStateStatus` once GitHub computed it), `catchUp` (`catchUpDecision` of
 * `tools/ticket/wait.mjs` for its head). `options`: `{ codeOwner, prefix, resolveThreads }`.
 * Pure over its inputs.
 */
export function qualify(pr, options) {
  for (const rule of RULES) {
    const reason = rule(pr, options);
    if (reason !== null) return { qualifies: false, action: "leave", reason };
  }
  return passVerdict(pr);
}

/** The output line of one PR: `PR #<n> (#<issue>): <reason>`, the issue only for a ticket branch. */
function prLine(view, prefix, verdict) {
  const issue = ticketIssue(view, prefix);
  return `PR #${view.number}${issue === null ? "" : ` (#${issue})`}: ${verdict.reason}`;
}

/** Whether the live rules of `main` (`GET …/rules/branches/main`) require resolved threads. */
function threadResolutionRequired(rules) {
  return rules.some(
    (rule) =>
      rule.type === "pull_request" && rule.parameters?.required_review_thread_resolution === true,
  );
}

/**
 * The PR numbers to work on (`numbers`: in the given order, each once; empty: all open ones) and
 * whether only to judge them (`dryRun`), from `args`.
 */
export function keepCurrentArgs(args) {
  const numbers = [];
  let dryRun = false;
  for (const arg of args) {
    if (arg === "--dry-run") dryRun = true;
    else if (/^[1-9]\d*$/.test(arg)) {
      if (!numbers.includes(Number(arg))) numbers.push(Number(arg));
    } else throw new Refusal(`unknown argument ${JSON.stringify(arg)}`, KEEP_CURRENT_USAGE);
  }
  return { numbers, dryRun };
}

function gitOut(ops, args) {
  const result = ops.git(args);
  if (result.code !== 0) {
    throw new Refusal(`git ${args.join(" ")} failed:\n${tail(result.out, 20)}`, RUN_AGAIN);
  }
  return result.stdout;
}

function diffFiles(ops, from, to) {
  return gitOut(ops, ["diff", "--name-only", "--no-renames", "-z", from, to])
    .split("\0")
    .filter(Boolean);
}

/** `NOT_JSON` for a blob that is no JSON: unlike `null`, which is JSON. */
const NOT_JSON = Symbol("not JSON");

/**
 * A JSON file of `head`'s tree: its value, `undefined` when it is missing, `NOT_JSON` when it is
 * no JSON (a `SyntaxError`). Any other failure is a bug and passes.
 */
function blobValue(ops, head, path) {
  const result = ops.git(["cat-file", "blob", `${head}:${path}`]);
  if (result.code !== 0) return undefined;
  try {
    return JSON.parse(result.stdout);
  } catch (error) {
    if (error instanceof SyntaxError) return NOT_JSON;
    throw error;
  }
}

/**
 * The keys the records of ticket `issue` hold at commit `head`: each proof run's `changeHash` and
 * the review's `changedHash` (a review that is missing or no JSON holds none). A twin of
 * `recordedKeys` of `tools/review.mjs`, which reads the same fields from a checkout: the two
 * change together. A bundle that is there but no JSON or without a `runs` list gives null (#955),
 * where `recordedKeys` throws: dropping its runs' keys would let the trial merge hold on the
 * review alone.
 */
function recordedKeysAt(ops, head, issue) {
  const bundle = blobValue(ops, head, bundlePath(issue));
  if (bundle === NOT_JSON) return null;
  const runs = bundle === undefined ? [] : bundle?.runs;
  if (!Array.isArray(runs)) return null;
  const keys = runs.map((run) => run?.changeHash);
  const review = blobValue(ops, head, reviewPath(issue));
  if (review !== NOT_JSON) keys.push(review?.changedHash);
  return keys.filter((key) => typeof key === "string");
}

/**
 * A failure of the trial merge's git calls, as `tools/lib/change-key.mjs` and `source-hash.mjs`
 * throw it: a plain `Error`. A `TypeError` or any other subclass is a bug, not a failed merge.
 */
function isTrialMergeFailure(error) {
  return error instanceof Error && error.constructor === Error;
}

/**
 * The #263 trial merge of origin/main into `head`. Records that cannot be read and a trial merge
 * whose git calls fail count as not kept: neither shows that the merge keeps the key.
 */
function keptByTrialMerge(ops, head, issue) {
  const recorded = recordedKeysAt(ops, head, issue);
  if (recorded === null) return false;
  try {
    return mergeKeepsKey(ops.root, BASE_REF, recorded, head);
  } catch (error) {
    if (isTrialMergeFailure(error)) return false;
    throw error;
  }
}

/**
 * `catchUpDecision` for the PR head of `view` (ticket `issue`) against origin/main, as `ship`'s
 * catch-up decides it, from objects only: after `ops.fetch()`, the files the head changes since
 * its merge base with origin/main, the files origin/main changed since then and, when they share
 * one, whether the trial merge keeps the change key its records hold.
 */
export function catchUpOf(view, issue, ops) {
  ops.fetch();
  const head = view.headRefOid;
  if (ops.git(["cat-file", "-e", `${head}^{commit}`]).code !== 0) {
    throw new Refusal(
      `the head ${head.slice(0, 7)} of PR #${view.number} is not here after git fetch origin`,
      RUN_AGAIN,
    );
  }
  const main = gitOut(ops, ["rev-parse", BASE_REF]).trim();
  const base = gitOut(ops, ["merge-base", BASE_REF, head]).trim();
  const upToDate = base === main;
  const branchFiles = keyedFiles(diffFiles(ops, base, head));
  const mainFiles = upToDate ? [] : diffFiles(ops, base, main);
  const shared = overlapOf(branchFiles, mainFiles).length > 0;
  const keyKept = shared && keptByTrialMerge(ops, head, issue);
  return catchUpDecision({ upToDate, branchFiles, mainFiles, keyKept });
}

function readReviews(repo, n) {
  const jq = ".[] | {user: {login: .user.login}, state, commit_id}";
  const args = ["api", "--paginate", `repos/${repo}/pulls/${n}/reviews?per_page=100`, "--jq", jq];
  const lines = ghOk(args)
    .split("\n")
    .filter((line) => line.trim() !== "");
  return lines.map((line) => parseGhJson(args, line));
}

function readUnresolvedThreads(repo, n) {
  const [owner, name] = repo.split("/");
  const fields = ["-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${n}`];
  const jq = ".data.repository.pullRequest.reviewThreads.nodes[].isResolved";
  const args = ["api", "graphql", "--paginate", ...fields, "-f", `query=${THREADS_QUERY}`];
  const out = ghOk([...args, "--jq", jq]);
  return out.split("\n").filter((line) => line.trim() === "false").length;
}

/** The required checks of PR `n` (`{ name, bucket }`); none reported yet is an empty list. */
export function readRequiredChecks(repo, n) {
  const args = ["pr", "checks", String(n), "-R", repo, "--required", "--json", "name,bucket"];
  const result = gh(args);
  if (result.code !== 0 && NO_CHECKS.test(result.out)) return [];
  if (result.code !== 0) {
    throw new Refusal(`gh ${args.join(" ")} failed:\n${tail(result.out, 20)}`, RUN_AGAIN);
  }
  return parseGhJson(args, result.stdout);
}

function readMergeState(repo, view, ops) {
  let state = view.mergeStateStatus;
  for (let read = 1; state === "UNKNOWN" && read < MERGE_STATE_READS; read++) {
    ops.sleep(MERGE_STATE_PAUSE_MS);
    const args = ["pr", "view", String(view.number), "-R", repo, "--json", "mergeStateStatus"];
    state = ghJson(args).mergeStateStatus;
  }
  if (state !== "UNKNOWN") return state;
  const seconds = ((MERGE_STATE_READS - 1) * MERGE_STATE_PAUSE_MS) / 1000;
  throw new Refusal(
    `GitHub reported the merge state of PR #${view.number} as UNKNOWN for ${seconds} s`,
    RUN_AGAIN,
  );
}

/** The view of PR `n` of `repo`: `gh pr view --json` of `VIEW_FIELDS`. */
export function readView(repo, n) {
  return ghJson(["pr", "view", String(n), "-R", repo, "--json", VIEW_FIELDS]);
}

/**
 * PR `n` of `repo` as `qualify` reads it: the view now (or `view`, read just before), every other
 * field on first use.
 */
export function lazyPr(repo, n, { ops, prefix, view = readView(repo, n) }) {
  const memo = new Map();
  const once = (key, read) => {
    if (!memo.has(key)) memo.set(key, read());
    return memo.get(key);
  };
  return {
    view,
    get reviews() {
      return once("reviews", () => readReviews(repo, n));
    },
    get unresolvedThreads() {
      return once("threads", () => readUnresolvedThreads(repo, n));
    },
    get checks() {
      return once("checks", () => readRequiredChecks(repo, n));
    },
    get mergeState() {
      return once("mergeState", () => readMergeState(repo, view, ops));
    },
    get catchUp() {
      return once("catchUp", () => catchUpOf(view, ticketIssue(view, prefix), ops));
    },
  };
}

/** Every open PR with base `main`, oldest first. */
export function openPrNumbers(repo) {
  const args = ["pr", "list", "-R", repo, "--state", "open", "--base", RULESET_BRANCH];
  const list = ghJson([...args, "--json", "number", "--limit", String(PR_LIMIT)]);
  if (list.length >= PR_LIMIT) {
    throw new Refusal(
      `${repo} has ${PR_LIMIT} or more open PRs; keep-current reads at most ${PR_LIMIT - 1}`,
      "name the PRs: node tools/ticket.mjs keep-current [--dry-run] <PR>…",
    );
  }
  return list.map((pr) => pr.number).sort((a, b) => a - b);
}

/** The open `main-red` issue CI filed (`trustedMainRed`), or undefined. */
export function mainRedIssue(repo) {
  return openIssues(repo, "main-red", "number,title,labels,author").find(trustedMainRed);
}

/** Refuses while a `main-red` issue CI filed is open, as `start` and `next` do. */
function refuseMainRed(repo) {
  const red = mainRedIssue(repo);
  if (red === undefined) return;
  throw new Refusal(
    `main is red (#${red.number}): fix main first`,
    `node tools/ticket.mjs start ${red.number}, then keep-current again once main is green`,
  );
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** The IO of a real run: git in this checkout (fetch as the acting identity), stdout. */
export function liveOps() {
  return { root: ROOT, git, sleep, say: (line) => process.stdout.write(`${line}\n`) };
}

/**
 * `ops` with `ops.fetch()`: `git fetch origin`, refusing on failure; with `once`, one per run on
 * first use (the dry run), else on every call (the update loop, while main moves).
 */
export function withFetch(ops, once = true) {
  let fetched = false;
  const fetch = () => {
    if (once && fetched) return;
    gitOut(ops, ["fetch", "origin"]);
    fetched = true;
  };
  return { ...ops, fetch };
}

/**
 * What both modes do first. `ctx`: `{ policy, identity }` as `tools/ticket.mjs` passes them.
 * Refuses before reading any PR without a code owner or while main is red; prints the identity.
 * Returns `{ repo, prefix, codeOwner, options, facts }` (`options` for `qualify`; `facts` from
 * `announceIdentity`).
 */
export function keepCurrentSetup(ctx, ops) {
  const { policy } = ctx;
  const codeOwner = policy.codeOwner;
  if (typeof codeOwner !== "string" || codeOwner === "") {
    throw new Refusal(
      "keep-current acts only on the code owner's approvals, and .aletha/policy.json names no codeOwner",
      "set codeOwner in .aletha/policy.json",
    );
  }
  const facts = announceIdentity("keep-current", ctx.identity, ops.say);
  const repo = policy.board.repo;
  refuseMainRed(repo);
  const prefix = policy.branchPrefix;
  let resolve;
  const options = {
    codeOwner,
    prefix,
    get resolveThreads() {
      resolve ??= threadResolutionRequired(
        readLiveRuleset(repo, RULESET_BRANCH, { bypassActors: false }).rules,
      );
      return resolve;
    },
  };
  return { repo, prefix, codeOwner, options, facts };
}

/**
 * The dry run (`--dry-run`; `keepCurrentCommand` of `tools/ticket/keep-current-run.mjs` decides).
 * `ops`: `{ root, git(args) → { code, stdout, out }, sleep(ms), say(line) }`. After
 * `keepCurrentSetup`, prints one line per PR and the count.
 */
export function keepCurrent(args, ctx, ops = liveOps()) {
  const { numbers } = keepCurrentArgs(args);
  const { repo, prefix, options } = keepCurrentSetup(ctx, ops);
  const live = withFetch(ops);
  const list = numbers.length > 0 ? numbers : openPrNumbers(repo);
  const verdicts = list.map((n) => {
    const pr = lazyPr(repo, n, { ops: live, prefix });
    return { view: pr.view, verdict: qualify(pr, options) };
  });
  for (const { view, verdict } of verdicts) ops.say(prLine(view, prefix, verdict));
  const qualifying = verdicts.filter(({ verdict }) => verdict.qualifies).length;
  ops.say(`keep-current: ${qualifying} of ${verdicts.length} PRs qualify`);
}
