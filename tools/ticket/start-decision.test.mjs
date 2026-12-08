import { describe, expect, it } from "vitest";
import {
  blockerStates,
  openBlockerNumbers,
  resumeNotice,
  startRefusal,
  startStatusDecision,
} from "./start-decision.mjs";

describe("blocker states", () => {
  const items = [
    { number: 4, state: "OPEN" },
    { number: 5, state: "CLOSED" },
  ];

  it("takes a tracked blocker's state from the items and looks up only an untracked one", () => {
    const asked = [];
    const lookup = (n) => {
      asked.push(n);
      return n === 12 ? "MERGED" : "OPEN";
    };
    const states = blockerStates([4, 5, 12, 13], items, lookup);
    expect([...states]).toEqual([
      [4, "OPEN"],
      [5, "CLOSED"],
      [12, "MERGED"],
      [13, "OPEN"],
    ]);
    expect(asked).toEqual([12, 13]);
    expect(openBlockerNumbers(states)).toEqual([4, 13]);
  });

  it("an open tracked blocker blocks without a lookup; none listed asks nothing", () => {
    const never = () => {
      throw new Error("no lookup");
    };
    expect(openBlockerNumbers(blockerStates([4], items, never))).toEqual([4]);
    expect(openBlockerNumbers(blockerStates([5], items, never))).toEqual([]);
    expect(blockerStates([], items, never).size).toBe(0);
  });
});

describe("start status", () => {
  const url = "https://github.com/o/r/pull/9";
  const pr = (checks) => ({ url, checks });

  it("Ready starts and sets In progress", () => {
    expect(startStatusDecision({ status: "Ready", pr: null })).toEqual({
      start: true,
      setStatus: true,
      disarm: false,
    });
  });

  it("In progress resumes without a status change", () => {
    expect(startStatusDecision({ status: "In progress", pr: null })).toEqual({
      start: true,
      setStatus: false,
      disarm: false,
    });
  });

  it("In review with a failing or a pending required check resumes and disarms", () => {
    for (const checks of [["pass", "fail"], ["pending", "pass"], ["cancel"], ["unknown"], []]) {
      expect(startStatusDecision({ status: "In review", pr: pr(checks) })).toEqual({
        start: true,
        setStatus: true,
        disarm: true,
      });
    }
  });

  it("In review without an open PR resumes", () => {
    expect(startStatusDecision({ status: "In review", pr: null })).toEqual({
      start: true,
      setStatus: true,
      disarm: false,
    });
  });

  it("In review with all required checks green refuses and names the PR URL", () => {
    for (const checks of [
      ["pass", "pass"],
      ["pass", "skipping"],
    ]) {
      expect(startStatusDecision({ status: "In review", pr: pr(checks) })).toEqual({
        start: false,
        cause: `awaiting human merge: ${url}`,
      });
    }
  });

  it("Backlog, Done and no status refuse", () => {
    for (const status of ["Backlog", "Done", null]) {
      const decision = startStatusDecision({ status, pr: null });
      expect(decision.start).toBe(false);
      expect(decision.cause).toContain(`status is "${status ?? "none"}"`);
    }
  });

  it("a main-red ticket starts from any status but still refuses a green In review PR", () => {
    for (const status of [null, "Backlog", "Done"]) {
      expect(startStatusDecision({ status, pr: null, mainRed: true })).toEqual({
        start: true,
        setStatus: true,
        disarm: false,
      });
    }
    expect(startStatusDecision({ status: "In review", pr: pr(["fail"]), mainRed: true })).toEqual({
      start: true,
      setStatus: true,
      disarm: true,
    });
    expect(
      startStatusDecision({ status: "In review", pr: pr(["pass"]), mainRed: true }).start,
    ).toBe(false);
  });
});

