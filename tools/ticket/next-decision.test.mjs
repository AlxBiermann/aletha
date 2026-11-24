import { describe, expect, it } from "vitest";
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
  const issue = (number, scope = `docs/${number}.md`, extra = {}) => ({
    number,
    title: `t${number}`,
    body: `## Scope\n\n- \`${scope}\`\n`,
    ...extra,
  });
  const never = (what) => () => {
    throw new Error(`${what} must not be read`);
  };

  /** `pickNext` on tracker `items` whose open issues are `issues`; `options` override inputs. */
  function pick(items, issues, options = {}) {
    const bodies = new Map(issues.map((open) => [open.number, open]));
    return pickNext({
      red: null,
      read: () => ({ items, bodies }),
      blocked: () => false,
      grooming: never("grooming"),
      tracker,
      prUrl: () => null,
      repo,
      ...options,
    });
  }

  it("a trusted main-red issue comes first, and the queue is never read", () => {
    const red = { number: 40, title: "main is red: abc1234" };
    const choice = pick([], [], { red, read: never("the queue"), blocked: never("a blocker") });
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
    const issues = [2, 3, 4, 5, 9].map((n) => issue(n));
    const asked = [];
    const blocked = (candidate) => {
      asked.push(candidate.number);
      return candidate.number !== 2;
    };
    const choice = pick(items, issues, { blocked });
    expect(asked).toEqual([9, 3, 5, 2]);
    expect(choice.pick.number).toBe(2);
    expect(choice.refusal).toBeNull();
    expect(pick(items, issues).pick.number).toBe(9);
  });

  it("skips a Ready ticket with an open blocker", () => {
    const items = [item(3, "Ready", "P0"), item(8, "Ready", "P1")];
    const blocked = (candidate) => candidate.number === 3;
    const choice = pick(items, [issue(3), issue(8)], { blocked });
    expect(choice).toEqual({ pick: issue(8), red: false, lines: [], refusal: null });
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
      issue(13),
    ];
    const asked = [];
    const blocked = (candidate) => {
      asked.push(candidate.number);
      return candidate.number === 3 || candidate.number === 13;
    };
    const choice = pick(items, [issue(3)], { blocked, grooming });
    expect(asked).toEqual([3, 13, 14]);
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
    const grooming = () => [issue(11, "x", { labels: [{ name: "needs-human" }] }), issue(12)];
    const blocked = (candidate) => candidate.number === 12;
    const choice = pick([item(11, "Backlog")], [], { blocked, grooming });
    expect(choice.pick).toBeNull();
    expect(choice.refusal).toEqual({
      cause: "nothing Ready and nothing to groom with closed blockers",
      next: "file new work with node tools/ticket.mjs new <file.md>, or ask the owner for priorities",
    });
  });
});
