import { describe, expect, it } from "vitest";
import {
  NO_JOB_DATA,
  changesCi,
  changesCsv,
  changesText,
  ciAttempts,
  ciCounts,
  ciData,
  ciGap,
  ciMinutes,
  ciMinutesGap,
  parseGithubSnapshot,
  pullCovered,
  pullOfChange,
  pullRuns,
  runSeconds,
  summaryCsv,
  summaryRows,
  summaryText,
  windowSeconds,
} from "./index.ts";
import type {
  ChangeLeadTime,
  ChangeRow,
  GithubSnapshot,
  SnapshotPull,
  SnapshotRun,
} from "./index.ts";

const sha = (digit: string) => digit.repeat(40);

/** A run of `.github/workflows/<workflow>` with `conclusions` as its attempts 1 to n. */
function run(
  id: number,
  createdAt: string,
  conclusions: readonly (string | null)[],
  extra: Partial<SnapshotRun> = {},
): SnapshotRun {
  return {
    id,
    workflow: ".github/workflows/gate.yml",
    event: "pull_request",
    headSha: sha("1"),
    headBranch: "agent/1-a",
    createdAt,
    attempts: conclusions.map((conclusion, i) => ({
      attempt: i + 1,
      conclusion,
      startedAt: createdAt,
    })),
    ...extra,
  };
}

/** A merged PR `number` from `agent/<number>-a`, open from `createdAt` to `mergedAt`. */
function pull(number: number, createdAt: string, mergedAt: string): SnapshotPull {
  return {
    number,
    headRefName: `agent/${String(number)}-a`,
    headSha: sha("1"),
    createdAt,
    mergedAt,
    mergeCommit: sha(String(number)),
    firstCommitAt: null,
  };
}

/** A change row of commit `commit` with PR `pr`. */
function change(commit: string, pr: number | null, mergedAt = "2026-11-03T09:00:00Z"): ChangeRow {
  return {
    mergedAt,
    commit,
    pr,
    kind: "change",
    evidence: "no",
    evidenceIssues: [],
    mediaEvidence: false,
    revertedBy: null,
    reverts: null,
  };
}

/** A snapshot from 11-01, fetched on 11-05, checked by `parseGithubSnapshot`. */
function snapshot(pulls: SnapshotPull[], runs: SnapshotRun[]): GithubSnapshot {
  return parseGithubSnapshot({
    schema: 1,
    repo: "acme/widgets",
    since: "2026-11-01",
    fetchedAt: "2026-11-05T12:00:00Z",
    pulls,
    runs,
  });
}

/** `[runId, attempt, flaky]` of every counted attempt. */
const judged = (runs: SnapshotRun[]) =>
  ciAttempts(runs).map(({ runId, attempt, flaky }) => [runId, attempt, flaky]);

