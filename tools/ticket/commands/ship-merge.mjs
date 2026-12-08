// Steps 6 to 10 of `ticket.mjs ship`: the pull request, its plan (`shipPlan`), auto-merge armed
// or cancelled, the wait for checks and the merge, a human merge, and the ticket Done.
import { BASE_REF } from "../../lib/bundle.mjs";
import { usagePath } from "../../lib/evidence-bundle.mjs";
import { mergeKeepsKey } from "../../lib/change-key.mjs";
import { POLICY_FILE, validatePolicy } from "../../lib/policy.mjs";
import { EXPECTED_RULESET_FILE, expectedRulesetFromText } from "../../lib/ruleset.mjs";
import { ROOT, run, sleep } from "../../lib/sh.mjs";
import { branchFiles } from "../../lib/source-hash.mjs";
import { recordedKeys } from "../../review.mjs";
import { shipPrBody } from "../body.mjs";
import { shipWait } from "../catch-up.mjs";
import { waitForChecks, waitForProtectedCheck } from "../checks.mjs";
import { WAIT_OPS, inLinkedWorktree, say, toplevel, worktrees } from "../cli.mjs";
import { criteriaSection } from "../criteria.mjs";
import { cancelAutoMerge, disarmAutoMerge } from "../disarm.mjs";
import { frozenCriteria, liveCriteria } from "../frozen-criteria.mjs";
import {
  ArmedRefusal,
  MergeRefusal,
  Refusal,
  ambientLogin,
  authorLogin,
  gh,
  git,
  gitOk,
  issueComments,
  mergePr,
  readLiveRuleset,
  tail,
  trustedAuthor,
  upsertPr,
} from "../github.mjs";
import {
  CANCEL_REASONS,
  PROTECTED_CHECK,
  humanCancelReason,
  humanMergeHint,
  mergeCallFlags,
  rulesetVerdict,
  shipPlan,
  shipProtectedHits,
} from "../plan.mjs";
import { OVERLAP_COMMENT, overlapAuthors, overlapTodo } from "../summary.mjs";
import { discardUsageTail, finishPlan, keptLines, removeTicketWorktree } from "../worktree.mjs";
import { launchGate, rerunEvidence, shipEvidence } from "./ship-evidence.mjs";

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

/** `finishMerged`'s git calls and output in the checkout these tools run in. */
const FINISH_OPS = {
  linked: () => inLinkedWorktree(),
  gitOk,
  git,
  place: () => ({ main: worktrees()[0].path, dir: toplevel() }),
  gitIn: (args, cwd) => run("git", args, { cwd }),
  say,
};

/**
 * Step 10 of ship, ticket Done. First the uncommitted tail of the ticket's `usage.jsonl` is
 * discarded (`discardUsageTail`), so neither step below refuses over it. In the main checkout: back
 * on an up-to-date main, ticket branch deleted. In a linked worktree (`finishPlan`): `main` stays
 * where the main checkout has it, and the worktree and its branch are removed through the main
 * checkout as the very last step, since every later git or gh call would run in the removed
 * directory. A line the tracker returns for the Done write (GitHub closed the issue first, #268)
 * is printed before `merged:`. `ops`: `FINISH_OPS`.
 */
export function finishMerged({ board, n, issueUrl, branch, prUrl, done }, ops = FINISH_OPS) {
  const plan = finishPlan({ linked: ops.linked(), merged: true });
  const here = ops.place();
  const discarded = discardUsageTail(usagePath(n), (args) => ops.gitIn(args, here.dir));
  if (discarded !== null) ops.say(discarded);
  if (plan.checkoutMain) ops.gitOk(["checkout", "main"]);
  if (plan.pullMain) ops.gitOk(["pull", "--ff-only", "origin", "main"]);
  if (plan.deleteBranch) ops.git(["branch", "-D", branch]);
  const place = plan.removeWorktree ? { ...here, branch, n } : null;
  const note = board.ensureStatus(n, issueUrl, done);
  if (note) ops.say(note);
  ops.say(`merged: ${prUrl}`);
  if (place === null) return;
  for (const line of removeTicketWorktree(place, ops.gitIn)) ops.say(line);
}

