import { describe, expect, it } from "vitest";
import { budgetLeft, budgetRefusal, openRuns, parseAutomations } from "./index.ts";
import type { AuditEntry, AutomationName } from "./index.ts";

const CONFIG = parseAutomations({
  schema: 1,
  agent: { command: ["claude"], timeoutMinutes: 5 },
  budget: { perRunTokens: 1000, perDayTokens: 5000 },
  automations: {
    maps: { enabled: true, budget: { perRunTokens: 400, perDayTokens: 2000 } },
    cleanup: { enabled: true },
  },
});
const DAY = "2026-12-22";

function line(change: Partial<AuditEntry>): AuditEntry {
  return {
    schema: 1,
    at: `${DAY}T10:00:00.000Z`,
    run: "1.1",
    automation: "maps",
    action: "agent-run",
    subject: "#1",
    head: null,
    level: null,
    policy: "b".repeat(64),
    outcome: "intended",
    reason: "x",
    ...change,
  };
}

/** The two lines of a run that reported `tokens`. */
function reported(run: string, automation: AutomationName, tokens: number): AuditEntry[] {
  return [line({ run, automation }), line({ run, automation, outcome: "done", tokens })];
}

function left(log: AuditEntry[], automation: AutomationName = "maps", on = DAY) {
  const { used, left: rest } = budgetLeft({ config: CONFIG, log, automation, on }) ?? {};
  return { used, left: rest };
}

describe("budget left", () => {
  it("is what the day's runs did not use, whatever their outcome", () => {
    const failed = line({ run: "2.1", outcome: "failed", tokens: 250 });
    const log = [...reported("1.1", "maps", 100), line({ run: "2.1" }), failed];
    expect(left(log)).toEqual({ used: 350, left: 1650 });
  });

  it("counts a run that never reported its tokens with its whole limit", () => {
    expect(left([line({})])).toEqual({ used: 400, left: 1600 });
    const crashed = [line({}), line({ outcome: "failed" })];
    expect(left(crashed)).toEqual({ used: 400, left: 1600 });
    expect(left([line({ outcome: "failed" })])).toEqual({ used: 400, left: 1600 });
  });

  it("is shared by two automations, each also within its own day", () => {
    const log = [...reported("1.1", "maps", 300), ...reported("2.1", "cleanup", 4200)];
    expect(left(log, "cleanup")).toEqual({ used: 4200, left: 500 });
    expect(left(log, "maps")).toEqual({ used: 300, left: 500 });
  });

  it("counts a run on the day it started, and lines of other actions never", () => {
    const start = line({ at: "2026-12-21T23:59:00.000Z" });
    const end = line({ at: `${DAY}T00:10:00.000Z`, outcome: "done", tokens: 390 });
    const refused = line({ action: "refuse", outcome: "done" });
    expect(left([start, end, refused])).toEqual({ used: 0, left: 2000 });
    expect(left([start, end], "maps", "2026-12-21")).toEqual({ used: 390, left: 1610 });
  });

  it("tells two attempts of one run apart, and never falls below zero", () => {
    const log = [
      line({}),
      line({ run: "1.2" }),
      line({ run: "1.2", outcome: "done", tokens: 9000 }),
    ];
    expect(left(log)).toEqual({ used: 9400, left: 0 });
  });
});

describe("the budget refuses to start a run", () => {
  it("that would not fit as a whole, with the numbers", () => {
    const at = (tokens: number) => {
      const log = reported("1.1", "maps", tokens);
      const budget = budgetLeft({ config: CONFIG, log, automation: "maps", on: DAY });
      return budget === null ? "no budget" : budgetRefusal(budget);
    };
    expect(at(1600)).toBeNull();
    expect(at(1601)).toBe("day budget: 399 of 2000 tokens left on 2026-12-22, a run may use 400");
  });
});

describe("openRuns", () => {
  const A = "a".repeat(40);
  const key = { run: "1.1", automation: "maps", subject: "#1", head: A } as const;

  it("finds the starts of exactly this run and commit that have no outcome", () => {
    const start = line({ head: A });
    expect(openRuns([start], key, DAY)).toEqual([start]);
    expect(openRuns([start], { ...key, run: "1.2" }, DAY)).toEqual([]);
    expect(openRuns([start], { ...key, subject: "#2" }, DAY)).toEqual([]);
    expect(openRuns([start, line({ head: A, outcome: "failed" })], key, DAY)).toEqual([]);
    expect(openRuns([line({ head: A, action: "refuse", outcome: "done" })], key, DAY)).toEqual([]);
  });

  it("is not blocked by an older open line of another commit, nor closed by its outcome", () => {
    const old = line({ head: "c".repeat(40) });
    const fresh = line({ head: A });
    const ended = line({ head: "c".repeat(40), outcome: "failed", tokens: 1 });
    expect(openRuns([old, fresh], key, DAY)).toEqual([fresh]);
    expect(openRuns([old, fresh, ended], key, DAY)).toEqual([fresh]);
  });

  it("takes a local line only on its own day, and one of Actions over midnight", () => {
    const local = line({ head: A, run: "local" });
    expect(openRuns([local], { ...key, run: "local" }, DAY)).toEqual([local]);
    expect(openRuns([local], { ...key, run: "local" }, "2026-12-23")).toEqual([]);
    expect(openRuns([line({ head: A })], key, "2026-12-23")).toHaveLength(1);
  });
});
