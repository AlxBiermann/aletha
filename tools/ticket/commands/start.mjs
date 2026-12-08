// `ticket.mjs start <N> [--worktree] [--allow-overlap "<reason>"]`: takes a ticket (`startRefusal`
// says when not), checks out its branch here or in its own worktree, freezes its proof criteria.
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { BASE_REF } from "../../lib/bundle.mjs";
import { bundleDir, criteriaPath, readCriteria } from "../../lib/evidence-bundle.mjs";
import { ROOT, run } from "../../lib/sh.mjs";
import { announceIdentity } from "../actor.mjs";
import { parseBlockers, parseRelated, relatedStatusLines, slug } from "../body.mjs";
import {
  RED_FIELDS,
  UsageError,
  WAIT_OPS,
  issueNumber,
  markerPath,
  parseArgs,
  postComment,
  say,
  toplevel,
  worktrees,
} from "../cli.mjs";
import { criteriaVerdict, freezeCriteria } from "../criteria.mjs";
import { cancelAutoMerge } from "../disarm.mjs";
import { liveCriteria, today } from "../frozen-criteria.mjs";
import {
  Refusal,
  ambientLogin,
  blockerLookup,
  checkBuckets,
  fetchIssue,
  fetchRelated,
  gitOk,
  openIssueBodies,
  openIssues,
  tail,
  ticketPr,
  ticketPrUrls,
  trustedAuthor,
  trustedMainRed,
} from "../github.mjs";
import {
  checksOverlap,
  inFlightItems,
  startOverlap,
  withScopes,
  worktreeStartArgs,
} from "../overlap.mjs";
import { CANCEL_REASONS } from "../plan.mjs";
import {
  authorText,
  blockerStates,
  othersInProgress,
  resumeNotice,
  startRefusal,
  startStatusDecision,
} from "../start-decision.mjs";
import { overlapAuthors } from "../summary.mjs";
import { trackerFor } from "../tracker/index.mjs";
import {
  sessionLine,
  startHolderRefusal,
  startWorktree,
  worktreeDir,
  worktreePlan,
} from "../worktree.mjs";
import { lintIssue } from "./lint.mjs";

const FETCH_HINT = "check the network and `git remote -v`, then start again";
const RETRY_WORKTREE = "fix the cause shown above, then run start --worktree again";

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
  gitOk(["checkout", "--no-track", "-b", name, BASE_REF]);
  return { name, resumed: false };
}

/** Commits on HEAD that origin/main lacks, newest first, as `<short sha> <subject>`. */
function commitsNotOnMain() {
  return gitOk(["log", "--no-color", "--format=%h %s", `${BASE_REF}..HEAD`])
    .split("\n")
    .filter((line) => line !== "");
}

/**
 * `start`'s freeze: writes and commits `criteria.json` when the branch has none; never overwrites
 * one, and never writes one again after a commit of this branch deleted it. Returns the line
 * `start` prints.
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
  const record = freezeCriteria({ issue: n, criteria: live.text, at: today() });
  mkdirSync(join(ROOT, bundleDir(n)), { recursive: true });
  writeFileSync(join(ROOT, file), `${JSON.stringify(record, null, 2)}\n`);
  gitOk(["add", "--", file]);
  gitOk(["commit", "--quiet", "-m", `chore(evidence): #${n} freeze proof criteria`, "--", file]);
  return `criteria frozen now: ${record.hash.slice(0, 12)} (${file}, committed)`;
}

/** Throws `start`'s refusal for what `state` holds so far (`startRefusal`). */
function refuse(state) {
  const refusal = startRefusal(state);
  if (refusal !== null) throw new Refusal(refusal.cause, refusal.next);
}

/**
 * Issue `n` for `start`: open, by a trusted author (the code owner or the identity in `facts`, from
 * `announceIdentity`) and passing the ticket lint, else a refusal. Returns the state
 * `startRefusal` judges, which the later checks extend.
 */
function startableIssue(policy, n, facts) {
  const repo = policy.board.repo;
  const { codeOwner } = policy;
  const state = { n, repo, issue: fetchIssue(repo, n) };
  refuse(state);
  const authors = overlapAuthors(facts, codeOwner, ambientLogin);
  Object.assign(state, { authors, codeOwner, shared: facts.kind !== "app" });
  refuse(state);
  state.lintErrors = lintIssue(repo, state.issue);
  refuse(state);
  return state;
}

/** The open PR of ticket `n` with the buckets of its required checks, or null without one. */
function reviewedPr(policy, n) {
  const open = ticketPr(policy, n);
  return open && { ...open, checks: checkBuckets(policy.board.repo, open.number, true) };
}