/** The policy on origin/main: its `protectedPaths` hold even when the PR edits the policy. */
function basePolicy() {
  const ref = `${BASE_REF}:${POLICY_FILE}`;
  const next = `fix ${POLICY_FILE} on main (a human-merged PR), then ship again`;
  const shown = git(["show", ref]);
  if (shown.code !== 0) throw new Refusal(`cannot read ${ref}:\n${tail(shown.out, 20)}`, next);
  try {
    return validatePolicy(JSON.parse(shown.stdout));
  } catch (error) {
    throw new Refusal(`${ref}: ${error.message}`, next);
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
    inputs.protectedCheck = waitForProtectedCheck({ repo, sha: head }, WAIT_OPS);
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

/**
 * The owner's to-do of an `--allow-overlap` start (null: none); `whoami` (the ambient login, read
 * once per ship) is asked only for one.
 */
function shipOverlapTodo({ repo, n, facts, policy }, whoami) {
  const comments = issueComments(repo, n);
  if (!comments.some((comment) => (comment.body ?? "").startsWith(OVERLAP_COMMENT))) return null;
  return overlapTodo(comments, overlapAuthors(facts, policy.codeOwner, whoami));
}

/**
 * The author of ticket `n` (`issue` as `gh issue view --json author` reads it) as `shipPlan`
 * takes it: trusted when it is `codeOwner` or the identity `ship` acts as (`overlapAuthors` over
 * `facts` and `whoami`, the set `next` and `start` trust, #735). Pure.
 */
export function ticketAuthor({ n, issue, facts, codeOwner, whoami }) {
  const trusted = trustedAuthor(issue, overlapAuthors(facts, codeOwner, whoami));
  return { number: n, login: authorLogin(issue), trusted };
}

/** `read` behind a cache: called at most once, on the first call. */
function once(read) {
  let value;
  let done = false;
  return () => {
    if (!done) [value, done] = [read(), true];
    return value;
  };
}

/**
 * (6) pull request; protection comes from main's policy and this branch's, never this one alone.
 * A new PR shows the to-dos known now and is edited once the plan settles only if they change;
 * an open one keeps its body until then, so a re-ship edits it (and restarts CI) at most once.
 * Returns `{ parts, inputs, opened, pr }`.
 */
export function openShipPr(s) {
  const { n, policy, facts, earlier } = s;
  const whoami = once(ambientLogin);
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
    overlap: shipOverlapTodo(s, whoami),
    outsideScope: s.outsideScope,
    policy,
  };
  const inputs = {
    author: ticketAuthor({ n, issue: s.issue, facts, codeOwner: policy.codeOwner, whoami }),
    hits,
    autoMerge: policy.autoMerge,
    protectedCheck: null,
    armed: false,
  };
  const opened = earlier === null ? shipPrBody(parts, shipPlan(inputs)) : null;
  const pr = opened === null ? earlier : upsertPr(s.repo, s.branch, s.title, opened);
  say(`ship: PR ${pr.url}`);
  return { parts, inputs, opened, pr };
}

/**
 * (8) a ticket by an untrusted author, protected paths, a failed protected-paths check,
 * auto-merge disabled, or a ruleset on main that differs from the expected one: a human merges.
 * A linked worktree stays (`finishPlan`).
 */
function awaitHumanMerge(s, plan) {
  const { n, board, pr } = s;
  const closing = finishPlan({ linked: inLinkedWorktree(), merged: false });
  if (closing.checkoutMain) gitOk(["checkout", "main"]);
  // Built-in project workflows may overwrite Status after PR linking: verify once more.
  sleep(board.settleMs);
  board.ensureStatus(n, s.issue.url, s.inReview);
  const decision = reviewDecision(s.repo, pr.number);
  const hint = humanMergeHint(decision, s.policy.codeOwner, s.parts.opener);
  say(`awaiting human merge: ${pr.url}`);
  for (const line of plan.reason.split("\n")) say(`  ${line}`);
  if (hint !== null) say(`  ${hint}`);
  if (!closing.keepWorktree) return;
  const place = { main: worktrees()[0].path, dir: toplevel(), branch: s.branch, n };
  for (const line of keptLines(place)) say(line);
}

/**
 * The checks the catch-up re-runs here after GitHub merged `main` into the PR: the three keyed to
 * the branch's change (proofs, the proof rules over them and review), which such a merge can make
 * stale or newly required. Every other row of `.aletha/gate.json` is left to CI
 * (`ship-gate.test.mjs` holds the split to the rows).
 */
export const LOCAL_CHECKS = ["evidence", "proof-rules", "review"];

/** `LOCAL_CHECKS` of the gate in this checkout as `{ green, failed }`; prints the report when red. */
export function localChecks() {
  const gate = launchGate(["--only", LOCAL_CHECKS.join(",")]);
  if (gate.green) return { green: true, failed: [] };
  process.stdout.write(gate.out);
  return { green: false, failed: gate.failed };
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
    mergeKeepsKey: () => mergeKeepsKey(ROOT, BASE_REF, recordedKeys(ROOT, s.n)),
    waitForChecks: (sha) => {
      const required = plan.wait === "required";
      waitForChecks({ repo, pr, sha, required, armed: s.inputs.armed }, WAIT_OPS);
    },
    staticChecks: localChecks,
    rerunProofs: () => rerunEvidence(s),
    disarm: () => disarmAutoMerge({ command: "ship", repo, pr }, WAIT_OPS),
    mergeNow: () => mergePr(repo, pr, mergeCallFlags(policy.autoMerge)),
  };
}

/** (7)–(9): settle the plan, arm or disarm, wait for checks; returns "human" or "merged". */
function settleAndWait(s) {
  const { repo, policy, inputs } = s;
  const plan = settlePlan(inputs, repo, s.head, s.facts.kind);
  const settled = shipPrBody(s.parts, plan);
  if (settled !== s.opened) s.pr = upsertPr(repo, s.branch, s.title, settled);
  if (plan.disarm) cancelOnShip(s, humanCancelReason(inputs.hits, plan.reason));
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

/** `ship` cancels auto-merge on its PR and says so when something was pending (#264). */
function cancelOnShip(s, reason) {
  const { repo, pr, policy } = s;
  const cancel = { command: "ship", repo, pr: pr.number, reason, codeOwner: policy.codeOwner };
  cancelAutoMerge(cancel, WAIT_OPS);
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
    if (plan.disarm) cancelOnShip(s, CANCEL_REASONS.refused);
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
export function settleShip(s) {
  s.board.ensureStatus(s.n, s.issue.url, s.inReview);
  try {
    return settleAndWait(s);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return refuseAfterPr(s, error);
  }
}