describe("ciAttempts", () => {
  it("judges a re-run attempt that passes right after a failed one flaky", () => {
    expect(judged([run(1, "2026-11-02T10:00:00Z", ["failure", "success"])])).toEqual([
      [1, 1, false],
      [1, 2, true],
    ]);
  });

  it("judges the first success of a later run of the same workflow, event and commit flaky", () => {
    const runs = [
      run(1, "2026-11-02T10:00:00Z", ["failure"]),
      run(2, "2026-11-02T11:00:00Z", ["success"]),
      run(3, "2026-11-02T12:00:00Z", ["success"]),
    ];
    expect(judged(runs)).toEqual([
      [1, 1, false],
      [2, 1, true],
      [3, 1, false],
    ]);
  });

  it("skips cancelled, skipped, timed-out and unfinished attempts, also between a failure and a success", () => {
    const runs = [
      run(1, "2026-11-02T10:00:00Z", ["failure", "cancelled", "skipped", "timed_out", null]),
      run(2, "2026-11-02T11:00:00Z", ["cancelled", "success"]),
    ];
    expect(judged(runs)).toEqual([
      [1, 1, false],
      [2, 2, true],
    ]);
  });

  it("orders runs by createdAt, then id, not by id alone", () => {
    const runs = [
      run(1, "2026-11-02T12:00:00Z", ["success"]),
      run(2, "2026-11-02T10:00:00Z", ["failure"]),
    ];
    expect(judged(runs)).toEqual([
      [1, 1, true],
      [2, 1, false],
    ]);
    const sameTime = [
      run(4, "2026-11-02T10:00:00Z", ["success"]),
      run(3, "2026-11-02T10:00:00Z", ["failure"]),
    ];
    expect(judged(sameTime)).toEqual([
      [3, 1, false],
      [4, 1, true],
    ]);
  });

  it("does not link runs of another workflow, event or commit", () => {
    const runs = [
      run(1, "2026-11-02T10:00:00Z", ["failure"]),
      run(2, "2026-11-02T11:00:00Z", ["success"], { workflow: ".github/workflows/other.yml" }),
      run(3, "2026-11-02T11:00:00Z", ["success"], { event: "push", headBranch: "main" }),
      run(4, "2026-11-02T11:00:00Z", ["success"], { headSha: sha("2") }),
    ];
    expect(judged(runs).map(([, , flaky]) => flaky)).toEqual([false, false, false, false]);
  });

  it("counts push, pull_request and merge_group runs and leaves out pull_request_target and others", () => {
    const events = ["push", "pull_request", "merge_group", "pull_request_target", "schedule"];
    const runs = events.map((event, i) =>
      run(i + 1, "2026-11-02T10:00:00Z", ["failure"], { event }),
    );
    expect(judged(runs).map(([id]) => id)).toEqual([1, 2, 3]);
  });

  it("puts an attempt on the UTC day of its startedAt, the run's createdAt when null", () => {
    const late = run(1, "2026-11-02T23:59:00Z", ["failure", "success"]);
    const attempts = late.attempts.map((attempt, i) =>
      i === 0 ? { ...attempt, startedAt: null } : { ...attempt, startedAt: "2026-11-03T00:10:00Z" },
    );
    expect(ciAttempts([{ ...late, attempts }]).map(({ day }) => day)).toEqual([
      "2026-11-02",
      "2026-11-03",
    ]);
  });
});

describe("ciGap and ciCounts", () => {
  const ci = { since: "2026-11-01", until: "2026-11-05" };

  it("names the snapshot's first or last day when the window reaches past it", () => {
    expect(ciGap(ci, "2026-10-31", "2026-11-02")).toBe("the snapshot starts 2026-11-01");
    expect(ciGap(ci, "2026-11-04", "2026-11-06")).toBe("the snapshot ends 2026-11-05");
    expect(ciGap(ci, "2026-11-01", "2026-11-05")).toBeNull();
  });

  it("counts the attempts of the days from first to last, both included", () => {
    const attempts = ciAttempts([
      run(1, "2026-11-01T23:00:00Z", ["failure", "success"]),
      run(2, "2026-11-02T00:00:00Z", ["success"], { headSha: sha("2") }),
      run(3, "2026-11-04T00:00:00Z", ["success"], { headSha: sha("3") }),
    ]);
    expect(ciCounts(attempts, "2026-11-01", "2026-11-02")).toEqual({ runs: 3, flaky: 1 });
    expect(ciCounts(attempts, "2026-11-02", "2026-11-03")).toEqual({ runs: 1, flaky: 0 });
  });
});

