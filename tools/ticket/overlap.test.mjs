import { describe, expect, it } from "vitest";
import {
  checksOverlap,
  inFlightItems,
  nextChoice,
  nextOverlapRefusal,
  overlapScope,
  startOverlap,
  withScopes,
  worktreeStartArgs,
} from "./overlap.mjs";

const REPO = "o/r";

/** A ticket body whose `## Scope` is `scope` (null: no Scope section). */
function body(scope) {
  const parts = ["## Goal\n\nA goal.", "## Proof criteria\n\n- [ ] **P1** a behavior"];
  if (scope !== null) parts.push(`## Scope\n\n${scope}`);
  parts.push("## Blocked by\n\nnone");
  return parts.join("\n\n");
}

const item = (number, status, state = "OPEN") => ({ number, status, state, title: `t${number}` });

/** Tickets in flight from `[number, status, scope]`, as `withScopes` builds them. */
function flights(...tickets) {
  const bodies = new Map(tickets.map(([n, , scope]) => [n, { number: n, body: body(scope) }]));
  return withScopes(inFlightItems(tickets.map(([n, status]) => item(n, status))), bodies);
}

const PRS = { 20: "https://github.com/o/r/pull/21" };
const prUrl = (n) => PRS[n] ?? null;
const ready = (number, scope) => ({ number, title: `ready ${number}`, body: body(scope) });

function choose({ red = null, queue, blocked = () => false }) {
  return nextChoice({ red, queue: () => queue, stranger: () => null, blocked, prUrl, repo: REPO });
}

