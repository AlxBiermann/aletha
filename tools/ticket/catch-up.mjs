// `ship`'s wait once the PR is open and the plan settled (#157): the checks, then the merge, and
// on the auto-merge path a catch-up on GitHub's side when `main` moves meanwhile. The decisions are
// pure (`tools/ticket/wait.mjs`); git, the clock and the long waits come in through `ops`, so tests
// drive this with a stub `gh`, real git in temp repos and a fake clock.
import { BASE_REF } from "../lib/bundle.mjs";
import { readJson, viewRead } from "./checks.mjs";
import { ArmedRefusal, Refusal, gh, tail } from "./github.mjs";
import {
  CATCH_UP_LIMIT,
  MERGE_TIMEOUT_MS,
  UPDATE_HEAD_WAIT_MS,
  catchUpDecision,
  fileList,
  mergeWaitDecision,
  mergedHereRefusal,
  overlapOf,
  recheckDecision,
  updateHeadRefusal,
  updateRefusal,
} from "./wait.mjs";

const MERGE_POLL_MS = 10_000;
const HEAD_POLL_MS = 3_000;
const NEXT = "fix the cause shown above, then node tools/ticket.mjs ship";

function refusal(decision) {
  const Kind = decision.keepArmed ? ArmedRefusal : Refusal;
  return new Kind(decision.cause, decision.next);
}

/** Runs `git` through `ops.git`; refuses on failure with its output, returns stdout. */
function gitOk(ops, args, next = NEXT) {
  const result = ops.git(args);
  if (result.code !== 0) {
    throw new Refusal(`git ${args.join(" ")} failed:\n${tail(result.out, 20)}`, next);
  }
  return result.stdout;
}

/** The paths of `git diff --name-only --no-renames -z <from> <to>` (a rename lists both paths). */
function diffFiles(ops, from, to) {
  const out = gitOk(ops, ["diff", "--name-only", "--no-renames", "-z", from, to]);
  return out.split("\0").filter(Boolean);
}

/**
 * Brings the checked-out ticket branch up to `origin/<branch>` after a fetch, when GitHub changed
 * it (an update-branch call of an earlier `ship`, or "Update branch"): fast-forward when the local
 * branch has nothing new, else merge it. So a later push never offers the old head, and the merge of
 * `origin/main` that follows finds `main` already in. `git` runs one git command (`{ code, out }`).
 * Returns the line to print, or null when there was nothing to do.
 */
export function syncBranch(git, branch) {
  const remote = `refs/remotes/origin/${branch}`;
  if (git(["rev-parse", "--verify", "--quiet", remote]).code !== 0) return null;
  if (git(["merge-base", "--is-ancestor", remote, "HEAD"]).code === 0) return null;
  const ops = { git };
  const sha = gitOk(ops, ["rev-parse", remote]).trim().slice(0, 7);
  if (git(["merge-base", "--is-ancestor", "HEAD", remote]).code === 0) {
    gitOk(ops, ["merge", "--ff-only", remote]);
    return `ship: fast-forwarded ${branch} to origin/${branch} (${sha}), which GitHub updated`;
  }
  const merge = git(["merge", "--no-edit", remote]);
  if (merge.code !== 0) {
    git(["merge", "--abort"]);
    throw new Refusal(
      `merging origin/${branch} (${sha}, changed on GitHub) failed:\n${tail(merge.out, 20)}`,
      `merge origin/${branch} yourself, resolve the conflicts, commit, then node tools/ticket.mjs ship`,
    );
  }
  return `ship: merged origin/${branch} (${sha}) into ${branch}: GitHub changed it since the last push`;
}

/**
 * main changed `overlap`, files this branch changes too, and a merge does not keep the change key
 * of the records (a conflict, an edit inside or next to the branch's hunks, or a record holding
 * another key): cancel auto-merge, merge origin/main here, re-run the proofs, and refuse; nothing is
 * pushed, so no merge that makes the recorded review stale reaches the PR unannounced.
 */