describe("matching changes to PRs and runs", () => {
  const one = pull(1, "2026-11-02T08:00:00Z", "2026-11-03T09:00:00Z");
  const two = pull(2, "2026-11-02T08:00:00Z", "2026-11-03T09:00:00Z");

  it("matches the PR whose mergeCommit is the change's commit before the one with its number", () => {
    expect(pullOfChange([one, two], change(sha("2"), 1))).toBe(two);
    expect(pullOfChange([one, two], change(sha("9"), 1))).toBe(one);
    expect(pullOfChange([one, two], change(sha("9"), 3))).toBeNull();
    expect(pullOfChange([one, two], change(sha("9"), null))).toBeNull();
  });

  it("takes the runs on the PR's branch from its createdAt to its mergedAt, both included", () => {
    const runs = [
      run(1, "2026-11-02T07:59:59Z", ["failure"]),
      run(2, "2026-11-02T08:00:00Z", ["success"]),
      run(3, "2026-11-03T09:00:00Z", ["success"]),
      run(4, "2026-11-03T09:00:01Z", ["success"]),
      run(5, "2026-11-02T10:00:00Z", ["success"], { headBranch: "agent/2-a" }),
      run(6, "2026-11-03T09:00:00Z", ["success"], { headBranch: "main", event: "push" }),
    ];
    expect(pullRuns(runs, one).map(({ id }) => id)).toEqual([2, 3]);
  });

  it("counts only PRs created on or after the snapshot's since", () => {
    expect(pullCovered("2026-11-02", one)).toBe(true);
    expect(pullCovered("2026-11-03", one)).toBe(false);
  });

  it("gives each change with a covered PR its counted and flaky attempts; others stay unmeasured", () => {
    const early = pull(3, "2026-10-31T08:00:00Z", "2026-11-02T09:00:00Z");
    const data = ciData(
      snapshot(
        [one, two, early],
        [
          run(1, "2026-11-02T09:00:00Z", ["failure", "success"]),
          run(2, "2026-11-02T09:00:00Z", ["failure"], {
            workflow: ".github/workflows/protected-paths.yml",
            event: "pull_request_target",
          }),
          run(3, "2026-11-02T10:00:00Z", ["success"], { headBranch: "agent/3-a" }),
        ],
      ),
    );
    const rows = [
      change(sha("9"), 1),
      change(sha("2"), null),
      change(sha("3"), 3),
      change(sha("8"), 7),
    ];
    expect([...changesCi(data, rows)]).toEqual([
      [sha("9"), { runs: 2, flaky: 1, minutes: null }],
      [sha("2"), { runs: 0, flaky: 0, minutes: null }],
    ]);
  });
});

describe("the CI columns of metrics changes", () => {
  const rows = [change(sha("9"), 1), change(sha("8"), null)];
  const github = {
    ci: new Map([[sha("9"), { runs: 2, flaky: 1, minutes: 14.5 }]]),
    leadTimes: new Map<string, ChangeLeadTime>(),
    jobData: true,
  };

  it("fills ci_runs, ci_flaky_runs and ci_minutes in CSV and text; a change without counts stays empty", () => {
    expect(changesCsv(rows, github).split("\n").slice(1, 3)).toEqual([
      `2026-11-03T09:00:00Z,${sha("9")},1,change,no,,no,,,,,2,1,14.5,,,,,,`,
      `2026-11-03T09:00:00Z,${sha("8")},,change,no,,no,,,,,,,,,,,,,`,
    ]);
    expect(changesText(rows, github).split("\n")).toEqual([
      "2026-11-03T09:00:00Z 9999999 #1 change evidence=no media=no reverted_by=- ci_runs=2 ci_flaky_runs=1 lead_time_hours=- ci_minutes=14.5",
      "2026-11-03T09:00:00Z 8888888 - change evidence=no media=no reverted_by=- ci_runs=- ci_flaky_runs=- lead_time_hours=- ci_minutes=-",
      "2 changes, 0 with evidence, 0 with media evidence, 0 reverted, 0 unresolved reverts",
      "tokens: 0 of 2 changes (none has a valid usage file in a passing bundle)",
      "not measured: rounds (no change has a valid rounds file in a passing bundle)",
      "lead time: 0 of 2 changes; 2 without a snapshot PR, 0 without a first commit, 0 skipped (started after the merge)",
      "ci minutes: 1 of 2 changes; 1 without their runs in the snapshot, 0 with a run without job data",
      "",
    ]);
  });

  it("prints exactly what it printed before without a snapshot", () => {
    expect(changesCsv(rows, null)).toBe(changesCsv(rows));
    expect(changesText(rows, null)).toBe(changesText(rows));
    expect(changesText(rows)).not.toContain("ci_runs=");
  });
});

