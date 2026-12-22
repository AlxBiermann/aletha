import { describe, expect, it } from "vitest";
import {
  changeLeadTime,
  changesCsv,
  changesLeadTime,
  changesText,
  ciData,
  leadTimeHours,
  nearestRank,
  parseGithubSnapshot,
  summaryCsv,
  summaryJson,
  summaryRows,
  summaryText,
} from "./index.ts";
import type { ChangeRow, SnapshotPull } from "./index.ts";

const sha = (digit: string) => digit.repeat(40);

/** PR `number` opened at `createdAt` whose first commit is dated `firstCommitAt`. */
function pull(number: number, createdAt: string, firstCommitAt: string | null): SnapshotPull {
  return {
    number,
    headRefName: `agent/${String(number)}-a`,
    headSha: sha("1"),
    createdAt,
    mergedAt: "2026-11-30T00:00:00Z",
    mergeCommit: sha(String(number)),
    firstCommitAt,
  };
}

/** A row of commit `sha(digit)` merged at `mergedAt` with PR `pr`. */
function row(digit: string, pr: number | null, mergedAt: string, revert = false): ChangeRow {
  return {
    mergedAt,
    commit: sha(digit),
    pr,
    kind: revert ? "revert" : "change",
    evidence: "no",
    evidenceIssues: [],
    mediaEvidence: false,
    revertedBy: null,
    reverts: null,
  };
}

describe("leadTimeHours", () => {
  it("rounds whole seconds half up to one decimal of an hour", () => {
    expect(leadTimeHours(0)).toBe(0);
    expect(leadTimeHours(179)).toBe(0);
    expect(leadTimeHours(180)).toBe(0.1);
    expect(leadTimeHours(90_900)).toBe(25.3);
    expect(leadTimeHours(58_499)).toBe(16.2);
    expect(leadTimeHours(77_400).toFixed(1)).toBe("21.5");
  });
});

describe("changeLeadTime", () => {
  const merged = row("1", 1, "2026-11-02T09:00:00Z");

  it("measures from the first commit to the change's merged_at", () => {
    expect(changeLeadTime(merged, pull(1, "2026-11-01T12:00:00Z", "2026-11-01T11:30:00Z"))).toEqual(
      { openedAt: "2026-11-01T12:00:00Z", startedAt: "2026-11-01T11:30:00Z", hours: 21.5 },
    );
  });

  it("starts at the PR's opening when the first commit is dated after it (a force-push)", () => {
    expect(changeLeadTime(merged, pull(1, "2026-11-01T12:00:00Z", "2026-11-01T13:00:00Z"))).toEqual(
      { openedAt: "2026-11-01T12:00:00Z", startedAt: "2026-11-01T12:00:00Z", hours: 21 },
    );
  });

  it("has no start and no hours without a first commit, but keeps the opening", () => {
    expect(changeLeadTime(merged, pull(1, "2026-11-01T12:00:00Z", null))).toEqual({
      openedAt: "2026-11-01T12:00:00Z",
      startedAt: null,
      hours: null,
    });
  });

  it("skips a start after the merge: start kept, hours empty", () => {
    expect(changeLeadTime(merged, pull(1, "2026-11-02T10:00:00Z", "2026-11-02T09:30:00Z"))).toEqual(
      { openedAt: "2026-11-02T10:00:00Z", startedAt: "2026-11-02T09:30:00Z", hours: null },
    );
  });

  it("counts whole seconds: a fraction of a second is dropped and printed instants have none", () => {
    expect(
      changeLeadTime(merged, pull(1, "2026-11-01T12:00:00.999Z", "2026-11-02T08:57:00.999Z")),
    ).toEqual({ openedAt: "2026-11-01T12:00:00Z", startedAt: "2026-11-01T12:00:00Z", hours: 21 });
    expect(
      changeLeadTime(merged, pull(1, "2026-11-02T08:57:00.999Z", "2026-11-02T08:57:00.5Z")),
    ).toEqual({ openedAt: "2026-11-02T08:57:00Z", startedAt: "2026-11-02T08:57:00Z", hours: 0.1 });
  });
});

describe("changesLeadTime", () => {
  it("matches like the CI columns and leaves out reverts and changes without a PR", () => {
    const pulls = [
      pull(1, "2026-11-01T12:00:00Z", "2026-11-01T11:00:00Z"),
      pull(2, "2026-11-01T12:00:00Z", null),
      pull(3, "2026-11-01T12:00:00Z", "2026-11-01T12:00:00Z"),
    ];
    const rows = [
      row("1", null, "2026-11-02T09:00:00Z"),
      row("5", 2, "2026-11-02T09:00:00Z"),
      row("3", 3, "2026-11-02T09:00:00Z", true),
      row("6", 9, "2026-11-02T09:00:00Z"),
    ];
    expect([...changesLeadTime(pulls, rows)]).toEqual([
      [
        sha("1"),
        { openedAt: "2026-11-01T12:00:00Z", startedAt: "2026-11-01T11:00:00Z", hours: 22 },
      ],
      [sha("5"), { openedAt: "2026-11-01T12:00:00Z", startedAt: null, hours: null }],
    ]);
  });
});

