import { describe, expect, it } from "vitest";
import { baselineAtDay, baselineViolations, parseBaseline } from "./index.ts";

describe("baseline violations", () => {
  it("sums every file and rule in either schema, not cleared rules or measured values", () => {
    const counts = { "a.ts": { complexity: 2, eqeqeq: 3 }, "b.ts": { eqeqeq: 4 } };
    const values = { "a.ts": { complexity: [13, 11] } };
    for (const baseline of [
      { schema: 1, counts },
      { schema: 2, counts, values },
    ]) {
      const parsed = parseBaseline({ ...baseline, cleared: ["max-lines"] });
      expect(baselineViolations(parsed.counts)).toBe(9);
    }
    expect(baselineViolations(new Map())).toBe(0);
  });

  it("carries the last point through day end, until a removal or replacement", () => {
    const points = [
      { committedAt: "2024-02-28T00:00:00Z", violations: 8 },
      { committedAt: "2024-02-28T23:59:59Z", violations: 6 },
      { committedAt: "2024-02-28T23:59:59Z", violations: 4 },
      { committedAt: "2024-03-01T00:00:00Z", violations: null },
      { committedAt: "2024-03-03T00:00:00Z", violations: 0 },
    ];
    expect(baselineAtDay([], "2024-02-28")).toBeNull();
    expect(baselineAtDay(points, "2024-02-27")).toBeNull();
    expect(baselineAtDay(points, "2024-02-28")).toBe(4);
    expect(baselineAtDay(points, "2024-02-29")).toBe(4);
    expect(baselineAtDay(points, "2024-03-01")).toBeNull();
    expect(baselineAtDay(points, "2024-03-02")).toBeNull();
    expect(baselineAtDay(points, "2024-03-03")).toBe(0);
  });
});
