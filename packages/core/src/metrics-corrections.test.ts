import { describe, expect, it } from "vitest";
import { queueHistory } from "./index.ts";
import { windowCorrections, windowCorrectionsLine } from "./metrics-corrections.ts";

interface Entry {
  readonly name?: string;
  readonly date: string;
  readonly issue: number;
  readonly rule?: string | null;
}

/** The queue text of `entries`; two with one `issue` are one occurrence. */
const queue = (...entries: readonly Entry[]) =>
  entries
    .map(({ name = "loose-parse", date, issue, rule = null }, i) => {
      const source = `https://github.com/acme/app/issues/${String(issue)}#note-${String(i)}`;
      return `${JSON.stringify({ date, class: name, source, note: "wrong", rule })}\n`;
    })
    .join("");

type Version = readonly [committedAt: string, text: string | null];

/** `[classes_enforced, enforce_days_p50]` and the text line of the window, by default 11-01 to 11-30. */
function measured(versions: readonly Version[], day = "2026-11-30", first = "2026-11-01") {
  const history = queueHistory(versions.map(([committedAt, text]) => ({ committedAt, text })));
  const row = windowCorrections(history, first, day);
  return {
    cells: [row.classes_enforced, row.enforce_days_p50],
    line: windowCorrectionsLine(row, day),
  };
}

const NO_CLASS =
  "  not measured: days to a check (no repeated correction class got its check in the window)";
const unreadable = (day: string) =>
  `  not measured: days to a check (no readable .aletha/corrections.jsonl at the last change on or before ${day})`;

describe("days to a check", () => {
  const first = { date: "2026-11-02", issue: 1 };
  const again = { date: "2026-11-03", issue: 1 };
  const second = { date: "2026-11-05", issue: 2 };

  it("run from the second distinct occurrence to the first commit that names an enforcer", () => {
    const versions: Version[] = [
      ["2026-11-05T10:00:00Z", queue(first, again, second)],
      ["2026-11-06T10:00:00Z", queue(first, again, { ...second, rule: "docs/how.md" })],
      ["2026-11-08T12:00:00Z", queue(first, again, { ...second, rule: "docs/how.md ci:gate" })],
      ["2026-11-20T12:00:00Z", queue(first, again, { ...second, rule: "gate:lint" })],
    ];
    expect(measured(versions)).toEqual({
      cells: [1, 3.5],
      line: "  days to a check p50 3.5 (1 correction class enforced in the window)",
    });
    // The queue's order of lines is no order of dates.
    const shuffled = queue({ ...second, rule: "hook:stop" }, again, first);
    expect(measured([["2026-11-08T12:00:00Z", shuffled]]).cells).toEqual([1, 3.5]);
  });

  it("count a class in the window its check landed in, and in no other", () => {
    const versions: Version[] = [
      ["2026-11-08T12:00:00Z", queue(first, { ...second, rule: "gate:lint" })],
    ];
    expect(measured(versions, "2026-11-08", "2026-11-08").cells).toEqual([1, 3.5]);
    expect(measured(versions, "2026-11-09", "2026-11-09")).toEqual({
      cells: [null, null],
      line: NO_CLASS,
    });
  });

  it("are 0 when the check was there before the second occurrence", () => {
    const enforced = { ...first, rule: "gate:lint" };
    const versions: Version[] = [
      ["2026-11-02T12:00:00Z", queue(enforced)],
      ["2026-11-05T12:00:00Z", queue(enforced, second)],
    ];
    expect(measured(versions.slice(0, 1)).cells).toEqual([null, null]);
    expect(measured(versions).cells).toEqual([1, 0]);
  });

  it("are the nearest-rank median over the classes", () => {
    const of = (name: string, day: string) => [
      { name, date: "2026-11-01", issue: 1, rule: "gate:lint" },
      { name, date: day, issue: 2, rule: "gate:lint" },
    ];
    const text = queue(
      ...of("a", "2026-11-01"),
      ...of("b", "2026-11-09"),
      ...of("c", "2026-11-07"),
    );
    expect(measured([["2026-11-10T00:00:00Z", text]]).cells).toEqual([3, 3]);
  });
});

describe("not measured", () => {
  const of = (name: string, rule: string | null, day = "2026-11-02") => [
    { name, date: day, issue: 1, rule },
    { name, date: day, issue: 2, rule },
  ];

  it("a class that waits: named once it waited more than 7 days, never in a number", () => {
    const text = queue(
      ...of("late-b", null),
      ...of("late-a", null),
      ...of("new", null, "2026-11-05"),
    );
    const versions: Version[] = [["2026-11-05T09:00:00Z", text]];
    expect(measured(versions, "2026-11-09")).toEqual({ cells: [null, null], line: NO_CLASS });
    expect(measured(versions, "2026-11-10")).toEqual({
      cells: [null, null],
      line: `${NO_CLASS}; 2 classes waiting for more than 7 days: late-a, late-b`,
    });
  });

  it("a prose rule is no check: named apart, beside the median of the others", () => {
    const text = queue(...of("prose", "docs/how.md gate: lint"), ...of("done", "gate:lint"));
    expect(measured([["2026-11-04T00:00:00Z", text]])).toEqual({
      cells: [1, 2],
      line: "  days to a check p50 2.0 (1 correction class enforced in the window); 1 class with a prose rule only for more than 7 days: prose",
    });
  });

  it("a single occurrence and the reserved classes", () => {
    const text = queue(
      { date: "2026-11-02", issue: 1, rule: "gate:lint" },
      { date: "2026-11-03", issue: 1, rule: "gate:lint" },
      ...of("unclassified", null),
      ...of("dismissed", "gate:lint"),
    );
    expect(measured([["2026-11-04T00:00:00Z", text]])).toEqual({
      cells: [null, null],
      line: NO_CLASS,
    });
  });

  it("a day whose last version is invalid or removed; a later valid one counts again", () => {
    const text = queue(...of("done", "gate:lint"));
    const versions: Version[] = [
      ["2026-11-04T00:00:00Z", text],
      ["2026-11-05T00:00:00Z", "{"],
      ["2026-11-06T00:00:00Z", null],
      ["2026-11-07T00:00:00Z", text],
    ];
    const days = ["2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-07"];
    expect(days.map((day) => measured(versions, day).cells[0])).toEqual([null, 1, null, null, 1]);
    for (const day of ["2026-11-03", "2026-11-05", "2026-11-06"]) {
      expect(measured(versions, day).line).toBe(unreadable(day));
    }
    expect(measured([]).line).toBe(unreadable("2026-11-30"));
  });
});