describe("the flake-rate columns of metrics summary", () => {
  const data = ciData(
    snapshot(
      [],
      [
        run(1, "2026-11-01T10:00:00Z", ["failure", "success"]),
        run(2, "2026-11-02T10:00:00Z", ["success"], { headSha: sha("2") }),
        run(3, "2026-11-02T11:00:00Z", ["failure"], { headSha: sha("3") }),
      ],
    ),
  );
  const spec = (until: string, window: number, minSample = 1) => ({
    until,
    window,
    days: 1,
    minSample,
  });
  const flake = (until: string, window: number, minSample = 1) => {
    const [row] = summaryRows([], spec(until, window, minSample), data);
    return [row?.ci_runs, row?.ci_flaky_runs, row?.flake_rate];
  };

  it("counts the window's attempts and rounds the rate to four decimals", () => {
    expect(flake("2026-11-02", 2)).toEqual([4, 1, 0.25]);
    expect(flake("2026-11-02", 1)).toEqual([2, 0, 0]);
    expect(summaryCsv(summaryRows([], spec("2026-11-02", 2), data))).toContain(",4,1,0.2500,");
  });

  it("applies --min-sample to ci_runs and leaves the rate of no attempts empty", () => {
    expect(flake("2026-11-02", 2, 5)).toEqual([4, 1, null]);
    expect(flake("2026-11-04", 1)).toEqual([0, 0, null]);
  });

  it("leaves all three empty for a window the snapshot does not cover", () => {
    expect(flake("2026-11-02", 3)).toEqual([null, null, null]);
    expect(flake("2026-11-06", 1)).toEqual([null, null, null]);
  });

  it("computes nothing without a snapshot", () => {
    expect(summaryRows([], spec("2026-11-02", 2))).toEqual(
      summaryRows([], spec("2026-11-02", 2), null),
    );
    const [row] = summaryRows([], spec("2026-11-02", 2));
    expect([row?.ci_runs, row?.ci_flaky_runs, row?.flake_rate]).toEqual([null, null, null]);
  });

  it("words the flake rate in text: rate and fraction, too few attempts, or the snapshot's bounds", () => {
    const text = (until: string, window: number, minSample = 1) =>
      summaryText(
        summaryRows([], spec(until, window, minSample), data),
        spec(until, window, minSample),
        data,
      )
        .split("\n")
        .filter((line) => line.includes("flake rate"));
    expect(text("2026-11-02", 2)).toEqual(["  flake rate 0.2500 (1 of 4 CI attempts)"]);
    expect(text("2026-11-02", 2, 5)).toEqual([
      "  flake rate - (1 of 4 CI attempts: below the minimum sample of 5 CI attempts)",
    ]);
    expect(text("2026-11-04", 1)).toEqual([
      "  flake rate - (0 of 0 CI attempts: no CI attempts in the window)",
    ]);
    expect(text("2026-11-02", 3)).toEqual([
      "  not measured: flake rate (the snapshot starts 2026-11-01)",
    ]);
    expect(text("2026-11-06", 1)).toEqual([
      "  not measured: flake rate (the snapshot ends 2026-11-05)",
    ]);
  });
});

/**
 * `r` with jobs: for attempt i, one job per entry of `seconds[i]`, each lasting that many seconds
 * from the attempt's start (the run's `createdAt` when it has none).
 */
function timed(r: SnapshotRun, ...seconds: (readonly number[])[]): SnapshotRun {
  return {
    ...r,
    attempts: r.attempts.map((attempt, i) => {
      const start = attempt.startedAt ?? r.createdAt;
      const end = (s: number) => new Date(Date.parse(start) + s * 1000).toISOString();
      const jobs = (seconds[i] ?? []).map((s, k) => ({
        name: `job-${String(k)}`,
        startedAt: start,
        completedAt: end(s).replace(".000Z", "Z"),
      }));
      return { ...attempt, jobs };
    }),
  };
}