/**
 * The tracker's side of `start`: the issue's item (null when untracked; only a CI-filed main-red
 * issue may start so), its status decision with its PR when In review, and the WIP limit, each
 * judged by `startRefusal` once read. Returns `{ item, items, status, mainRed, decision, pr }`
 * (`items`: every tracker item).
 */
function trackedStart(policy, tracker, state) {
  const { issue } = state;
  const n = issue.number;
  const mainRed = trustedMainRed(issue);
  const items = tracker.items();
  const item = items.find((candidate) => candidate.number === n) ?? null;
  const addCommand = tracker.addCommand(issue);
  Object.assign(state, { item, mainRed, where: tracker.where, addCommand });
  refuse(state);
  const status = item?.status ?? null;
  const pr = status === "In review" ? reviewedPr(policy, n) : null;
  Object.assign(state, { status, pr });
  refuse(state);
  Object.assign(state, { others: othersInProgress(items, n), wip: policy.wip.maxInProgress });
  refuse(state);
  const decision = startStatusDecision({ status, pr, mainRed });
  return { item, items, status, mainRed, decision, pr };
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

/**
 * `start`'s refusals outside the tracker, each judged by `startRefusal` once read: a red main,
 * open blockers (tracked ones judged from `items`, the tracker items `trackedStart` read), and
 * (`clean`) a dirty working tree. `start --worktree` passes `clean: false`: the tree it works in
 * is the new one.
 */
function refuseOtherWork(repo, state, items, { clean = true } = {}) {
  const { issue } = state;
  state.red = openIssues(repo, "main-red", RED_FIELDS)
    .filter(trustedMainRed)
    .filter((r) => r.number !== issue.number);
  refuse(state);
  const blockers = parseBlockers(issue.body ?? "");
  state.blockers = blockerStates(blockers, items, blockerLookup(repo));
  refuse(state);
  state.dirty = clean && gitOk(["status", "--porcelain"]).trim() !== "";
  refuse(state);
}

/**
 * What `start` prints once the branch is checked out: freeze, ticket, related tickets, the title of
 * a related issue only when one of `authors` (`overlapAuthors`) wrote it.
 */
function printStarted(tracker, { issue, authors }, branch, resumed) {
  say(`branch: ${branch}`);
  if (resumed) say(resumeNotice(branch, commitsNotOnMain()));
  say(freezeOnStart(issue.number, issue.body ?? ""));
  say("");
  say(`# ${issue.title}`);
  say("");
  say((issue.body ?? "").trim());
  const refs = fetchRelated(tracker, parseRelated(issue.body ?? ""));
  const stranger = (ref) => (trustedAuthor(ref, authors) ? null : authorText(ref));
  const related = relatedStatusLines(refs, stranger);
  if (related.length) {
    say("");
    say(related.join("\n"));
  }
}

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
  const facts = announceIdentity("start", ctx.identity, say);
  const state = startableIssue(policy, n, facts);
  const started = trackedStart(policy, trackerFor(policy), state);
  refuseOtherWork(repo, state, started.items, { clean: false });
  refuseOverlap(policy, state.issue, started, reason);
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

export function cmdStart(args, ctx) {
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
  const facts = announceIdentity("start", ctx.identity, say);
  const state = startableIssue(policy, n, facts);
  const issue = state.issue;
  const tracker = trackerFor(policy);
  const started = trackedStart(policy, tracker, state);
  refuseOtherWork(repo, state, started.items);
  const comment = refuseOverlap(policy, issue, started, reason);

  const inProgress = tracker.option("Status", "In progress");
  gitOk(["fetch", "--prune", "origin"], FETCH_HINT);
  const { name: branch, resumed } = checkoutBranch(policy, n, issue.title);
  // Resuming a red or pending PR: nothing may merge while the work continues.
  if (started.decision.disarm) {
    const pr = started.pr.number;
    const { codeOwner } = policy;
    cancelAutoMerge(
      { command: "start", repo, pr, reason: CANCEL_REASONS.start, codeOwner },
      WAIT_OPS,
    );
  }
  // Before the status: a failure in between leaves a Ready ticket, whose rerun checks again.
  if (comment !== null) {
    postComment(repo, n, comment);
    say(comment);
  }
  if (started.decision.setStatus) tracker.set(started.item?.ref ?? tracker.add(issue), inProgress);
  rmSync(markerPath(n), { force: true });
  printStarted(tracker, state, branch, resumed);
}
