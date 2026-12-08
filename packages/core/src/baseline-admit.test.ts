import { describe, expect, it } from "vitest";
import { admitAddedCounts, admitAddedValues, compareCounts, configAdded } from "./index.ts";
import type { LintReport, MeasuredValues, ViolationCounts } from "./index.ts";

const nested = <T>(entries: Record<string, Record<string, T>>) =>
  new Map(Object.entries(entries).map(([file, rules]) => [file, new Map(Object.entries(rules))]));
const counts = (entries: Record<string, Record<string, number>>): ViolationCounts =>
  nested(entries);
const values = (entries: Record<string, Record<string, number[]>>): MeasuredValues =>
  nested(entries);
const report = (
  countEntries: Record<string, Record<string, number>>,
  valueEntries: Record<string, Record<string, number[]>> = {},
): LintReport => ({ counts: counts(countEntries), values: values(valueEntries) });

/** The grown changes of `now` against the baseline counts `allowed`, split by what `now` adds over `before`. */
function admit(
  now: Record<string, Record<string, number>>,
  before: Record<string, Record<string, number>>,
  allowed: Record<string, Record<string, number>>,
) {
  const added = configAdded(report(now), report(before));
  return admitAddedCounts(compareCounts(counts(now), counts(allowed)).grown, added.counts);
}

describe("configAdded and admitAddedCounts", () => {
  it("admits per file and rule only what the previous config adds", () => {
    const added = configAdded(
      report({ "a.ts": { "max-lines": 1, eqeqeq: 2 }, "b.ts": { "no-var": 3 } }),
      report({ "a.ts": { eqeqeq: 2 }, "c.ts": { "max-lines": 1 } }),
    );
    expect(added.counts).toEqual(counts({ "a.ts": { "max-lines": 1 }, "b.ts": { "no-var": 3 } }));
    // A known rule's new file, a rule only in the new config, and a rise smaller than what it adds.
    expect(
      admit(
        { "a.ts": { "max-lines": 1 }, "b.ts": { "no-var": 3 }, "d.ts": { complexity: 4 } },
        { "d.ts": { complexity: 1 } },
        { "c.ts": { "max-lines": 1 }, "d.ts": { complexity: 2 } },
      ),
    ).toEqual({
      admitted: [
        { file: "a.ts", rule: "max-lines", current: 1, allowed: 0 },
        { file: "b.ts", rule: "no-var", current: 3, allowed: 0 },
        { file: "d.ts", rule: "complexity", current: 4, allowed: 2 },
      ],
      refused: [],
    });
  });

  it("refuses a rise the previous config also reports", () => {
    // Both runs report the third eqeqeq: the code grew, not the config.
    expect(
      admit({ "a.ts": { eqeqeq: 3 } }, { "a.ts": { eqeqeq: 3 } }, { "a.ts": { eqeqeq: 2 } }),
    ).toEqual({
      admitted: [],
      refused: [{ file: "a.ts", rule: "eqeqeq", current: 3, allowed: 2 }],
    });
    // The config adds one count, the code another: the rise of two exceeds what the config adds.
    expect(
      admit(
        { "a.ts": { complexity: 4 } },
        { "a.ts": { complexity: 3 } },
        { "a.ts": { complexity: 2 } },
      ),
    ).toEqual({
      admitted: [],
      refused: [{ file: "a.ts", rule: "complexity", current: 4, allowed: 2 }],
    });
    // A loosened config reports less: it adds nothing, so a grown count is refused.
    expect(
      admit({ "b.ts": { "no-var": 2 } }, { "b.ts": { "no-var": 5 } }, { "b.ts": { "no-var": 1 } }),
    ).toEqual({
      admitted: [],
      refused: [{ file: "b.ts", rule: "no-var", current: 2, allowed: 1 }],
    });
  });
});

describe("admitAddedValues", () => {
  it("admits the measured values the previous config lacks and compares the rest", () => {
    const now = report(
      { "a.ts": { complexity: 3 }, "big.ts": { "max-lines": 1 } },
      { "a.ts": { complexity: [14, 13, 11] }, "big.ts": { "max-lines": [700] } },
    );
    const before = report(
      { "a.ts": { complexity: 2 }, "big.ts": { "max-lines": 1 } },
      { "a.ts": { complexity: [14, 13] }, "big.ts": { "max-lines": [700] } },
    );
    const added = configAdded(now, before);
    expect(added.values).toEqual(values({ "a.ts": { complexity: [11] } }));
    // The tightened threshold adds 11; the rest, 14 and 13, is compared position by position.
    expect(
      admitAddedValues(now.values, values({ "a.ts": { complexity: [14, 13] } }), added.values),
    ).toEqual({
      grown: [],
      shrunk: [],
      admitted: [{ file: "a.ts", rule: "complexity", values: [11] }],
    });
    // 14 grew from 12: the previous config reports 14 too, so the rest stays above the baseline.
    expect(
      admitAddedValues(now.values, values({ "a.ts": { complexity: [13, 12] } }), added.values),
    ).toEqual({
      grown: [
        { file: "a.ts", rule: "complexity", current: 14, allowed: 13 },
        { file: "a.ts", rule: "complexity", current: 13, allowed: 12 },
      ],
      shrunk: [],
      admitted: [{ file: "a.ts", rule: "complexity", values: [11] }],
    });
    // A value the new config adds that the list holds twice is taken once; max-lines grew from 690.
    const twice = configAdded(
      report({ "x.ts": { "max-depth": 2 } }, { "x.ts": { "max-depth": [5, 5] } }),
      report({ "x.ts": { "max-depth": 1 } }, { "x.ts": { "max-depth": [5] } }),
    );
    expect(twice.values).toEqual(values({ "x.ts": { "max-depth": [5] } }));
    expect(
      admitAddedValues(
        values({ "big.ts": { "max-lines": [700] } }),
        values({ "big.ts": { "max-lines": [690] } }),
        added.values,
      ),
    ).toEqual({
      grown: [{ file: "big.ts", rule: "max-lines", current: 700, allowed: 690 }],
      shrunk: [],
      admitted: [],
    });
  });
});
