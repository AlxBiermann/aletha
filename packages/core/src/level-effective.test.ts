import { describe, expect, it } from "vitest";
import { effectiveLevel } from "./index.ts";
import type { LevelPolicy } from "./index.ts";

const ON = "2026-12-10";
type Confirmation = NonNullable<Exclude<LevelPolicy, null | { unreadable: string }>["level"]>;

const confirmed = (level: number, at = "2026-12-01"): Confirmation => ({
  confirmed: level,
  confirmedBy: "alex",
  confirmedAt: at,
});

const override = (rule: string, grantedAt = "2026-12-05", until = "2026-12-15") => ({
  rule,
  grantedBy: "root",
  grantedAt,
  until,
  reason: "launch week",
  see: "docs/launch.md",
});

/** The level in force for a reached level (`capped`: by the demotion rule) under `policy`. */
const at = (reached: number | null, policy: LevelPolicy, on = ON, capped = false) =>
  effectiveLevel({
    evaluation: {
      reached,
      capped,
      assured: reached,
      unread: null,
      demotion: { triggered: capped },
    },
    policy,
    on,
  });

describe("level in force", () => {
  it("is the lower of the confirmed and the reached level", () => {
    expect(at(3, { level: confirmed(2) })).toMatchObject({
      level: 2,
      why: "confirmed by alex on 2026-12-01",
      proposed: 3,
    });
    expect(at(2, { level: confirmed(2) })).toMatchObject({ level: 2, proposed: null });
    expect(at(0, { level: confirmed(0) })).toMatchObject({ level: 0, proposed: null });
    expect(at(1, { level: confirmed(3) })).toMatchObject({
      level: 1,
      why: "level 3, confirmed by alex on 2026-12-01, is not covered: level 1 is reached",
      proposed: null,
    });
    expect(at(null, { level: confirmed(1) })).toMatchObject({
      level: null,
      why: "level 1, confirmed by alex on 2026-12-01, is not covered: no level is reached",
    });
  });

  it("is capped by a triggered demotion, which the reason names", () => {
    expect(at(2, { level: confirmed(3) }, ON, true)).toMatchObject({
      level: 2,
      why: "level 3, confirmed by alex on 2026-12-01, is not covered: the demotion rule caps it at level 2",
      proposed: null,
    });
  });

  it("is none while nothing is confirmed, whatever is reached, and the reached level is proposed", () => {
    for (const policy of [null, {}, { overrides: [] }]) {
      expect(at(3, policy)).toEqual({
        on: ON,
        level: null,
        why: "no level is confirmed in .aletha/policy.json",
        confirmed: null,
        override: null,
        proposed: 3,
        requiredChecksUnread: null,
      });
    }
    expect(at(0, null).proposed).toBe(0);
    expect(at(null, null).proposed).toBeNull();
  });

  it("does not hold on a day before the confirmation", () => {
    const policy = { level: confirmed(2, "2026-12-10") };
    expect(at(3, policy, "2026-12-09")).toMatchObject({
      level: null,
      why: "level 2 is confirmed only from 2026-12-10 on",
    });
    expect(at(3, policy, "2026-12-10").level).toBe(2);
  });

  it("is none for a policy that cannot be read, with the reason on one line and no proposal", () => {
    expect(at(3, { unreadable: "a\nb" })).toMatchObject({
      level: null,
      why: ".aletha/policy.json is not readable: a\\u{a}b",
      proposed: null,
    });
  });
});

describe("required checks that were not read", () => {
  const evaluation = {
    reached: 3,
    capped: false,
    assured: 0,
    unread: "GitHub did not say",
    demotion: { triggered: false },
  };
  const unread = (policy: LevelPolicy) => effectiveLevel({ evaluation, policy, on: ON });

  it("do not count for the level in force, which says so", () => {
    expect(unread({ level: confirmed(3) })).toMatchObject({
      level: 0,
      why: "level 3, confirmed by alex on 2026-12-01, is not covered: level 3 is reached, but only level 0 counts: the required checks are unread",
      proposed: null,
      requiredChecksUnread: "GitHub did not say",
    });
  });

  it("are named also where they change nothing, and only what they leave is proposed", () => {
    expect(unread({ level: confirmed(0) })).toMatchObject({
      level: 0,
      requiredChecksUnread: "GitHub did not say",
    });
    expect(unread(null)).toMatchObject({ level: null, proposed: 0 });
    expect(unread({ unreadable: "x" }).requiredChecksUnread).toBe("GitHub did not say");
  });
});

it("proposes no promotion while the demotion rule is triggered, also below its target", () => {
  const evaluation = { reached: 1, capped: false, assured: 1, unread: null };
  const at0 = (triggered: boolean) =>
    effectiveLevel({
      evaluation: { ...evaluation, demotion: { triggered } },
      policy: { level: confirmed(0) },
      on: ON,
    });
  expect([at0(true).proposed, at0(false).proposed]).toEqual([null, 1]);
  expect(at0(true).level).toBe(0);
});

describe("an override expires", () => {
  const policy = { level: confirmed(1), overrides: [override("level:3")] };

  it("raises the level from its first to its last day and not before or after", () => {
    const levels = ["2026-12-04", "2026-12-05", "2026-12-15", "2026-12-16"].map(
      (on) => at(2, policy, on).level,
    );
    expect(levels).toEqual([1, 3, 3, 1]);
  });

  it("is named in the result, with what holds without it", () => {
    expect(at(2, policy)).toMatchObject({
      override: policy.overrides[0],
      why: "override by root until 2026-12-15: launch week; without it 1: confirmed by alex on 2026-12-01",
      proposed: 2,
    });
    expect(at(2, policy, "2026-12-16").override).toBeNull();
    expect(at(null, { overrides: policy.overrides }).level).toBe(3);
  });

  it("does not lower a level, and of several the highest counts", () => {
    expect(at(4, { level: confirmed(4), overrides: [override("level:3")] })).toMatchObject({
      level: 4,
      override: null,
    });
    const both = { overrides: [override("level:3"), override("level:4"), override("level:2")] };
    expect(at(null, both)).toMatchObject({ level: 4, override: { rule: "level:4" } });
  });

  it("is about no level when its rule is anything else", () => {
    expect(at(2, { level: confirmed(1), overrides: [override("auto-merge")] }).level).toBe(1);
  });
});
