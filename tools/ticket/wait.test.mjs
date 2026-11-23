import { describe, expect, it } from "vitest";
import { shipPlan } from "./plan.mjs";
import {
  CATCH_UP_LIMIT,
  catchUpDecision,
  errorLine,
  fileList,
  mergeWaitDecision,
  mergedHereRefusal,
  overlapOf,
  readFailureDecision,
  recheckDecision,
  updateHeadRefusal,
  updateRefusal,
  watchCallDecision,
} from "./wait.mjs";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const behind = { state: "OPEN", mergeStateStatus: "BEHIND", reviewDecision: "APPROVED" };
const decide = (view, extra) =>
  mergeWaitDecision({ view, elapsedMs: 0, pr: 12, repo: "o/r", ...extra });

describe("mergeWaitDecision: catch up", () => {
  it("updates a behind PR on the auto-merge path while below the limit", () => {
    expect(CATCH_UP_LIMIT).toBe(3);
    for (let updates = 0; updates < CATCH_UP_LIMIT; updates += 1) {
      expect(decide(behind, { catchUp: true, updates })).toEqual({ action: "update" });
    }
  });

  it("refuses at the limit and keeps auto-merge armed", () => {
    const decision = decide(behind, { catchUp: true, updates: CATCH_UP_LIMIT });
    expect(decision).toEqual({
      action: "refuse",
      keepArmed: true,
      cause: "PR #12 fell behind main again after 3 updates by this ship",
      next: 'auto-merge stays armed and the ticket In review: PR #12 merges by itself once it is up to date and its checks are green (the owner may click "Update branch" on it); to watch it again once the other merges landed: node tools/ticket.mjs ship',
    });
  });

  it("refuses a behind PR off the auto-merge path, and a dirty one always, as before", () => {
    for (const [mergeStateStatus, catchUp] of [
      ["BEHIND", false],
      ["DIRTY", true],
      ["DIRTY", false],
    ]) {
      expect(decide({ ...behind, mergeStateStatus }, { catchUp, updates: 0 })).toEqual({
        action: "refuse",
        cause: "main moved: run `node tools/ticket.mjs ship` again",
        next: `PR #12 merge state is ${mergeStateStatus}; ship merges origin/main and pushes again`,
      });
    }
  });

  it("a merged PR is done and a clean one waits, whatever the count", () => {
    expect(decide({ ...behind, state: "MERGED" }, { catchUp: true, updates: 3 })).toEqual({
      action: "merged",
    });
    expect(decide({ ...behind, mergeStateStatus: "CLEAN" }, { catchUp: true })).toEqual({
      action: "wait",
    });
  });

  it("the merge deadline ends a wait that GitHub keeps reporting behind", () => {
    const elapsedMs = 15 * 60 * 1000 + 1;
    expect(decide(behind, { catchUp: true, updates: 0, elapsedMs })).toEqual({
      action: "refuse",
      cause: "PR #12 is not merged after 15 min",
      next: "inspect gh pr view 12 -R o/r (open review threads block the merge), then ship again",
    });
  });
});

describe("catchUpDecision", () => {
  it("waits when origin/main is already in HEAD (GitHub lags)", () => {
    expect(catchUpDecision({ upToDate: true, branchFiles: ["a"], mainFiles: [] })).toEqual({
      action: "wait",
    });
  });

  it("updates on GitHub when main changed none of the branch's files", () => {
    const input = { upToDate: false, branchFiles: ["tools/a.mjs"], mainFiles: ["docs/b.md"] };
    expect(catchUpDecision(input)).toEqual({ action: "update", overlap: [] });
  });

  it("merges here when main changed a file the branch changes and the merge does not keep the key, naming the files", () => {
    const input = {
      upToDate: false,
      branchFiles: ["tools/a.mjs", "docs/x.md", "b"],
      mainFiles: ["docs/x.md", "c", "b"],
    };
    expect(catchUpDecision(input)).toEqual({ action: "merge-here", overlap: ["b", "docs/x.md"] });
    expect(catchUpDecision({ ...input, keyKept: false })).toEqual({
      action: "merge-here",
      overlap: ["b", "docs/x.md"],
    });
  });

  it("clean merge in a shared file: updates on GitHub when the trial merge keeps the key, naming the shared files", () => {
    const input = {
      upToDate: false,
      branchFiles: ["tools/a.mjs", "docs/x.md"],
      mainFiles: ["docs/x.md", "c"],
      keyKept: true,
    };
    expect(catchUpDecision(input)).toEqual({ action: "update", overlap: ["docs/x.md"] });
  });

  it("overlapOf and fileList", () => {
    expect(overlapOf(["b", "a", "a"], ["a", "b", "z"])).toEqual(["a", "b"]);
    expect(fileList(["1", "2", "3", "4", "5", "6", "7"])).toBe("1, 2, 3, 4, 5 and 2 more");
    expect(fileList(["1", "2"])).toBe("1, 2");
  });
});