describe("nearestRank", () => {
  it("is null for no values", () => {
    expect(nearestRank([], 50)).toBeNull();
  });

  it("gives the only value for one value", () => {
    expect([nearestRank([7.5], 50), nearestRank([7.5], 90)]).toEqual([7.5, 7.5]);
  });

  it("picks rank ⌈p·n/100⌉ of the sorted values for two values, never their mean", () => {
    expect([nearestRank([3, 1], 50), nearestRank([3, 1], 90)]).toEqual([1, 3]);
  });

  it("picks a value of the list for an even count: rank 2 and 4 of four, rank 5 and 9 of ten", () => {
    expect([nearestRank([4, 1, 3, 2], 50), nearestRank([4, 1, 3, 2], 90)]).toEqual([2, 4]);
    const ten = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
    expect([nearestRank(ten, 50), nearestRank(ten, 90), nearestRank(ten, 100)]).toEqual([5, 9, 10]);
  });
});

describe("the lead-time columns of metrics changes", () => {
  const rows = [
    row("1", 1, "2026-11-02T09:00:00Z"),
    row("2", 2, "2026-11-02T09:00:00Z"),
    row("3", 3, "2026-11-02T09:00:00Z"),
    row("4", null, "2026-11-02T09:00:00Z"),
    row("5", 5, "2026-11-02T09:00:00Z", true),
  ];
  const pulls = [
    pull(1, "2026-11-01T12:00:00Z", "2026-11-01T11:30:00Z"),
    pull(2, "2026-11-01T12:00:00Z", null),
    pull(3, "2026-11-02T10:00:00Z", "2026-11-02T09:30:00Z"),
    pull(5, "2026-11-01T12:00:00Z", "2026-11-01T11:30:00Z"),
  ];
  const github = {
    ci: new Map<string, { runs: number; flaky: number; minutes: number | null }>(),
    leadTimes: changesLeadTime(pulls, rows),
    jobData: true,
  };

  it("fills started_at, opened_at and lead_time_hours in CSV; empty without a start, when skipped, without a PR and for a revert", () => {
    expect(changesCsv(rows, github).split("\n").slice(1, 6)).toEqual([
      `2026-11-02T09:00:00Z,${sha("1")},1,change,no,,no,,2026-11-01T11:30:00Z,2026-11-01T12:00:00Z,21.5,,,,,,,,,`,
      `2026-11-02T09:00:00Z,${sha("2")},2,change,no,,no,,,2026-11-01T12:00:00Z,,,,,,,,,,`,
      `2026-11-02T09:00:00Z,${sha("3")},3,change,no,,no,,2026-11-02T09:30:00Z,2026-11-02T10:00:00Z,,,,,,,,,,`,
      `2026-11-02T09:00:00Z,${sha("4")},,change,no,,no,,,,,,,,,,,,,`,
      `2026-11-02T09:00:00Z,${sha("5")},5,revert,no,,no,,,,,,,,,,,,,`,
    ]);
  });

  it("appends lead_time_hours to each text line and counts the changes without one", () => {
    expect(changesText(rows, github).split("\n").slice(0, 9)).toEqual([
      "2026-11-02T09:00:00Z 1111111 #1 change evidence=no media=no reverted_by=- ci_runs=- ci_flaky_runs=- lead_time_hours=21.5 ci_minutes=-",
      "2026-11-02T09:00:00Z 2222222 #2 change evidence=no media=no reverted_by=- ci_runs=- ci_flaky_runs=- lead_time_hours=- ci_minutes=-",
      "2026-11-02T09:00:00Z 3333333 #3 change evidence=no media=no reverted_by=- ci_runs=- ci_flaky_runs=- lead_time_hours=- ci_minutes=-",
      "2026-11-02T09:00:00Z 4444444 - change evidence=no media=no reverted_by=- ci_runs=- ci_flaky_runs=- lead_time_hours=- ci_minutes=-",
      "2026-11-02T09:00:00Z 5555555 #5 revert evidence=no media=no reverted_by=- ci_runs=- ci_flaky_runs=- lead_time_hours=- ci_minutes=-",
      "4 changes, 0 with evidence, 0 with media evidence, 0 reverted, 1 unresolved reverts",
      "tokens: 0 of 4 changes (none has a valid usage file in a passing bundle)",
      "not measured: rounds (no change has a valid rounds file in a passing bundle)",
      "lead time: 1 of 4 changes; 1 without a snapshot PR, 1 without a first commit, 1 skipped (started after the merge)",
    ]);
  });
});