describe("CI minutes of a run and of a change", () => {
  it("sums completedAt − startedAt of every job of every attempt in whole seconds; a run without jobs has none", () => {
    const twice = timed(run(1, "2026-11-02T09:00:00Z", ["failure", "success"]), [60, 30], [90]);
    expect(runSeconds(twice)).toBe(180);
    const odd: SnapshotRun = {
      ...twice,
      attempts: [
        {
          attempt: 1,
          conclusion: "success",
          startedAt: null,
          jobs: [
            {
              name: "a",
              startedAt: "2026-11-02T09:00:00.9Z",
              completedAt: "2026-11-02T09:00:10.1Z",
            },
            { name: "b", startedAt: "2026-11-02T09:00:10Z", completedAt: "2026-11-02T09:00:05Z" },
          ],
        },
      ],
    };
    expect(runSeconds(odd)).toBe(10);
    expect(runSeconds(run(2, "2026-11-02T09:00:00Z", ["success"]))).toBeNull();
  });

  it("rounds minutes half up to one decimal, also per change, in whole numbers", () => {
    expect([27, 32, 33, 783, 870, 3183].map((s) => ciMinutes(s))).toEqual([
      0.5, 0.5, 0.6, 13.1, 14.5, 53.1,
    ]);
    expect([ciMinutes(870, 2), ciMinutes(333, 2), ciMinutes(0, 3)]).toEqual([7.3, 2.8, 0]);
  });

  it("gives a change the minutes of all jobs of its PR's runs, every event and workflow; none when one of them lacks jobs", () => {
    const one = pull(1, "2026-11-02T08:00:00Z", "2026-11-03T09:00:00Z");
    const two = pull(2, "2026-11-02T08:00:00Z", "2026-11-03T09:00:00Z");
    const data = ciData(
      snapshot(
        [one, two],
        [
          timed(run(1, "2026-11-02T09:00:00Z", ["failure", "success"]), [480], [360]),
          timed(
            run(2, "2026-11-02T09:00:00Z", ["failure"], {
              workflow: ".github/workflows/protected-paths.yml",
              event: "pull_request_target",
            }),
            [30],
          ),
          timed(
            run(3, "2026-11-03T09:00:05Z", ["success"], { headBranch: "main", event: "push" }),
            [420],
          ),
          timed(run(4, "2026-11-02T10:00:00Z", ["success"], { headBranch: "agent/2-a" }), [300]),
          run(5, "2026-11-02T11:00:00Z", [null], { headBranch: "agent/2-a" }),
        ],
      ),
    );
    expect([...changesCi(data, [change(sha("9"), 1), change(sha("8"), 2)])]).toEqual([
      [sha("9"), { runs: 2, flaky: 1, minutes: 14.5 }],
      [sha("8"), { runs: 1, flaky: 0, minutes: null }],
    ]);
  });

  it("leaves every change's minutes empty for a snapshot without job data, and says why", () => {
    const data = ciData(
      snapshot(
        [pull(1, "2026-11-02T08:00:00Z", "2026-11-03T09:00:00Z")],
        [run(1, "2026-11-02T09:00:00Z", ["success"], { headBranch: "main" })],
      ),
    );
    expect(data.jobData).toBe(false);
    const rows = [change(sha("9"), 1)];
    const ci = changesCi(data, rows);
    expect([...ci]).toEqual([[sha("9"), { runs: 0, flaky: 0, minutes: null }]]);
    const lines = changesText(rows, { ci, leadTimes: new Map(), jobData: false }).split("\n");
    expect(lines.slice(-2)).toEqual([`not measured: ci_minutes (${NO_JOB_DATA})`, ""]);
  });
});

