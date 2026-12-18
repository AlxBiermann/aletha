import { describe, expect, it } from "vitest";
import {
  MetricsError,
  SUMMARY_COLUMNS,
  SUMMARY_SCHEMAS,
  SUMMARY_SCHEMA_LATEST,
  summaryCsv,
  summaryJson,
  summaryRate,
  summaryRows,
  summarySchema,
  summarySpec,
  summaryText,
} from "./index.ts";
import type { ChangeRow, SummaryRow, SummarySpec } from "./index.ts";

const sha = (n: number) => n.toString(16).padStart(40, "0");

/** A change `n` merged at `mergedAt` with passing evidence; `extra` overrides columns. */
function change(n: number, mergedAt: string, extra: Partial<ChangeRow> = {}): ChangeRow {
  return {
    mergedAt,
    commit: sha(n),
    pr: n,
    kind: "change",
    evidence: "yes",
    evidenceIssues: [n],
    mediaEvidence: false,
    revertedBy: null,
    reverts: null,
    ...extra,
  };
}

/** A revert `n` of `target` (null: unresolved) merged at `mergedAt`. */
function revert(n: number, mergedAt: string, target: number | null): ChangeRow {
  return change(n, mergedAt, {
    kind: "revert",
    evidence: "no",
    evidenceIssues: [],
    reverts: target === null ? null : sha(target),
  });
}

const spec = (until: string, window: number, days = 1, minSample = 1): SummarySpec => ({
  until,
  window,
  days,
  minSample,
});

/** The rows' `[date, changes, reverted, reverts_unresolved, revert_rate]`. */
const reverts = (rows: SummaryRow[]) =>
  rows.map((r) => [r.date, r.changes, r.reverted, r.reverts_unresolved, r.revert_rate]);

describe("summarySpec", () => {
  it("accepts option text and numbers", () => {
    expect(summarySpec({ until: "2024-02-29", window: "30", days: "1", minSample: "1" })).toEqual(
      spec("2024-02-29", 30, 1, 1),
    );
    expect(summarySpec({ until: "1970-01-01", window: 3660, days: 3660, minSample: 500 })).toEqual(
      spec("1970-01-01", 3660, 3660, 500),
    );
  });

  it.each([
    [{ days: "0" }, '--days must be a whole number from 1 to 3660, got "0"'],
    [{ days: "-1" }, '--days must be a whole number from 1 to 3660, got "-1"'],
    [{ days: -1 }, "--days must be a whole number from 1 to 3660, got -1"],
    [{ days: "3661" }, '--days must be a whole number from 1 to 3660, got "3661"'],
    [{ window: "0" }, '--window must be a whole number from 1 to 3660, got "0"'],
    [{ window: "1.5" }, '--window must be a whole number from 1 to 3660, got "1.5"'],
    [{ window: 1.5 }, "--window must be a whole number from 1 to 3660, got 1.5"],
    [{ window: "1e3" }, '--window must be a whole number from 1 to 3660, got "1e3"'],
    [{ window: "" }, '--window must be a whole number from 1 to 3660, got ""'],
    [{ minSample: "0" }, '--min-sample must be a whole number from 1 to 9007199254740991, got "0"'],
    [{ minSample: "x" }, '--min-sample must be a whole number from 1 to 9007199254740991, got "x"'],
    [
      { minSample: "99999999999999999999" },
      '--min-sample must be a whole number from 1 to 9007199254740991, got "99999999999999999999"',
    ],
    [{ until: "2026-02-30" }, "--until must be a real date"],
    [{ until: "2026-13-01" }, "--until must be a real date"],
    [{ until: "2026-1-01" }, "--until must be a real date"],
    [{ until: "1969-12-31" }, "--until must be a real date YYYY-MM-DD from 1970-01-01 on"],
    [{ until: "2026-11-22T00:00:00Z" }, "--until must be a real date"],
  ])("refuses %j naming the option", (override, message) => {
    const input = { until: "2026-11-22", window: "30", days: "1", minSample: "1", ...override };
    expect(() => summarySpec(input)).toThrow(MetricsError);
    expect(() => summarySpec(input)).toThrow(message);
  });
});