describe("next overlap", () => {
  it("skips a candidate that overlaps a ticket in review, with one line, and picks the next", () => {
    const choice = choose({
      queue: {
        ready: [ready(1, "- `tools/ticket/*.mjs`"), ready(2, "- `docs/x.md`")],
        flights: flights([20, "In review", "- `tools/ticket/scope.mjs`\n- `tools/ticket.mjs`"]),
      },
    });
    expect(choice.pick.number).toBe(2);
    expect(choice.lines).toEqual([
      "skip #1 ready 1: Scope overlaps #20 (In review, https://github.com/o/r/pull/21) on `tools/ticket/*.mjs` ∩ `tools/ticket/scope.mjs`",
    ]);
    expect(choice.skipped).toEqual([1]);
  });

  it("names every overlapping ticket in flight, in progress without a PR too", () => {
    const choice = choose({
      queue: {
        ready: [ready(1, "- `tools/**`")],
        flights: flights(
          [20, "In review", "- `tools/a.mjs`\n- `tools/b.mjs`"],
          [30, "In progress", "- `tools/c.mjs`"],
        ),
      },
    });
    expect(choice.pick).toBeNull();
    expect(choice.lines).toEqual([
      "skip #1 ready 1: Scope overlaps #20 (In review, https://github.com/o/r/pull/21) on `tools/**` ∩ `tools/a.mjs`, `tools/**` ∩ `tools/b.mjs`; #30 (In progress, no PR) on `tools/**` ∩ `tools/c.mjs`",
    ]);
  });

  it("refuses with the overlap message when every Ready candidate with closed blockers is skipped", () => {
    const choice = choose({
      queue: {
        ready: [ready(1, "- `a/**`"), ready(2, "- `b/x`"), ready(3, "- `a/b`")],
        flights: flights([30, "In progress", "- `a/**`\n- `b/*`"]),
      },
      blocked: (issue) => issue.number === 3,
    });
    expect(choice.pick).toBeNull();
    expect(choice.skipped).toEqual([1, 2]);
    expect(nextOverlapRefusal(choice.skipped)).toEqual({
      cause: "every Ready ticket with closed blockers overlaps work in flight (skipped: #1, #2)",
      next: 'wait until the tickets in flight named above merge, or start one anyway: node tools/ticket.mjs start <N> --allow-overlap "<reason>"',
    });
  });

  it("picks a trusted main-red issue first without reading the queue", () => {
    const red = { number: 99, title: "main is red: abc1234" };
    const choice = nextChoice({
      red,
      queue: () => {
        throw new Error("queue read");
      },
      blocked: () => true,
      prUrl,
      repo: REPO,
    });
    expect(choice).toEqual({ pick: red, red: true, lines: [], skipped: [] });
  });

  it("treats an unparseable Scope in flight as ** and warns once with the rewrite command", () => {
    const choice = choose({
      queue: {
        ready: [ready(1, "- `x.md`"), ready(2, "- `y.md`")],
        flights: flights([30, "In progress", "Whatever the change needs."]),
      },
    });
    expect(choice.pick).toBeNull();
    expect(choice.lines).toEqual([
      'warning: #30 has no machine-readable Scope ("## Scope" line "Whatever the change needs." is not "- `<glob>` [note]"); treated as overlapping everything. Rewrite it: gh issue edit 30 -R o/r --body-file <file>',
      "skip #1 ready 1: Scope overlaps #30 (In progress, no PR) on `x.md` ∩ `**`",
      "skip #2 ready 2: Scope overlaps #30 (In progress, no PR) on `y.md` ∩ `**`",
    ]);
  });

  it("treats a candidate without a Scope as **, startable while nothing is in flight", () => {
    const legacy = ready(1, null);
    expect(overlapScope(legacy.body)).toEqual({
      entries: [{ glob: "**", shared: false, note: "" }],
      problem: 'no "## Scope" section',
    });
    const busy = choose({
      queue: { ready: [legacy], flights: flights([30, "In review", "- `docs/x.md` shared: row"]) },
    });
    expect(busy.pick).toBeNull();
    expect(busy.lines[0]).toMatch(/^warning: #1 has no machine-readable Scope \(no "## Scope"/);
    expect(busy.lines[1]).toBe(
      "skip #1 ready 1: Scope overlaps #30 (In review, no PR) on `**` ∩ `docs/x.md`",
    );
    const alone = choose({ queue: { ready: [legacy], flights: [] } });
    expect(alone.pick).toBe(legacy);
    expect(alone.lines).toEqual([]);
  });

  it("counts only open In progress and In review tickets as occupants", () => {
    const items = [
      item(1, "Ready"),
      item(2, "Backlog"),
      item(3, "In progress"),
      item(4, "In review"),
      item(5, "In review", "CLOSED"),
      item(6, "Done", "CLOSED"),
    ];
    expect(inFlightItems(items).map((i) => i.number)).toEqual([3, 4]);
    expect(inFlightItems(items, 3).map((i) => i.number)).toEqual([4]);
    const choice = choose({
      queue: {
        ready: [ready(1, "- `**`")],
        flights: withScopes(inFlightItems([item(2, "Backlog"), item(7, "Ready")]), new Map()),
      },
    });
    expect(choice.pick.number).toBe(1);
  });

  it("lets two shared entries through and stops shared against plain", () => {
    const flight = flights([30, "In progress", "- `.aletha/baseline.json` shared: lowered"]);
    const shared = choose({
      queue: { ready: [ready(1, "- `.aletha/baseline.json` shared: lowered")], flights: flight },
    });
    expect(shared.pick.number).toBe(1);
    const plain = choose({ queue: { ready: [ready(1, "- `.aletha/**`")], flights: flight } });
    expect(plain.pick).toBeNull();
  });
});

describe("start overlap", () => {
  const issue = { number: 7, body: body("- `tools/ticket.mjs`\n- `AGENTS.md`") };
  const inFlight = flights(
    [20, "In review", "- `tools/**`"],
    [30, "In progress", "- `AGENTS.md`\n- `docs/x.md`"],
  );

  it("refuses a Ready ticket naming each ticket in flight, its PR and the overlapping globs", () => {
    const verdict = startOverlap({
      issue,
      flights: inFlight,
      reason: undefined,
      prUrl,
      repo: REPO,
    });
    expect(verdict.comment).toBeNull();
    expect(verdict.warnings).toEqual([]);
    expect(verdict.refusal).toEqual({
      cause: [
        "#7's Scope overlaps work in flight:",
        "  #20 (In review, https://github.com/o/r/pull/21) on `tools/ticket.mjs` ∩ `tools/**`",
        "  #30 (In progress, no PR) on `AGENTS.md` ∩ `AGENTS.md`",
      ].join("\n"),
      next: 'wait until those tickets merge (or are parked with block), or pick another ticket: node tools/ticket.mjs next; to start anyway: node tools/ticket.mjs start 7 --allow-overlap "<reason>"',
    });
  });

  it("is lifted by a reason: the comment names the pairs and the reason, the PRs are not read", () => {
    const verdict = startOverlap({
      issue,
      flights: inFlight,
      reason: "the owner wants both today",
      prUrl: () => {
        throw new Error("PR read");
      },
      repo: REPO,
    });
    expect(verdict.refusal).toBeNull();
    expect(verdict.comment).toBe(
      [
        "Started with overlapping Scope: #20 `tools/ticket.mjs` ∩ `tools/**`; #30 `AGENTS.md` ∩ `AGENTS.md`",
        "Reason: the owner wants both today",
      ].join("\n"),
    );
  });

  it("neither refuses nor comments without an overlap", () => {
    const disjoint = { number: 7, body: body("- `packages/cli/src/map/**`") };
    expect(
      startOverlap({ issue: disjoint, flights: inFlight, reason: "x", prUrl, repo: REPO }),
    ).toEqual({ warnings: [], refusal: null, comment: null });
  });

  it("warns about an unparseable Scope of the ticket itself and refuses next to work in flight", () => {
    const legacy = { number: 7, body: body("`tools/a.mjs`, `tools/b.mjs`") };
    const verdict = startOverlap({ issue: legacy, flights: inFlight, prUrl, repo: REPO });
    expect(verdict.warnings).toHaveLength(1);
    expect(verdict.warnings[0]).toMatch(
      /^warning: #7 has no machine-readable Scope \(.*\); treated as overlapping everything\. Rewrite it: gh issue edit 7 -R o\/r --body-file <file>$/,
    );
    expect(verdict.refusal.cause).toContain(
      "#20 (In review, https://github.com/o/r/pull/21) on `**` ∩ `tools/**`",
    );
    expect(verdict.refusal.cause).toContain(
      "#30 (In progress, no PR) on `**` ∩ `AGENTS.md`, `**` ∩ `docs/x.md`",
    );
  });

  it("checks only a Ready ticket that is no main-red issue: not a resume, not main-red", () => {
    expect(checksOverlap({ status: "Ready", mainRed: false })).toBe(true);
    expect(checksOverlap({ status: "In progress", mainRed: false })).toBe(false);
    expect(checksOverlap({ status: "In review", mainRed: false })).toBe(false);
    expect(checksOverlap({ status: "Ready", mainRed: true })).toBe(false);
    expect(checksOverlap({ status: null, mainRed: true })).toBe(false);
  });

  it("passes the reason on to the worktree's own start, and nothing without one", () => {
    expect(worktreeStartArgs(7, undefined)).toEqual(["start", "7"]);
    expect(worktreeStartArgs(7, "the owner wants both")).toEqual([
      "start",
      "7",
      "--allow-overlap",
      "the owner wants both",
    ]);
  });
});
