// `ticket.mjs ship [--criteria-changed "<reason>"]`: steps 1 to 5 (branch and tree, catch-up with
// main, evidence, coverage and gate, push); steps 6 to 10 are in `ship-merge.mjs`.
import { accessSync, constants } from "node:fs";
import { join } from "node:path";
import { BASE_REF } from "../../lib/bundle.mjs";
import { changeKey } from "../../lib/change-key.mjs";
import { bundleDir } from "../../lib/evidence-bundle.mjs";
import { branchPattern, changedFiles, currentBranch, issueFromBranch } from "../../lib/git.mjs";
import { ROOT } from "../../lib/sh.mjs";
import { probePath } from "../../identity/session-check.mjs";
import { REVIEW_HINT, prReview, readReview, reviewRequired, reviewedFiles } from "../../review.mjs";
import { announceIdentity } from "../actor.mjs";
import { PLAYBOOKS, parseSections, prTitle } from "../body.mjs";
import { syncBranch } from "../catch-up.mjs";
import { UsageError, WAIT_OPS, parseArgs, say } from "../cli.mjs";
import { cancelAutoMerge } from "../disarm.mjs";
import { Refusal, fetchIssue, ghJson, git, gitOk, openPr, tail } from "../github.mjs";
import { CANCEL_REASONS, PRE_PUSH_HOOK, shipRunsGate } from "../plan.mjs";
import { scopeReport } from "../scope.mjs";
import { headSkipProblem } from "../skip-ci.mjs";
import { trackerFor } from "../tracker/index.mjs";
import { requireCoverage } from "./coverage.mjs";
import { dirtyOutside, rerunEvidence, runGate, shipSummary } from "./ship-evidence.mjs";
import { finishMerged, openShipPr, settleShip } from "./ship-merge.mjs";

/** Whether `path` is executable; a path the filesystem refuses to probe is not (`probePath`). */
function isExecutable(path) {
  return probePath(path, accessSync, constants.X_OK) !== null;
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
      `"${branch}" is not a ticket branch (${branchPattern(policy.branchPrefix)})`,
      "start a ticket first: node tools/ticket.mjs start <N>",
    );
  }
  // An open PR from an earlier ship may still hold an auto-merge request: cancel it before
  // anything else is decided, so nothing merges while this ship re-checks the change.
  const earlier = openPr(repo, branch);
  if (earlier) {
    const cancel = { command: "ship", repo, pr: earlier.number, codeOwner: policy.codeOwner };
    cancelAutoMerge({ ...cancel, reason: CANCEL_REASONS.reship }, WAIT_OPS);
  }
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
  const issue = fetchIssue(repo, n);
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
  if (git(["merge-base", "--is-ancestor", BASE_REF, "HEAD"]).code !== 0) {
    say("ship: merging origin/main");
    const merge = git(["merge", "--no-edit", BASE_REF]);
    if (merge.code !== 0) {
      throw new Refusal(
        `merging origin/main failed:\n${tail(merge.out, 20)}`,
        "resolve the conflicts, commit the merge, then ship again",
      );
    }
  }
}

/**
 * (4) coverage and HEAD's message (`headSkipProblem`), then the gate: here, or in the pre-push hook
 * when the push runs it anyway; and the review record. Returns `{ head, runsGate, changed, review }`.
 */
function gateBeforePush(s) {
  const { n, branch } = s;
  requireCoverage(n, s.issue.body ?? "");
  const head = gitOk(["rev-parse", "HEAD"]).trim();
  const skip = headSkipProblem(gitOk(["log", "-1", "--format=%B", head]));
  if (skip !== null) throw new Refusal(skip.cause, skip.next);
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
    current: changeKey(ROOT, { files: reviewed }),
  });
  if (reviewErrors.length) {
    throw new Refusal(
      `review record is invalid:\n${reviewErrors.join("\n")}`,
      `${REVIEW_HINT}, commit, then ship again`,
    );
  }
  return { head, runsGate, changed, review };
}

/**
 * The changed files outside the ticket's `## Scope` (#196), one line each before the push, and
 * returned for the PR's to-dos. A report: it never refuses and never changes the merge path.
 */
function reportScope({ issue, changed, evidenceDir }) {
  const scope = parseSections(issue.body ?? "").sections.get("Scope");
  const report = scopeReport({ files: changed, scope, evidenceDir });
  for (const line of report.lines) say(line);
  return report.outside;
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

export function cmdShip(args, ctx) {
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
  s.outsideScope = reportScope(s);
  pushBranch(s);
  Object.assign(s, openShipPr(s));
  if (settleShip(s) === "human") return;
  // (10) ticket Done; back on an up-to-date main, or the worktree removed
  finishMerged({ ...s, issueUrl: s.issue.url, prUrl: s.pr.url });
}