describe("summaryRate", () => {
  it("rounds the exact fraction half up to four decimals", () => {
    expect(summaryRate(70, 71, 1)).toBe(0.9859);
    expect(summaryRate(6, 7, 1)).toBe(0.8571);
    expect(summaryRate(1, 3, 1)).toBe(0.3333);
    expect(summaryRate(2, 3, 1)).toBe(0.6667);
    expect(summaryRate(1, 32, 1)).toBe(0.0313);
    expect(summaryRate(1, 20_000, 1)).toBe(0.0001);
    expect(summaryRate(1, 20_001, 1)).toBe(0);
    expect(summaryRate(0, 5, 1)).toBe(0);
    expect(summaryRate(5, 5, 1)).toBe(1);
  });

  it("is null without changes or below the minimum sample", () => {
    expect(summaryRate(0, 0, 1)).toBeNull();
    expect(summaryRate(2, 2, 3)).toBeNull();
    expect(summaryRate(3, 3, 3)).toBe(1);
  });
});

describe("summaryRows", () => {
  it("includes both window edges, 00:00:00Z and 23:59:59Z, and nothing outside", () => {
    const rows = [
      change(1, "2026-11-09T23:59:59Z"),
      change(2, "2026-11-10T00:00:00Z"),
      change(3, "2026-11-12T23:59:59Z"),
      change(4, "2026-11-13T00:00:00Z"),
    ];
    expect(summaryRows(rows, spec("2026-11-12", 3)).map((r) => r.changes)).toEqual([2]);
    expect(summaryRows(rows, spec("2026-11-12", 1)).map((r) => r.changes)).toEqual([1]);
    expect(summaryRows(rows, spec("2026-11-13", 4)).map((r) => r.changes)).toEqual([3]);
  });

  it("gives one row per day, oldest first, also for days without merges", () => {
    const rows = [change(1, "2026-11-10T12:00:00Z"), change(2, "2026-11-12T12:00:00Z")];
    const summary = summaryRows(rows, spec("2026-11-13", 1, 4));
    expect(summary.map((r) => [r.date, r.window_days, r.changes, r.evidence_share])).toEqual([
      ["2026-11-10", 1, 1, 1],
      ["2026-11-11", 1, 0, null],
      ["2026-11-12", 1, 1, 1],
      ["2026-11-13", 1, 0, null],
    ]);
  });

  it("crosses month and leap-day boundaries in UTC", () => {
    const rows = [change(1, "2024-02-29T12:00:00Z"), change(2, "2024-03-01T00:00:00Z")];
    const summary = summaryRows(rows, spec("2024-03-01", 2, 3));
    expect(summary.map((r) => [r.date, r.changes])).toEqual([
      ["2024-02-28", 0],
      ["2024-02-29", 1],
      ["2024-03-01", 2],
    ]);
  });

  it("counts a revert only from the day it merged, and a re-land only from its day", () => {
    const rows = [
      change(1, "2026-11-10T12:00:00Z", { revertedBy: null }),
      revert(2, "2026-11-12T12:00:00Z", 1),
      change(3, "2026-11-13T12:00:00Z"),
      revert(4, "2026-11-14T12:00:00Z", 2),
    ];
    expect(reverts(summaryRows(rows, spec("2026-11-15", 10, 6)))).toEqual([
      ["2026-11-10", 1, 0, 0, 0],
      ["2026-11-11", 1, 0, 0, 0],
      ["2026-11-12", 1, 1, 0, 1],
      ["2026-11-13", 2, 1, 0, 0.5],
      ["2026-11-14", 2, 0, 0, 0],
      ["2026-11-15", 2, 0, 0, 0],
    ]);
  });

  it("counts reverts of reverts by their own dates", () => {
    const rows = [
      change(1, "2026-11-10T12:00:00Z"),
      revert(2, "2026-11-11T12:00:00Z", 1),
      revert(3, "2026-11-12T12:00:00Z", 2),
      revert(4, "2026-11-13T12:00:00Z", 3),
    ];
    const summary = summaryRows(rows, spec("2026-11-13", 10, 4));
    expect(summary.map((r) => r.reverted)).toEqual([0, 1, 0, 1]);
  });

  it("counts unresolved reverts merged in the window; reverts are no changes", () => {
    const rows = [
      change(1, "2026-11-10T12:00:00Z"),
      revert(2, "2026-11-11T12:00:00Z", null),
      revert(3, "2026-11-12T12:00:00Z", 1),
    ];
    expect(reverts(summaryRows(rows, spec("2026-11-12", 2, 2)))).toEqual([
      ["2026-11-11", 1, 0, 1, 0],
      ["2026-11-12", 0, 0, 1, null],
    ]);
  });

  it("counts evidence `yes` and media evidence; `invalid` is no evidence", () => {
    const rows = [
      change(1, "2026-11-10T01:00:00Z", { mediaEvidence: true }),
      change(2, "2026-11-10T02:00:00Z", { evidence: "invalid", evidenceIssues: [] }),
      change(3, "2026-11-10T03:00:00Z", { evidence: "no", evidenceIssues: [] }),
    ];
    const [row] = summaryRows(rows, spec("2026-11-10", 1));
    expect(row).toMatchObject({
      changes: 3,
      evidence_changes: 1,
      evidence_share: 0.3333,
      media_evidence_changes: 1,
      media_evidence_share: 0.3333,
    });
  });

  it("leaves rates empty below the minimum sample, counts stay", () => {
    const rows = [change(1, "2026-11-10T01:00:00Z"), change(2, "2026-11-10T02:00:00Z")];
    expect(summaryRows(rows, spec("2026-11-10", 1, 1, 3))[0]).toMatchObject({
      changes: 2,
      evidence_changes: 2,
      revert_rate: null,
      evidence_share: null,
      media_evidence_share: null,
    });
  });

  it("leaves every column git cannot fill null", () => {
    const [row] = summaryRows([], spec("2026-11-10", 30));
    const unmeasured = SUMMARY_COLUMNS.slice(
      SUMMARY_COLUMNS.indexOf("ci_runs"),
      SUMMARY_COLUMNS.indexOf("token_changes"),
    );
    expect(unmeasured.map((column) => row?.[column])).toEqual(unmeasured.map(() => null));
    expect([row?.token_changes, row?.cost_per_change_usd]).toEqual([0, null]);
  });
});