describe("the lead-time columns of metrics summary", () => {
  // Lead times: #1 21.5 h and #2 2.0 h on 11-02, #3 5.0 h and #4 none (no first commit) on 11-03,
  // #6 10.0 h on 11-04; the revert #5 on 11-03 is no change.
  const rows = [
    row("1", 1, "2026-11-02T09:00:00Z"),
    row("2", 2, "2026-11-02T14:00:00Z"),
    row("3", 3, "2026-11-03T17:00:00Z"),
    row("4", 4, "2026-11-03T18:00:00Z"),
    row("5", 5, "2026-11-03T19:00:00Z", true),
    row("6", 6, "2026-11-04T20:00:00Z"),
  ];
  const data = ciData(
    parseGithubSnapshot({
      schema: 1,
      repo: "acme/widgets",
      since: "2026-11-02",
      fetchedAt: "2026-11-05T12:00:00Z",
      pulls: [
        pull(1, "2026-11-01T12:00:00Z", "2026-11-01T11:30:00Z"),
        pull(2, "2026-11-02T12:00:00Z", "2026-11-02T12:00:00Z"),
        pull(3, "2026-11-03T12:00:00Z", "2026-11-03T12:00:00Z"),
        pull(4, "2026-11-03T12:00:00Z", null),
        pull(5, "2026-11-03T12:00:00Z", "2026-11-03T12:00:00Z"),
        pull(6, "2026-11-04T10:00:00Z", "2026-11-04T10:00:00Z"),
      ],
      runs: [],
    }),
  );
  const spec = (until: string, window: number, minSample = 1, days = 1) => ({
    until,
    window,
    days,
    minSample,
  });
  const lead = (until: string, window: number, minSample = 1) => {
    const [summary] = summaryRows(rows, spec(until, window, minSample), data);
    return [summary?.lead_time_n, summary?.lead_time_p50_hours, summary?.lead_time_p90_hours];
  };

  it("counts the window's changes with a lead time by merge day and gives nearest-rank p50 and p90", () => {
    expect(lead("2026-11-02", 1)).toEqual([2, 2, 21.5]);
    expect(lead("2026-11-03", 1)).toEqual([1, 5, 5]);
    expect(lead("2026-11-04", 3)).toEqual([4, 5, 21.5]);
    expect(lead("2026-11-04", 2)).toEqual([2, 5, 10]);
  });

  it("applies --min-sample to lead_time_n and leaves p50 and p90 of no lead time empty", () => {
    expect(lead("2026-11-04", 3, 5)).toEqual([4, null, null]);
    expect(lead("2026-11-04", 3, 4)).toEqual([4, 5, 21.5]);
    expect(lead("2026-11-05", 1)).toEqual([0, null, null]);
  });

  it("leaves all three empty for a window the snapshot does not cover, and without a snapshot", () => {
    expect(lead("2026-11-02", 2)).toEqual([null, null, null]);
    expect(lead("2026-11-06", 1)).toEqual([null, null, null]);
    const [summary] = summaryRows(rows, spec("2026-11-02", 1));
    expect([summary?.lead_time_n, summary?.lead_time_p50_hours]).toEqual([null, null]);
  });

  it("prints one decimal in CSV and numbers in JSON", () => {
    const summary = summaryRows(rows, spec("2026-11-02", 1), data);
    expect(summaryCsv(summary).split("\n")[1]).toMatch(/,2,2\.0,21\.5,0\.0,0\.0,,0,,,,,,,,,,,$/);
    expect(summaryJson(sha("1"), spec("2026-11-02", 1), summary)).toContain(
      '"lead_time_n": 2,\n      "lead_time_p50_hours": 2,\n      "lead_time_p90_hours": 21.5,',
    );
  });

  it("words the lead time in text: p50 and p90 with the fraction of changes, why it is empty, or the snapshot's bounds", () => {
    const text = (until: string, window: number, minSample = 1) =>
      summaryText(
        summaryRows(rows, spec(until, window, minSample), data),
        spec(until, window, minSample),
        data,
      )
        .split("\n")
        .filter((line) => line.includes("lead time"));
    expect(text("2026-11-02", 1)).toEqual(["  lead time p50 2.0 h, p90 21.5 h (2 of 2 changes)"]);
    expect(text("2026-11-03", 1)).toEqual(["  lead time p50 5.0 h, p90 5.0 h (1 of 2 changes)"]);
    expect(text("2026-11-04", 3, 5)).toEqual([
      "  lead time - (4 of 5 changes: below the minimum sample of 5 changes)",
    ]);
    expect(text("2026-11-05", 1)).toEqual([
      "  lead time - (0 of 0 changes: no changes in the window)",
    ]);
    expect(text("2026-11-02", 2)).toEqual([
      "  not measured: lead time (the snapshot starts 2026-11-02)",
    ]);
    expect(text("2026-11-06", 1)).toEqual([
      "  not measured: lead time (the snapshot ends 2026-11-05)",
    ]);
  });

  it("says no change has a lead time when the window's changes have none", () => {
    const only = [row("4", 4, "2026-11-03T18:00:00Z")];
    const text = summaryText(
      summaryRows(only, spec("2026-11-03", 1), data),
      spec("2026-11-03", 1),
      data,
    );
    expect(text).toContain(
      "  lead time - (0 of 1 changes: no change in the window has a lead time)\n",
    );
  });
});