describe("resume notice", () => {
  it("names the branch and the count and lists the commits", () => {
    expect(resumeNotice("agent/7-x", ["b2 feat: two", "a1 feat: one"])).toBe(
      "resuming agent/7-x: 2 commits not on main\n  b2 feat: two\n  a1 feat: one",
    );
    expect(resumeNotice("agent/7-x", ["a1 feat: one"])).toBe(
      "resuming agent/7-x: 1 commit not on main\n  a1 feat: one",
    );
    expect(resumeNotice("agent/7-x", [])).toBe("resuming agent/7-x: 0 commits not on main");
  });

  it("lists at most 20 commits, the newest", () => {
    const commits = Array.from({ length: 25 }, (_, i) => `c${i} commit ${i}`);
    const lines = resumeNotice("agent/7-x", commits).split("\n");
    expect(lines[0]).toBe("resuming agent/7-x: 25 commits not on main (newest 20 shown)");
    expect(lines.slice(1)).toEqual(commits.slice(0, 20).map((c) => `  ${c}`));
  });
});

describe("startRefusal", () => {
  const PICK_ANOTHER = "pick another ticket: node tools/ticket.mjs next";
  const url = "https://github.com/o/r/pull/9";
  const addCommand = "gh issue edit 7 -R o/r --add-label status:backlog (or status:ready)";
  /** Everything `start` reads about a Ready ticket that may start, as `startRefusal` takes it. */
  const ready = {
    n: 7,
    repo: "o/r",
    issue: { number: 7, state: "OPEN", author: { is_bot: false, login: "AlxBiermann" } },
    authors: ["AlxBiermann", "agent[bot]"],
    codeOwner: "AlxBiermann",
    shared: false,
    lintErrors: [],
    item: { number: 7, status: "Ready" },
    mainRed: false,
    where: "the label tracker",
    addCommand,
    status: "Ready",
    pr: null,
    others: [{ number: 3 }],
    wip: 2,
    red: [],
    blockers: new Map(),
    dirty: false,
  };

  const rejected = [
    ["a closed issue", { issue: { number: 7, state: "CLOSED" } }, "#7 is closed", PICK_ANOTHER],
    [
      "ticket-lint errors",
      { lintErrors: ['missing section "## Goal"', "proof id P1 is used twice"] },
      '#7 fails ticket lint:\n  - missing section "## Goal"\n  - proof id P1 is used twice',
      "fix the body (gh issue edit 7 -R o/r --body-file <file>) or groom it with the groom-ticket skill",
    ],
    [
      "an untracked ticket",
      { item: null, status: null },
      "#7 is not on the label tracker",
      `add it as Ready (${addCommand}), or ${PICK_ANOTHER}`,
    ],
    [
      "Backlog",
      { status: "Backlog" },
      '#7: status is "Backlog"; start takes Ready, In progress, or In review with a red or pending PR',
      `groom it with the groom-ticket skill, or ${PICK_ANOTHER}`,
    ],
    [
      "another status (Done)",
      { status: "Done" },
      '#7: status is "Done"; start takes Ready, In progress, or In review with a red or pending PR',
      PICK_ANOTHER,
    ],
    [
      "In review with a green PR",
      { status: "In review", pr: { url, checks: ["pass", "skipping"] } },
      `#7: awaiting human merge: ${url}`,
      PICK_ANOTHER,
    ],
    [
      "the WIP limit",
      { others: [{ number: 3 }, { number: 4 }] },
      "WIP limit 2 reached: #3, #4 in progress",
      'finish it on its branch with node tools/ticket.mjs ship, or park it with node tools/ticket.mjs block <N> "<question>"',
    ],
    [
      "another open trusted main-red issue",
      { red: [{ number: 9, title: "main is red: abc1234" }] },
      "main is red (#9 main is red: abc1234)",
      "fix main first: node tools/ticket.mjs start 9",
    ],
    [
      "open blockers (their states as start read them)",
      {
        blockers: new Map([
          [4, "OPEN"],
          [5, "CLOSED"],
          [12, "OPEN"],
        ]),
      },
      "#7 is blocked by open #4, #12",
      `finish the blockers first, or ${PICK_ANOTHER}`,
    ],
    [
      "a dirty working tree",
      { dirty: true },
      "working tree is not clean",
      "commit or stash your changes, then start again",
    ],
  ];

  for (const [name, change, cause, next] of rejected) {
    it(`refuses ${name} with its next step`, () => {
      expect(startRefusal({ ...ready, ...change })).toEqual({ cause, next });
    });
  }

  const accepted = [
    ["Ready", {}],
    ["In progress", { status: "In progress", item: { number: 7, status: "In progress" } }],
    ["In review with a red PR", { status: "In review", pr: { url, checks: ["pass", "fail"] } }],
    ["In review with a pending PR", { status: "In review", pr: { url, checks: ["pending"] } }],
    ["In review without a PR", { status: "In review" }],
    ["an untracked trusted main-red issue", { item: null, status: null, mainRed: true }],
    [
      "blockers that are closed or merged",
      {
        blockers: new Map([
          [4, "CLOSED"],
          [12, "MERGED"],
        ]),
      },
    ],
  ];

  for (const [name, change] of accepted) {
    it(`accepts ${name}`, () => {
      expect(startRefusal({ ...ready, ...change })).toBeNull();
    });
  }

  it("refuses with the first reason in start's order", () => {
    const blockers = new Map([[4, "OPEN"]]);
    const closed = { issue: { number: 7, state: "MERGED" }, blockers, dirty: true };
    expect(startRefusal({ ...ready, ...closed })).toEqual({
      cause: "#7 is merged",
      next: PICK_ANOTHER,
    });
    const waiting = { status: "Backlog", others: [{ number: 3 }, { number: 4 }], dirty: true };
    expect(startRefusal({ ...ready, ...waiting }).cause).toContain('status is "Backlog"');
  });

  it("ends the check at the first field not read yet", () => {
    const { n, repo, issue } = ready;
    expect(startRefusal({ n, repo, issue, dirty: true })).toBeNull();
    expect(startRefusal({ ...ready, others: undefined, wip: undefined, dirty: true })).toBeNull();
    expect(startRefusal({ ...ready, dirty: undefined })).toBeNull();
    expect(startRefusal({ n, repo, issue: { number: 7, state: "CLOSED" } })?.cause).toBe(
      "#7 is closed",
    );
  });
});