describe("rendering", () => {
  const rows = summaryRows(
    [change(1, "2026-11-10T01:00:00Z"), change(2, "2026-11-11T01:00:00Z", { evidence: "no" })],
    spec("2026-11-11", 1, 3, 1),
  );

  it("csv: the contract header, rates with four decimals, empty cells for null", () => {
    expect(summaryCsv(rows)).toBe(
      [
        "date,window_days,changes,reverted,reverts_unresolved,revert_rate,evidence_changes,evidence_share,media_evidence_changes,media_evidence_share,ci_runs,ci_flaky_runs,flake_rate,lead_time_n,lead_time_p50_hours,lead_time_p90_hours,ci_minutes,ci_minutes_per_change,tokens_per_change,token_changes,cost_per_change_usd,rounds_changes,break_changes,break_rate,red_rounds_per_change,baseline_violations",
        "2026-11-09,1,0,0,0,,0,,0,,,,,,,,,,,0,,,,,,",
        "2026-11-10,1,1,0,0,0.0000,1,1.0000,0,0.0000,,,,,,,,,,0,,,,,,",
        "2026-11-11,1,1,0,0,0.0000,0,0.0000,0,0.0000,,,,,,,,,,0,,,,,,",
        "",
      ].join("\n"),
    );
  });

  it("json: schema, ref, min_sample, rows keyed in column order with null for empty", () => {
    const parsed = JSON.parse(summaryJson(sha(9), spec("2026-11-11", 1, 3, 2), rows)) as {
      schema: number;
      ref: string;
      min_sample: number;
      rows: Record<string, unknown>[];
    };
    expect([parsed.schema, parsed.ref, parsed.min_sample]).toEqual([4, sha(9), 2]);
    expect(parsed.rows.map((row) => Object.keys(row))).toEqual(
      rows.map(() => [...SUMMARY_COLUMNS]),
    );
    expect(parsed.rows[0]).toMatchObject({
      date: "2026-11-09",
      revert_rate: null,
      flake_rate: null,
    });
    expect(summaryJson(sha(9), spec("2026-11-11", 1), rows)).toMatch(/^\{\n  "schema": 4,\n/);
  });

  it("text: a block per day, rates with their fraction, why a rate or a group is empty", () => {
    expect(summaryText(rows.slice(0, 2), spec("2026-11-10", 1, 2))).toBe(
      [
        "2026-11-09: 1 day, 2026-11-09 to 2026-11-09",
        "  changes 0",
        "  revert rate - (0 of 0: no changes in the window)",
        "  unresolved reverts 0",
        "  evidence share - (0 of 0: no changes in the window)",
        "  media evidence share - (0 of 0: no changes in the window)",
        "  not measured: flake rate (needs a GitHub snapshot)",
        "  not measured: break rate (no change in the window has a valid rounds file in a passing bundle)",
        "  not measured: lead time (needs a GitHub snapshot)",
        "  not measured: CI minutes (needs a GitHub snapshot)",
        "  not measured: tokens (no change in the window has a valid usage file in a passing bundle)",
        "  not measured: baseline violations (no readable .aletha/baseline.json at the last change on or before 2026-11-09)",
        "",
        "2026-11-10: 1 day, 2026-11-10 to 2026-11-10",
        "  changes 1",
        "  revert rate 0.0000 (0 of 1)",
        "  unresolved reverts 0",
        "  evidence share 1.0000 (1 of 1)",
        "  media evidence share 0.0000 (0 of 1)",
        "  not measured: flake rate (needs a GitHub snapshot)",
        "  not measured: break rate (no change in the window has a valid rounds file in a passing bundle)",
        "  not measured: lead time (needs a GitHub snapshot)",
        "  not measured: CI minutes (needs a GitHub snapshot)",
        "  not measured: tokens (no change in the window has a valid usage file in a passing bundle)",
        "  not measured: baseline violations (no readable .aletha/baseline.json at the last change on or before 2026-11-10)",
        "",
      ].join("\n"),
    );
  });

  it("text: a window of days, the minimum sample, a partly measured group", () => {
    const [row] = summaryRows([change(1, "2026-11-10T01:00:00Z")], spec("2026-11-10", 7, 1, 2));
    if (row === undefined) throw new Error("no row");
    const text = summaryText([{ ...row, ci_runs: 4 }], spec("2026-11-10", 7, 1, 2));
    expect(text).toContain("2026-11-10: 7 days, 2026-11-04 to 2026-11-10\n");
    expect(text).toContain("  revert rate - (0 of 1: below the minimum sample of 2 changes)\n");
    expect(text).toContain("  ci_runs 4\n  ci_flaky_runs -\n  flake_rate -\n");
    expect(text).toContain("  not measured: lead time (needs a GitHub snapshot)\n");
  });
});

it("baseline_violations is last in CSV and schema 4, absent in schema 3 and explained in text", () => {
  const range = spec("2026-11-11", 1, 3, 10);
  const rows = summaryRows([], range, null, [
    { committedAt: "2026-11-10T00:00:00Z", violations: 7 },
  ]);
  expect(rows.map((row) => row.baseline_violations)).toEqual([null, 7, 7]);
  const last = summaryCsv(rows)
    .trimEnd()
    .split("\n")
    .map((line) => line.split(",").at(-1));
  expect(last).toEqual(["baseline_violations", "", "7", "7"]);
  const latest = JSON.parse(summaryJson(sha(1), range, rows)) as {
    schema: number;
    rows: SummaryRow[];
  };
  expect(latest.schema).toBe(4);
  expect(latest.rows).toEqual(rows);
  expect(Object.keys(latest.rows[1] ?? {}).at(-1)).toBe("baseline_violations");
  const previous = JSON.parse(summaryJson(sha(1), range, rows, 3)) as { rows: unknown[] };
  for (const row of previous.rows) expect(row).not.toHaveProperty("baseline_violations");
  const text = summaryText(rows, range);
  expect(text).toContain(
    "  not measured: baseline violations (no readable .aletha/baseline.json at the last change on or before 2026-11-09)\n",
  );
  expect(text).toMatch(/\n  baseline violations 7\n$/);
});

describe("summary JSON schemas", () => {
  const rows = summaryRows([change(1, "2026-11-10T01:00:00Z")], spec("2026-11-10", 1));
  const parse = (schema?: number) =>
    JSON.parse(summaryJson(sha(9), spec("2026-11-10", 1), rows, schema)) as {
      schema: number;
      rows: Record<string, unknown>[];
    };

  it("schema 1 rows hold exactly the 19 columns before token_changes, with the latest values", () => {
    const pinned = parse(1);
    const latest = parse();
    expect(pinned.schema).toBe(1);
    expect(Object.keys(pinned.rows[0] ?? {})).toEqual([
      ...SUMMARY_COLUMNS.slice(0, SUMMARY_COLUMNS.indexOf("tokens_per_change") + 1),
    ]);
    expect(Object.keys(pinned.rows[0] ?? {})).toHaveLength(19);
    for (const [column, value] of Object.entries(pinned.rows[0] ?? {})) {
      expect(latest.rows[0]?.[column]).toBe(value);
    }
  });

  it("schema 2 rows hold the 21 columns up to cost_per_change_usd, with the latest values", () => {
    const pinned = parse(2);
    const latest = parse();
    expect(pinned.schema).toBe(2);
    expect(Object.keys(pinned.rows[0] ?? {})).toEqual([
      ...SUMMARY_COLUMNS.slice(0, SUMMARY_COLUMNS.indexOf("cost_per_change_usd") + 1),
    ]);
    expect(Object.keys(pinned.rows[0] ?? {})).toHaveLength(21);
    for (const [column, value] of Object.entries(pinned.rows[0] ?? {})) {
      expect(latest.rows[0]?.[column]).toBe(value);
    }
  });

  it("schema 3 keeps its 25 columns; schema 4 appends baseline_violations", () => {
    const latest = parse();
    expect([latest.schema, SUMMARY_SCHEMA_LATEST]).toEqual([4, 4]);
    expect(Object.keys(latest.rows[0] ?? {})).toEqual([...SUMMARY_COLUMNS]);
    const previous = Object.keys(parse(3).rows[0] ?? {});
    expect(previous).toEqual(SUMMARY_COLUMNS.slice(0, 25));
    expect(previous.slice(-4)).toEqual([
      "rounds_changes",
      "break_changes",
      "break_rate",
      "red_rounds_per_change",
    ]);
    expect(parse(4)).toEqual(latest);
  });

  it("guard: every column of SUMMARY_COLUMNS is in the latest schema, each schema adds columns", () => {
    const latest = SUMMARY_SCHEMAS.at(-1);
    expect(
      latest?.columns,
      "a column appended to SUMMARY_COLUMNS needs a new schema number in SUMMARY_SCHEMAS",
    ).toBe(SUMMARY_COLUMNS.length);
    SUMMARY_SCHEMAS.forEach(({ schema, columns }, i) => {
      expect(schema).toBe(i + 1);
      expect(columns).toBeGreaterThan(SUMMARY_SCHEMAS[i - 1]?.columns ?? 0);
    });
  });

  it("summarySchema accepts a supported schema and refuses others naming the supported ones", () => {
    expect([summarySchema("1"), summarySchema(2), summarySchema("3")]).toEqual([1, 2, 3]);
    expect(summarySchema("4")).toBe(4);
    for (const value of ["5", "0", "01", "x", "1.0", "", 5]) {
      expect(() => summarySchema(value)).toThrow(MetricsError);
    }
    expect(() => summarySchema("5")).toThrow(
      "--schema 5: supported 1, 2, 3, 4; omit --schema for the latest (4)",
    );
    expect(() => summaryJson(sha(9), spec("2026-11-10", 1), rows, 5)).toThrow("--schema 5");
  });
});

/** Rounds of a change: `stopRed` red stop rounds and `testRed` red test runs. */
const rounds = (stopRed: number, testRed: number) => ({ rounds: { stopRed, testRed, handoff: 0 } });

describe("break rate", () => {
  const day = "2026-11-10T01:00:00Z";
  const measured = [
    change(1, day, rounds(2, 1)),
    change(2, day, rounds(0, 0)),
    change(3, day, rounds(1, 0)),
    change(4, day, { rounds: null }),
    change(5, day),
    { ...revert(6, day, 1), ...rounds(5, 5) },
  ];

  it("divides by the changes with rounds data, not by all changes, reverts left out", () => {
    const [row] = summaryRows(measured, spec("2026-11-10", 1));
    expect(row).toMatchObject({
      changes: 5,
      rounds_changes: 3,
      break_changes: 1,
      break_rate: 0.3333,
      red_rounds_per_change: 1,
    });
    expect(
      summaryCsv(row ? [row] : [])
        .split("\n")[1]
        ?.split(",")
        .slice(21, 25),
    ).toEqual(["3", "1", "0.3333", "1.00"]);
    const text = summaryText(row ? [row] : [], spec("2026-11-10", 1));
    expect(text).toContain(
      "  not measured: flake rate (needs a GitHub snapshot)\n" +
        "  break rate 0.3333 (1 of 3 changes with a red test run), red stop rounds per change 1.00\n",
    );
  });

  it("rounds both half up from the exact fraction: 29 of 200 is 0.1450 and 0.15", () => {
    const rows = Array.from({ length: 200 }, (_, i) =>
      change(i + 1, day, rounds(i < 29 ? 1 : 0, i < 29 ? 3 : 0)),
    );
    const [row] = summaryRows(rows, spec("2026-11-10", 1));
    expect([row?.break_changes, row?.break_rate, row?.red_rounds_per_change]).toEqual([
      29, 0.145, 0.15,
    ]);
    expect(summaryText(row ? [row] : [], spec("2026-11-10", 1))).toContain(
      "  break rate 0.1450 (29 of 200 changes with a red test run), red stop rounds per change 0.15\n",
    );
    const [third] = summaryRows(rows.slice(0, 3), spec("2026-11-10", 1));
    expect([third?.break_rate, third?.red_rounds_per_change]).toEqual([1, 1]);
    const twoThirds = [change(1, day, rounds(2, 0)), ...rows.slice(198)];
    expect(summaryRows(twoThirds, spec("2026-11-10", 1))[0]?.red_rounds_per_change).toBe(0.67);
  });

  it("leaves both rates empty below --min-sample changes with rounds data, the counts stay", () => {
    const [row] = summaryRows(measured, spec("2026-11-10", 1, 1, 4));
    expect(row).toMatchObject({
      rounds_changes: 3,
      break_changes: 1,
      break_rate: null,
      red_rounds_per_change: null,
    });
    expect(summaryText(row ? [row] : [], spec("2026-11-10", 1, 1, 4))).toContain(
      "  break rate -, red stop rounds per change - (3 of 5 changes with rounds data: below the minimum sample of 4 changes)\n",
    );
  });

  it("leaves the four columns empty, never zero, for a window without rounds data", () => {
    const rows = summaryRows(measured.slice(3), spec("2026-11-11", 2, 2));
    expect(
      rows.map((r) => [
        r.date,
        r.changes,
        r.rounds_changes,
        r.break_changes,
        r.break_rate,
        r.red_rounds_per_change,
      ]),
    ).toEqual([
      ["2026-11-10", 2, null, null, null, null],
      ["2026-11-11", 2, null, null, null, null],
    ]);
    expect(summaryCsv(rows).split("\n")[1]?.endsWith(",0,,,,,,")).toBe(true);
    expect(JSON.parse(summaryJson(sha(9), spec("2026-11-11", 2, 2), rows))).toMatchObject({
      rows: [
        {
          rounds_changes: null,
          break_changes: null,
          break_rate: null,
          red_rounds_per_change: null,
        },
        {},
      ],
    });
  });
});