describe("recheckDecision after the update", () => {
  const green = { green: true, failed: [] };

  it("waits when evidence and review are green, also when the update changed a branch file", () => {
    expect(recheckDecision({ checks: green, overlap: [], pr: 12, sha: SHA })).toEqual({
      action: "wait",
    });
    // The key, not the file, decides: green means proofs and review are current on the new head.
    expect(recheckDecision({ checks: green, overlap: ["x"], pr: 12, sha: SHA })).toEqual({
      action: "wait",
    });
  });

  it("refuses when a check is red, naming the branch files the update changed", () => {
    const red = { green: false, failed: ["evidence", "review"] };
    const decision = recheckDecision({ checks: red, overlap: ["tools/a.mjs"], pr: 12, sha: SHA });
    expect(decision.action).toBe("refuse");
    expect(decision.cause).toBe(
      "main changed files this branch changes while GitHub updated PR #12 at 0123456 (tools/a.mjs; evidence, review red); auto-merge is cancelled",
    );
    expect(decision.next).toBe(
      "node tools/ticket.mjs ship re-runs the proofs; when gate:review is red, do a re-review round first (review-pr skill: send the reviewer the diff since the reviewed commit and name the hunks that came from main)",
    );
  });

  it("a red check without a changed branch file names the merge, not the files", () => {
    const red = { green: false, failed: ["evidence"] };
    expect(recheckDecision({ checks: red, overlap: [], pr: 12, sha: SHA }).cause).toBe(
      "the merge of main that GitHub made on PR #12 at 0123456 left evidence red; auto-merge is cancelled",
    );
  });
});

describe("mergedHereRefusal", () => {
  const cause =
    "main changed files this branch changes while PR #12 waited (tools/a.mjs); merged origin/main here (not pushed) and re-ran the proofs; auto-merge is cancelled";

  it("names the re-review round when review is red", () => {
    const checks = { green: false, failed: ["review"] };
    expect(mergedHereRefusal({ overlap: ["tools/a.mjs"], checks, pr: 12 })).toEqual({
      action: "refuse",
      cause,
      next: "the review record is stale: do a re-review round (review-pr skill: send the reviewer the diff since the reviewed commit and name the hunks from main in tools/a.mjs), then node tools/ticket.mjs ship",
    });
  });

  it("names other red checks, and a plain ship when both are green", () => {
    const evidence = { green: false, failed: ["evidence"] };
    expect(mergedHereRefusal({ overlap: ["tools/a.mjs"], checks: evidence, pr: 12 }).next).toBe(
      "fix evidence (pnpm gate names the fix), then node tools/ticket.mjs ship",
    );
    const green = { green: true, failed: [] };
    expect(mergedHereRefusal({ overlap: ["tools/a.mjs"], checks: green, pr: 12 }).next).toBe(
      "node tools/ticket.mjs ship pushes the merge",
    );
  });
});

describe("updateRefusal", () => {
  const body = '{"message":"x","documentation_url":"https://docs.github.com"}\n';

  it("422 because the head moved names the push", () => {
    const out = `${body}gh: expected head sha didn’t match current head ref. (HTTP 422)\n`;
    expect(updateRefusal({ out, pr: 12, head: SHA })).toEqual({
      action: "refuse",
      cause:
        "GitHub refused to update PR #12: its head is no longer 0123456 (gh: expected head sha didn’t match current head ref. (HTTP 422))",
      next: "someone pushed to the branch: fetch it and look at the new commits, then node tools/ticket.mjs ship",
    });
  });

  it("403 names the permissions; any other failure names ship", () => {
    const denied = `${body}gh: Resource not accessible by integration (HTTP 403)\n`;
    expect(updateRefusal({ out: denied, pr: 12, head: SHA })).toEqual({
      action: "refuse",
      cause:
        "GitHub refused to update PR #12 (gh: Resource not accessible by integration (HTTP 403))",
      next: 'the acting identity may not update the branch: an App needs Pull requests and Contents: Read and write (the owner grants them, checklist on #29); until then a re-ship fails the same way when main moves, so the owner clicks "Update branch" on PR #12, then node tools/ticket.mjs ship',
    });
    const conflict = `${body}gh: merge conflict between base and head (HTTP 422)\n`;
    expect(updateRefusal({ out: conflict, pr: 12, head: SHA }).next).toBe(
      "node tools/ticket.mjs ship merges origin/main here and names any conflict",
    );
    expect(updateRefusal({ out: "", pr: 12, head: SHA }).cause).toBe(
      "GitHub refused to update PR #12 (no output)",
    );
  });

  it("an accepted update whose head never appears", () => {
    expect(updateHeadRefusal({ pr: 12, repo: "o/r", head: SHA })).toEqual({
      action: "refuse",
      cause: "GitHub accepted the update of PR #12 but its head is still 0123456 after 2 min",
      next: "inspect gh pr view 12 -R o/r (a conflict GitHub finds after accepting shows as DIRTY), then node tools/ticket.mjs ship",
    });
  });
});

