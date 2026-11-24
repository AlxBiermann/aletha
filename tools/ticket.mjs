import { accessSync, constants, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  OUTSIDE_AGENT_PATHS,
  outsideAgentPaths,
  protectedFiles,
} from "./gate/checks/protected-paths.mjs";
import { BASE_REF } from "./lib/bundle.mjs";
import {
  bundleDir,
  criteriaPath,
  judgeBundleSource,
  readBundle,
  readSummary,
  runFailure,
} from "./lib/evidence-bundle.mjs";
import { branchPattern, changedFiles, currentBranch, issueFromBranch } from "./lib/git.mjs";
import { POLICY_FILE, loadPolicy, validatePolicy } from "./lib/policy.mjs";
import { EXPECTED_RULESET_FILE, expectedRulesetFromText } from "./lib/ruleset.mjs";
import { ROOT, run, sleep } from "./lib/sh.mjs";
import { branchKeys, mergeKeepsKey } from "./lib/change-key.mjs";
import { branchFiles } from "./lib/source-hash.mjs";
import {
  REVIEW_HINT,
  prReview,
  readReview,
  recordedKeys,
  reviewRequired,
  reviewedFiles,
} from "./review.mjs";
import { actorFor, announceIdentity, identityOf } from "./ticket/actor.mjs";
import { shipWait, syncBranch } from "./ticket/catch-up.mjs";
import { KEEP_CURRENT_USAGE } from "./ticket/keep-current.mjs";
import { keepCurrentCommand } from "./ticket/keep-current-run.mjs";
import { waitForChecks, waitForProtectedCheck } from "./ticket/checks.mjs";
import { trackerFor } from "./ticket/tracker/index.mjs";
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
import { cmdLint } from "./ticket/commands/lint.mjs";
import { cmdNew } from "./ticket/commands/new.mjs";
import { cmdBlock } from "./ticket/commands/block.mjs";
import { cmdCoverage, requireCoverage } from "./ticket/commands/coverage.mjs";
import { frozenCriteria, liveCriteria, today } from "./ticket/frozen-criteria.mjs";
import { cmdMigrateLabels } from "./ticket/commands/migrate-labels.mjs";
import { cmdNext } from "./ticket/commands/next.mjs";
import { cmdStart } from "./ticket/commands/start.mjs";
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
  ArmedRefusal,
  MergeRefusal,
  Refusal,
  fetchIssue,
  gh,
  ghJson,
  git,
  gitOk,
  mergePr,
  openPr,
  parsePorcelainZ,
  readLiveRuleset,
  tail,
  trustedMainRed,
  upsertPr,
  useActor,
} from "./ticket/github.mjs";
import { cancelAutoMerge, disarmAutoMerge } from "./ticket/disarm.mjs";
import {
  CANCEL_REASONS,
  PROTECTED_CHECK,
  humanCancelReason,
  humanMergeHint,
  mergeCallFlags,
  protectedCheckConclusion,
  rulesetVerdict,
  shipPlan,
} from "./ticket/plan.mjs";
import { CHECK_START_LIMIT_MS, checkStartDecision, mergeWaitDecision } from "./ticket/wait.mjs";
import { finishPlan, keptLines, removeTicketWorktree } from "./ticket/worktree.mjs";
import {
  UsageError,
  WAIT_OPS,
  inLinkedWorktree,
  parseArgs,
  say,
  toplevel,
  worktrees,
} from "./ticket/cli.mjs";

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
  ${KEEP_CURRENT_USAGE}
  node tools/ticket.mjs migrate-labels [--from <board-export.json>] [--apply]`;

const HOOKS_DIR = ".githooks";
const PRE_PUSH_HOOK = `${HOOKS_DIR}/pre-push`;

// ---------------------------------------------------------------------------------------------
// Pure helpers (exported for tests)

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

function isExecutable(path) {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------
// Commands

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
 * Step 10 of ship, ticket Done. In the main checkout: back on an up-to-date main, ticket branch
 * deleted. In a linked worktree (`finishPlan`): `main` stays where the main checkout has it, and the
 * worktree and its branch are removed through the main checkout as the very last step, since
 * every later git or gh call would run in the removed directory. A line the tracker returns for
 * the Done write (GitHub closed the issue first, #268) is printed before `merged:`. `ops`:
 * `FINISH_OPS`.
 */
export function finishMerged({ board, n, issueUrl, branch, prUrl, done }, ops = FINISH_OPS) {
  const plan = finishPlan({ linked: ops.linked(), merged: true });
  if (plan.checkoutMain) ops.gitOk(["checkout", "main"]);
  if (plan.pullMain) ops.gitOk(["pull", "--ff-only", "origin", "main"]);
  if (plan.deleteBranch) ops.git(["branch", "-D", branch]);
  const place = plan.removeWorktree ? { ...ops.place(), branch } : null;
  const note = board.ensureStatus(n, issueUrl, done);
  if (note) ops.say(note);
  ops.say(`merged: ${prUrl}`);
  if (place === null) return;
  for (const line of removeTicketWorktree(place, ops.gitIn)) ops.say(line);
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
    keys: branchKeys(ROOT, reviewed),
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
  "keep-current": keepCurrentCommand,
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
  const failed = (error) => {
    if (error instanceof UsageError) {
      process.stderr.write(`ticket ${name}: ${error.message}\n${USAGE}\n`);
      return 1;
    }
    if (error instanceof Refusal) {
      process.stderr.write(`ticket ${name}: ${error.message}\nnext: ${error.next}\n`);
      return 1;
    }
    throw error;
  };
  // A command returns nothing (exit 0), or, like keep-current's update loop, a promise of its
  // exit code.
  const exitCode = (result) => (typeof result === "number" ? result : 0);
  try {
    const result = command(args, ctx);
    return result instanceof Promise ? result.then(exitCode, failed) : 0;
  } catch (error) {
    return failed(error);
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