describe("the CI-minutes columns of metrics summary", () => {
  const data = ciData(
    snapshot(
      [],
      [
        timed(run(1, "2026-11-01T10:00:00Z", ["failure", "success"]), [120], [60]),
        timed(
          run(2, "2026-11-02T10:00:00Z", ["success"], { headBranch: "main", event: "push" }),
          [33],
        ),
        timed(
          run(3, "2026-11-02T23:59:00Z", ["failure"], {
            workflow: ".github/workflows/nightly.yml",
            event: "schedule",
            headBranch: "main",
          }),
          [120],
        ),
        run(4, "2026-11-04T10:00:00Z", [null]),
      ],
    ),
  );
  const rows = [
    change(sha("a"), 1, "2026-11-02T09:00:00Z"),
    change(sha("b"), 2, "2026-11-02T12:00:00Z"),
  ];
  const spec = (until: string, window: number, minSample = 1) => ({
    until,
    window,
    days: 1,
    minSample,
  });
  const minutes = (until: string, window: number, minSample = 1, ci = data) => {
    const [row] = summaryRows(rows, spec(until, window, minSample), ci);
    return [row?.ci_minutes, row?.ci_minutes_per_change];
  };
  const text = (until: string, window: number, minSample = 1, ci = data) =>
    summaryText(
      summaryRows(rows, spec(until, window, minSample), ci),
      spec(until, window, minSample),
      ci,
    )
      .split("\n")
      .filter((line) => / CI minutes|tokens/.test(line));

  it("sums the jobs that started in the window, whatever their branch or event, and divides by its changes", () => {
    expect(windowSeconds(data.runs, "2026-11-01", "2026-11-02")).toBe(333);
    expect(minutes("2026-11-02", 2)).toEqual([5.6, 2.8]);
    expect(minutes("2026-11-02", 1)).toEqual([2.6, 1.3]);
    expect(summaryCsv(summaryRows(rows, spec("2026-11-02", 2), data))).toMatch(
      /,5\.6,2\.8,,0,,,,,,,0,0,,,\n$/,
    );
  });

  it("applies --min-sample to changes; a window without changes has minutes but none per change", () => {
    expect(minutes("2026-11-02", 2, 3)).toEqual([5.6, null]);
    expect(minutes("2026-11-03", 1)).toEqual([0, null]);
  });

  it("leaves both empty when the snapshot does not cover the window, holds no job data, or a run started in it or the day before lacks jobs", () => {
    expect(minutes("2026-11-02", 3)).toEqual([null, null]);
    expect(minutes("2026-11-06", 1)).toEqual([null, null]);
    expect(minutes("2026-11-04", 1)).toEqual([null, null]);
    expect(minutes("2026-11-05", 1)).toEqual([null, null]);
    expect(ciMinutesGap(data, "2026-11-04", "2026-11-05")).toBe(
      "1 run without job data started in the window or the day before",
    );
    const old = ciData(snapshot([], [run(1, "2026-11-01T10:00:00Z", ["success"])]));
    expect(minutes("2026-11-02", 2, 1, old)).toEqual([null, null]);
  });

  it("never sums part of a window whose jobs may include those of a run started late the day before", () => {
    const late = ciData(
      snapshot(
        [],
        [
          run(1, "2026-11-03T23:30:00Z", [null]),
          timed(run(2, "2026-11-04T10:00:00Z", ["success"]), [600]),
        ],
      ),
    );
    expect(minutes("2026-11-04", 1, 1, late)).toEqual([null, null]);
    expect(minutes("2026-11-05", 1, 1, late)).toEqual([0, null]);
    const two = ciData(
      snapshot(
        [],
        [run(1, "2026-11-03T23:30:00Z", [null]), run(2, "2026-11-04T01:00:00Z", [null])],
      ),
    );
    expect(ciMinutesGap({ ...two, jobData: true }, "2026-11-04", "2026-11-04")).toBe(
      "2 runs without job data started in the window or the day before",
    );
  });

  it("words CI minutes and tokens in text", () => {
    const tokens =
      "  not measured: tokens (no change in the window has a valid usage file in a passing bundle)";
    expect(text("2026-11-02", 2)).toEqual(["  CI minutes 5.6, per change 2.8 (2 changes)", tokens]);
    expect(text("2026-11-02", 2, 3)[0]).toBe(
      "  CI minutes 5.6, per change - (2 changes: below the minimum sample of 3 changes)",
    );
    expect(text("2026-11-03", 1)[0]).toBe(
      "  CI minutes 0.0, per change - (0 changes: no changes in the window)",
    );
    expect(text("2026-11-04", 1)[0]).toBe(
      "  not measured: CI minutes (1 run without job data started in the window or the day before)",
    );
    expect(text("2026-11-02", 3)[0]).toBe(
      "  not measured: CI minutes (the snapshot starts 2026-11-01)",
    );
    const old = ciData(snapshot([], [run(1, "2026-11-01T10:00:00Z", ["success"])]));
    expect(text("2026-11-02", 2, 1, old)[0]).toBe(`  not measured: CI minutes (${NO_JOB_DATA})`);
  });
});