function mergeHere(c, ops, overlap) {
  ops.say(
    `ship: main changed ${overlap.join(", ")}, which this branch changes too, and the merge does not keep its proofs and review current; cancelling auto-merge on PR #${c.pr} and merging origin/main here`,
  );
  ops.disarm();
  const merge = ops.git(["merge", "--no-edit", BASE_REF]);
  if (merge.code !== 0) {
    ops.git(["merge", "--abort"]);
    throw new Refusal(
      `merging origin/main failed (auto-merge on PR #${c.pr} is cancelled):\n${tail(merge.out, 20)}`,
      "merge origin/main yourself, resolve the conflicts, commit, do a re-review round (review-pr skill), then node tools/ticket.mjs ship",
    );
  }
  ops.rerunProofs();
  throw refusal(mergedHereRefusal({ overlap, checks: ops.staticChecks(), pr: c.pr }));
}

/** Waits until GitHub shows a PR head other than `c.head`; returns it. Only armed PRs catch up. */
function waitForNewHead(c, ops) {
  const limitMs = UPDATE_HEAD_WAIT_MS;
  const deadline = ops.now() + limitMs;
  const read = viewRead({ pr: c.pr, armed: true, deadline, limitMs });
  for (;;) {
    const args = ["pr", "view", String(c.pr), "-R", c.repo, "--json", "headRefOid"];
    const view = readJson(args, read, ops);
    if (view.headRefOid !== c.head) return view.headRefOid;
    if (ops.now() > deadline) throw refusal(updateHeadRefusal(c));
    ops.sleep(HEAD_POLL_MS);
  }
}

/**
 * Updates the PR on GitHub's side (it merges main into the head `c.head`), fetches (the new head
 * and the main it merged, so the re-check's merge base is that main), fast-forwards the local
 * branch to the new head, re-checks evidence and review there and waits for its checks. `files`:
 * the branch's files before the update. Returns the new head.
 */
function updateOnGitHub(c, ops, files) {
  const path = `repos/${c.repo}/pulls/${c.pr}/update-branch`;
  const call = gh(["api", path, "-X", "PUT", "-f", `expected_head_sha=${c.head}`]);
  if (call.code !== 0) throw refusal(updateRefusal({ out: call.out, pr: c.pr, head: c.head }));
  const head = waitForNewHead(c, ops);
  gitOk(ops, ["fetch", "origin"]);
  gitOk(ops, ["merge", "--ff-only", head]);
  ops.say(
    `ship: main moved; updated PR #${c.pr} to ${head.slice(0, 7)} (${c.k}/${CATCH_UP_LIMIT})`,
  );
  const overlap = overlapOf(files, diffFiles(ops, c.head, head));
  const recheck = recheckDecision({ checks: ops.staticChecks(), overlap, pr: c.pr, sha: head });
  if (recheck.action === "refuse") throw refusal(recheck);
  ops.waitForChecks(head);
  return head;
}

/**
 * Whether a merge of origin/main keeps the change key of every record (`ops.mergeKeepsKey`); a
 * trial merge that fails (git older than 2.38, a git error) counts as not keeping it, so `ship`
 * merges here as before, and says why.
 */
function keyKeptByMerge(ops) {
  try {
    return ops.mergeKeepsKey();
  } catch (error) {
    const line = String(error.message).split("\n")[0];
    ops.say(
      `ship: the trial merge of origin/main failed (${line}); treating the merge as one that changes this branch's hunks`,
    );
    return false;
  }
}

/**
 * Whether main already holds the exact tree of the watched `head` (#1119): after a fetch, a
 * first-parent commit of origin/main since the merge base has the head's complete tree. Then GitHub
 * most likely merged the PR and has not recorded it. False when the local HEAD is not `head`.
 */
function treeOnMain(ops, head) {
  gitOk(ops, ["fetch", "origin"]);
  if (gitOk(ops, ["rev-parse", "HEAD"]).trim() !== head) return false;
  const tree = gitOk(ops, ["rev-parse", `${head}^{tree}`]).trim();
  const base = gitOk(ops, ["merge-base", BASE_REF, head]).trim();
  const trees = gitOk(ops, ["log", "--first-parent", "--format=%T", `${base}..${BASE_REF}`]);
  return trees.split("\n").includes(tree);
}

/**
 * One catch-up of the behind PR at `c.head` (local HEAD must be it), after the fetch of
 * `treeOnMain`: decide by the files main changed and, when it changed one of the branch's, by a trial merge (`catchUpDecision`),
 * then update on GitHub's side or merge here. Returns the PR's head afterwards (`c.head` when
 * GitHub only lagged).
 */