describe("shipPlan on a refusal", () => {
  const base = { hits: [], autoMerge: { enabled: true, mode: "native" }, protectedCheck: null };

  it("keeps armed: a refusal at the catch-up limit disarms nothing and stays In review", () => {
    const plan = shipPlan({ ...base, armed: true, refused: true, keepArmed: true });
    expect(plan).toMatchObject({ path: "refuse", disarm: false, status: "In review" });
  });

  it("keeps armed only on request: any other refusal disarms and goes back to In progress", () => {
    const plan = shipPlan({ ...base, armed: true, refused: true });
    expect(plan).toMatchObject({ path: "refuse", disarm: true, status: "In progress" });
    const merge = shipPlan({ ...base, armed: true, refused: true, mergeRefused: true });
    expect(merge).toMatchObject({ path: "refuse", disarm: true, status: "In review" });
  });
});

describe("read decisions: a failed call is no failed check (#190)", () => {
  const read = {
    what: "gh pr view failed",
    subject: "PR #12",
    again: "reading PR #12 again",
    deadline: 60_000,
    limitMs: 60_000,
    pr: 12,
    armed: true,
  };

  it("errorLine takes the first stderr line, else the last output line, else the exit code", () => {
    expect(errorLine({ code: 1, stderr: "\n  Post x: refused\nmore\n", out: "table" })).toBe(
      "Post x: refused",
    );
    expect(errorLine({ code: 1, stderr: "", out: "a\nb\n" })).toBe("b");
    expect(errorLine({ code: 7 })).toBe("exit 7");
  });

  it("readFailureDecision retries before the deadline and keeps auto-merge armed after it", () => {
    expect(readFailureDecision({ read, error: "boom", now: 59_999 })).toEqual({
      action: "retry",
      line: "ship: gh pr view failed (boom); reading PR #12 again",
    });
    expect(readFailureDecision({ read, error: "boom", now: 60_000 })).toEqual({
      action: "refuse",
      cause: "could not read PR #12 within 1 min: gh pr view failed (boom)",
      next: "auto-merge on PR #12 stays armed and the ticket In review; once GitHub answers again: node tools/ticket.mjs ship",
      keepArmed: true,
    });
    const unarmed = { ...read, armed: false, limitMs: 90_000 };
    expect(readFailureDecision({ read: unarmed, error: "boom", now: 60_000 })).toMatchObject({
      cause: "could not read PR #12 within 90 s: gh pr view failed (boom)",
      next: "this ship leaves the PR as it is and the ticket In review; once GitHub answers again: node tools/ticket.mjs ship",
    });
  });

  it("watchCallDecision: only the list says a check failed", () => {
    expect(watchCallDecision({ code: 1, listed: { buckets: ["pending", "pending"] } })).toBe(
      "unread",
    );
    expect(watchCallDecision({ code: 1, listed: { buckets: ["pass", "fail"] } })).toBe("red");
    expect(watchCallDecision({ code: 0, listed: { buckets: ["neutral"] } })).toBe("red");
    expect(watchCallDecision({ code: 0, listed: { error: "gh: Bad Gateway (HTTP 502)" } })).toBe(
      "unread",
    );
    expect(watchCallDecision({ code: 1, listed: { error: "boom" } })).toBe("unread");
    expect(watchCallDecision({ code: 0, listed: { buckets: ["pass", "cancel"] } })).toBe("judge");
    expect(watchCallDecision({ code: 1, listed: { buckets: ["pass"] } })).toBe("unread");
  });
});