describe("start's ticket author", () => {
  const OWNER = { is_bot: false, login: "alxbiermann" };
  const STRANGER = { is_bot: false, login: "stranger" };
  const APP = { is_bot: true, login: "app/agent" };
  const next =
    "the owner files its text as a new ticket of his own (node tools/ticket.mjs new <file.md> in his own terminal) and closes #7";
  /** What `start` has read of issue 7 by `author` once it has the trusted logins. */
  const read = (author, extra = {}) => ({
    n: 7,
    repo: "o/r",
    issue: { number: 7, state: "OPEN", author, labels: [], ...extra },
    authors: ["AlxBiermann", "agent[bot]"],
    codeOwner: "AlxBiermann",
    shared: false,
  });

  it("refuses an issue a stranger wrote before the lint, naming the author and the way out", () => {
    const state = { ...read(STRANGER), lintErrors: ['missing section "## Goal"'] };
    expect(startRefusal(state)).toEqual({
      cause: "#7 was written by @stranger, neither the code owner @AlxBiermann nor the agent App",
      next,
    });
  });

  it("refuses a self-labelled main-red issue and an issue without an author", () => {
    const labels = [{ name: "main-red" }];
    expect(startRefusal(read(STRANGER, { labels }))?.cause).toContain("@stranger");
    expect(startRefusal(read(undefined))?.cause).toContain("written by an unknown author");
  });

  it("under the shared identity refuses the App's issue and says why", () => {
    const shared = { ...read(APP), authors: ["AlxBiermann", "someone"], shared: true };
    expect(startRefusal(shared)).toEqual({
      cause:
        "#7 was written by @agent[bot], neither the code owner @AlxBiermann nor the agent App; under the shared identity the App's login is unknown, so a ticket the App wrote is refused too",
      next,
    });
  });

  it("lets the owner's, the App's and a trusted main-red issue through", () => {
    expect(startRefusal(read(OWNER))).toBeNull();
    expect(startRefusal(read(APP))).toBeNull();
    const actions = { is_bot: true, login: "app/github-actions" };
    expect(startRefusal(read(actions, { labels: [{ name: "main-red" }] }))).toBeNull();
  });
});