function catchUpOnce(c, ops) {
  const local = gitOk(ops, ["rev-parse", "HEAD"]).trim();
  if (local !== c.head) {
    throw new Refusal(
      `local HEAD is ${local.slice(0, 7)}, not ${c.head.slice(0, 7)}, the head of PR #${c.pr} that ship watched`,
      NEXT,
    );
  }
  const base = gitOk(ops, ["merge-base", BASE_REF, "HEAD"]).trim();
  const main = gitOk(ops, ["rev-parse", BASE_REF]).trim();
  const files = ops.branchFiles();
  const upToDate = base === main;
  const mainFiles = upToDate ? [] : diffFiles(ops, base, main);
  const keyKept = overlapOf(files, mainFiles).length > 0 && keyKeptByMerge(ops);
  const decision = catchUpDecision({ upToDate, branchFiles: files, mainFiles, keyKept });
  if (decision.action === "wait") return c.head;
  if (decision.action === "merge-here") return mergeHere(c, ops, decision.overlap);
  if (decision.overlap.length > 0) {
    ops.say(
      `ship: main changed ${fileList(decision.overlap)} away from this branch's hunks; proofs and review stay current`,
    );
  }
  return updateOnGitHub(c, ops, files);
}

/** Whether GitHub shows an open PR behind main or in conflict with it. */
function isStale(view) {
  return view.state === "OPEN" && ["BEHIND", "DIRTY"].includes(view.mergeStateStatus);
}

function landedLine(pr, head) {
  return `ship: main already holds the exact tree of ${head.slice(0, 7)}; waiting for GitHub to show PR #${String(pr)} as merged`;
}

/**
 * Polls the PR until it merged (`mergeWaitDecision`). On the auto-merge path a behind PR is caught
 * up, at most `CATCH_UP_LIMIT` times; each new head restarts the merge clock. Once main holds the
 * head's exact tree (`treeOnMain`) it only waits, on the clock already running. A failed `gh pr
 * view` is read again within the merge deadline (`readJson`). Returns the head that merged.
 */
function waitForMerge(w, ops) {
  const args = ["pr", "view", String(w.pr), "-R", w.repo, "--json"];
  const catchUp = w.plan.arm === true;
  let head = w.head;
  let updates = 0;
  let landed = false;
  let since = ops.now();
  for (;;) {
    const deadline = since + MERGE_TIMEOUT_MS;
    const read = viewRead({ pr: w.pr, armed: catchUp, deadline, limitMs: MERGE_TIMEOUT_MS });
    const view = readJson([...args, "state,mergeStateStatus,reviewDecision"], read, ops);
    if (catchUp && !landed && isStale(view)) {
      landed = treeOnMain(ops, head);
      if (landed) ops.say(landedLine(w.pr, head));
    }
    const elapsedMs = ops.now() - since;
    const decision = mergeWaitDecision({ ...w, view, elapsedMs, updates, catchUp, landed });
    if (decision.action === "merged") return head;
    if (decision.action === "refuse") throw refusal(decision);
    if (decision.action === "update") {
      const next = catchUpOnce({ ...w, head, k: updates + 1 }, ops);
      if (next !== head) {
        head = next;
        updates += 1;
        since = ops.now();
        continue;
      }
    }
    ops.sleep(MERGE_POLL_MS);
  }
}

/**
 * Steps (8)–(9) of `ship` after the plan settled: wait for the checks on `w.head`; on the human path
 * return there (`{ path: "human" }`: no merge wait, no catch-up; the owner clicks "Update branch");
 * otherwise merge (`poll` mode) or wait for the armed auto-merge, catching up with main. `w`:
 * `{ repo, pr, url, branch, head, plan, mode }`. `ops`: `git(args)` → `{ code, stdout, out }` in the
 * checkout, `sleep(ms)`, `now()`, `say(line)`, `branchFiles()`, `mergeKeepsKey()` (a trial merge
 * of origin/main keeps the change key every record holds), `waitForChecks(sha)`,
 * `staticChecks()` → `{ green, failed }`, `rerunProofs()`, `disarm()`, `mergeNow()`.
 * Returns `{ path: "merged", head }` once merged.
 */
export function shipWait(w, ops) {
  const required = w.plan.wait === "required";
  ops.say(`ship: waiting for checks on ${w.url}${required ? " (required checks only)" : ""}`);
  ops.waitForChecks(w.head);
  if (w.plan.path === "human") return { path: "human" };
  ops.say("ship: checks green, waiting for merge");
  if (w.mode === "poll") ops.mergeNow();
  return { path: "merged", head: waitForMerge(w, ops) };
}
