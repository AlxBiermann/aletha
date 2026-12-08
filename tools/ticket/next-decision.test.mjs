import { describe, expect, it } from "vitest";
import { trustedAuthor } from "./github.mjs";
import { pickNext } from "./next-decision.mjs";

describe("pickNext", () => {
  const PRIORITIES = ["P0", "P1", "P2"];
  // The tracker's Priority rank as both adapters give it: board order, unset last.
  const tracker = {
    rank: (field, name) => {
      const index = PRIORITIES.indexOf(name);
      return index === -1 ? Number.MAX_SAFE_INTEGER : index;
    },
  };
  const repo = "o/r";
  const item = (number, status, priority = null, state = "OPEN") => ({
    number,
    status,
    priority,
    state,
  });
  const OWNER = { is_bot: false, login: "AlxBiermann" };
  const STRANGER = { is_bot: false, login: "stranger" };
  const APP = { is_bot: true, login: "app/agent" };
  /** The trusted logins as `next` builds them: the code owner and the App's bot. */
  const trusted = (candidate) => trustedAuthor(candidate, ["AlxBiermann", "agent[bot]"]);
  const issue = (number, scope = `docs/${number}.md`, extra = {}) => ({
    number,
    title: `t${number}`,
    body: `## Scope\n\n- \`${scope}\`\n`,
    author: OWNER,
    ...extra,
  });
  /** Issue `number` whose `## Blocked by` lists `blockers`. */
  const blockedIssue = (number, blockers, extra = {}) => {
    const plain = issue(number, undefined, extra);
    const list = blockers.map((n) => `#${n}`).join(", ");
    return { ...plain, body: `${plain.body}\n## Blocked by\n\n${list}\n` };
  };
  const never = (what) => () => {
    throw new Error(`${what} must not be read`);
  };
  /** A lookup of untracked blockers answering from `states`, recording each number asked. */
  const lookupOf = (states) => {
    const asked = [];
    const blockerState = (n) => {
      asked.push(n);
      return states[n] ?? "OPEN";
    };
    return { asked, blockerState };
  };

  /** `pickNext` on tracker `items` whose open issues are `issues`; `options` override inputs. */
  function pick(items, issues, options = {}) {
    const bodies = new Map(issues.map((open) => [open.number, open]));
    return pickNext({
      red: null,
      read: () => ({ items, bodies }),
      trusted,
      blockerState: never("an untracked blocker"),
      grooming: never("grooming"),
      tracker,
      prUrl: () => null,
      repo,
      ...options,
    });
  }

  it("a trusted main-red issue comes first, and the queue is never read", () => {
    const red = { number: 40, title: "main is red: abc1234" };
    const choice = pick([], [], { red, read: never("the queue") });
    expect(choice).toEqual({ pick: red, red: true, lines: [], refusal: null });
  });

  it("takes Ready tickets by priority before number, unset priority last", () => {
    const items = [
      item(2, "Ready"),
      item(5, "Ready", "P1"),
      item(3, "Ready", "P1"),
      item(9, "Ready", "P0"),
      item(4, "Backlog", "P0"),
      item(6, "Ready", "P0", "CLOSED"),
    ];
    const blocked = [blockedIssue(3, [30]), issue(4), blockedIssue(5, [50]), blockedIssue(9, [90])];
    const { asked, blockerState } = lookupOf({});
    const choice = pick(items, [issue(2), ...blocked], { blockerState });
    expect(asked).toEqual([90, 30, 50]);
    expect(choice.pick.number).toBe(2);
    expect(choice.refusal).toBeNull();
    expect(
      pick(
        items,
        [2, 3, 4, 5, 9].map((n) => issue(n)),
      ).pick.number,
    ).toBe(9);
  });

  it("skips a Ready ticket with an open untracked blocker", () => {
    const items = [item(3, "Ready", "P0"), item(8, "Ready", "P1")];
    const { blockerState } = lookupOf({});
    const choice = pick(items, [blockedIssue(3, [4]), issue(8)], { blockerState });
    expect(choice).toEqual({ pick: issue(8), red: false, lines: [], refusal: null });
  });

  it("judges a tracked blocker from the items, without a lookup: a closed one ends", () => {
    const items = [item(3, "Ready", "P0"), item(30, "Done", null, "CLOSED")];
    const choice = pick(items, [blockedIssue(3, [30])]);
    expect(choice.pick.number).toBe(3);
  });

  it("an open tracked blocker still blocks, without a lookup", () => {
    const items = [item(3, "Ready", "P0"), item(8, "Ready", "P1"), item(31, "Backlog")];
    const choice = pick(items, [blockedIssue(3, [31]), issue(8)]);
    expect(choice.pick.number).toBe(8);
  });

  it("looks up each untracked blocker once per judgment: closed and merged end it", () => {
    const items = [item(3, "Ready", "P0"), item(30, "Backlog", null, "CLOSED")];
    const { asked, blockerState } = lookupOf({ 40: "CLOSED", 41: "MERGED" });
    const choice = pick(items, [blockedIssue(3, [30, 40, 41])], { blockerState });
    expect(choice.pick.number).toBe(3);
    expect(asked).toEqual([40, 41]);
  });

  it("refuses with the overlap refusal when every candidate overlaps work in flight", () => {
    const items = [item(7, "Ready", "P0"), item(20, "In review")];
    const prUrl = (n) => (n === 20 ? "https://example.invalid/pull/21" : null);
    const choice = pick(items, [issue(7, "tools/ticket.mjs"), issue(20, "tools/**")], { prUrl });
    expect(choice.pick).toBeNull();
    expect(choice.lines).toEqual([
      "skip #7 t7: Scope overlaps #20 (In review, https://example.invalid/pull/21) on `tools/ticket.mjs` ∩ `tools/**`",
    ]);
    expect(choice.refusal).toEqual({
      cause: "every Ready ticket with closed blockers overlaps work in flight (skipped: #7)",
      next: 'wait until the tickets in flight named above merge, or start one anyway: node tools/ticket.mjs start <N> --allow-overlap "<reason>"',
    });
  });

  it("names the ticket to groom when nothing Ready can start: by priority, without needs-human or open blockers", () => {
    const items = [item(3, "Ready", "P0"), item(11, "Backlog", "P2"), item(12, "Backlog", "P0")];
    items.push(item(13, "Backlog", "P1"), item(14, "Backlog", "P1"));
    const grooming = () => [
      issue(11),
      issue(12, "x", { labels: [{ name: "needs-human" }] }),
      issue(14),
      blockedIssue(13, [61]),
    ];
    const { asked, blockerState } = lookupOf({});
    const choice = pick(items, [blockedIssue(3, [60])], { blockerState, grooming });
    expect(asked).toEqual([60, 61]);
    expect(choice).toEqual({
      pick: null,
      red: false,
      lines: [],
      refusal: {
        cause: "nothing Ready with closed blockers on the board",
        next: "run the groom-ticket skill on #14 (t14)",
      },
    });
  });

  it("refuses when nothing is Ready and nothing can be groomed", () => {
    const grooming = () => [
      issue(11, "x", { labels: [{ name: "needs-human" }] }),
      blockedIssue(12, [62]),
    ];
    const { blockerState } = lookupOf({});
    const choice = pick([item(11, "Backlog")], [], { blockerState, grooming });
    expect(choice.pick).toBeNull();
    expect(choice.refusal).toEqual({
      cause: "nothing Ready and nothing to groom with closed blockers",
      next: "file new work with node tools/ticket.mjs new <file.md>, or ask the owner for priorities",
    });
  });

  const strangerSkip = (n) =>
    `skip #${n} t${n}: written by @stranger, neither the code owner nor the agent App; the owner files its text as his own ticket`;

  it("skips a Ready ticket a stranger wrote, naming the author, and picks the owner's next one", () => {
    const items = [item(3, "Ready", "P0"), item(8, "Ready", "P1")];
    const choice = pick(items, [issue(3, undefined, { author: STRANGER }), issue(8)]);
    expect(choice).toEqual({ pick: issue(8), red: false, lines: [strangerSkip(3)], refusal: null });
  });

  it("does not refuse for an overlap when only a stranger wrote a Ready ticket", () => {
    const items = [item(3, "Ready", "P0"), item(11, "Backlog", "P1")];
    const grooming = () => [issue(11)];
    const choice = pick(items, [issue(3, undefined, { author: STRANGER })], { grooming });
    expect(choice.pick).toBeNull();
    expect(choice.lines).toEqual([strangerSkip(3)]);
    expect(choice.refusal).toEqual({
      cause: "nothing Ready with closed blockers on the board",
      next: "run the groom-ticket skill on #11 (t11)",
    });
  });

  it("grooming pick skips a stranger's issue and names the App's one", () => {
    const items = [item(11, "Backlog", "P0"), item(12, "Backlog", "P1"), item(13, "Backlog")];
    const grooming = () => [
      issue(11, "x", { author: STRANGER }),
      issue(12, "x", { author: undefined }),
      issue(13, "x", { author: APP }),
    ];
    const choice = pick(items, [], { grooming });
    expect(choice.lines).toEqual([
      strangerSkip(11),
      "skip #12 t12: written by an unknown author, neither the code owner nor the agent App; the owner files its text as his own ticket",
    ]);
    expect(choice.refusal).toEqual({
      cause: "nothing Ready with closed blockers on the board",
      next: "run the groom-ticket skill on #13 (t13)",
    });
  });
});
