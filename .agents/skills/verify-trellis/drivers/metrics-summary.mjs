// Driver of features/metrics-summary.md: `trellis metrics summary`. Contract: ../SKILL.md.
import { cpSync } from "node:fs";
import { join } from "node:path";
import {
  FIXTURES,
  OWNER_MARKER,
  commitAt,
  expectExact,
  gitAt,
  initRepo,
  makeTempDir,
} from "../scripts/drive.mjs";

export const fixtures = [
  "metrics/history/1/evidence.json",
  "metrics/history/1/P1.txt",
  "metrics/history/1/P2.txt",
  "metrics/history/4/evidence.json",
  "metrics/history/4/P1.txt",
];

const HEADER =
  "date,window_days,changes,reverted,reverts_unresolved,revert_rate,evidence_changes,evidence_share,media_evidence_changes,media_evidence_share,ci_runs,ci_flaky_runs,flake_rate,lead_time_n,lead_time_p50_hours,lead_time_p90_hours,ci_minutes,ci_minutes_per_change,tokens_per_change";
const NOT_MEASURED = [
  "  not measured: flake rate (needs a GitHub snapshot)",
  "  not measured: lead time (needs a GitHub snapshot)",
  "  not measured: CI minutes (needs a GitHub snapshot)",
  "  not measured: tokens per change (no data source)",
];

/** Copies the fixture bundle of `issue` into `.trellis/evidence/<issue>/` of `repo`. */
function addBundle(repo, issue) {
  cpSync(
    join(FIXTURES, "metrics/history", String(issue)),
    join(repo, ".trellis/evidence", String(issue)),
    { recursive: true },
  );
}

/**
 * Builds the history of features/metrics-summary.md with fixed dates and identity: three changes
 * (one with evidence, one with media evidence, one without), a revert of the last one merged at
 * 00:00:00Z two days later, an unresolved revert, and the re-land of the reverted change.
 */
function buildHistory(repo) {
  initRepo(repo, [OWNER_MARKER]);
  commitAt(repo, "chore: root", "2026-11-01T09:00:00Z", { "README.md": "widgets\n" });
  addBundle(repo, 1);
  commitAt(repo, "feat: a (#1)", "2026-11-02T10:00:00+01:00", { "a.txt": "a\n" });
  addBundle(repo, 4);
  commitAt(repo, "feat: b (#4)", "2026-11-03T09:00:00Z", { "b.txt": "b\n" });
  const c = commitAt(repo, "feat: c (#3)", "2026-11-03T23:59:59Z", { "c.txt": "c\n" });
  gitAt(["revert", "--no-edit", c], repo, "2026-11-05T00:00:00Z");
  const revert = gitAt(["rev-parse", "HEAD"], repo, "2026-11-05T00:00:00Z");
  commitAt(repo, 'Revert "feat: z"', "2026-11-06T09:00:00Z", { "z.txt": "z\n" });
  gitAt(["revert", "--no-edit", revert], repo, "2026-11-07T09:00:00Z");
  return gitAt(["rev-parse", "HEAD"], repo, "2026-11-07T09:00:00Z");
}

export default function drive() {
  const repo = makeTempDir();
  const head = buildHistory(repo);
  expectExact({
    label:
      "csv: one row per day; the revert counts from its day, the re-land from its day, the unresolved revert while in the window",
    args: [
      "metrics",
      "summary",
      "--until",
      "2026-11-08",
      "--window",
      "5",
      "--days",
      "5",
      "--format",
      "csv",
    ],
    cwd: repo,
    exit: 0,
    out: [
      HEADER,
      "2026-11-04,5,3,0,0,0.0000,2,0.6667,1,0.3333,,,,,,,,,",
      "2026-11-05,5,3,1,0,0.3333,2,0.6667,1,0.3333,,,,,,,,,",
      "2026-11-06,5,3,1,1,0.3333,2,0.6667,1,0.3333,,,,,,,,,",
      "2026-11-07,5,2,0,1,0.0000,1,0.5000,1,0.5000,,,,,,,,,",
      "2026-11-08,5,0,0,1,,0,,0,,,,,,,,,,",
      "",
    ].join("\n"),
  });
  expectExact({
    label: "text: a block per day; a window of exactly --min-sample changes has its rates",
    args: [
      "metrics",
      "summary",
      "--until",
      "2026-11-05",
      "--window",
      "5",
      "--days",
      "2",
      "--min-sample",
      "3",
    ],
    cwd: repo,
    exit: 0,
    out: [
      "2026-11-04: 5 days, 2026-10-31 to 2026-11-04",
      "  changes 3",
      "  revert rate 0.0000 (0 of 3)",
      "  unresolved reverts 0",
      "  evidence share 0.6667 (2 of 3)",
      "  media evidence share 0.3333 (1 of 3)",
      ...NOT_MEASURED,
      "",
      "2026-11-05: 5 days, 2026-11-01 to 2026-11-05",
      "  changes 3",
      "  revert rate 0.3333 (1 of 3)",
      "  unresolved reverts 0",
      "  evidence share 0.6667 (2 of 3)",
      "  media evidence share 0.3333 (1 of 3)",
      ...NOT_MEASURED,
      "",
    ].join("\n"),
  });
  expectExact({
    label: "text: a one-day window below the minimum sample",
    args: ["metrics", "summary", "--until", "2026-11-03", "--window", "1", "--min-sample", "3"],
    cwd: repo,
    exit: 0,
    out: [
      "2026-11-03: 1 day, 2026-11-03 to 2026-11-03",
      "  changes 2",
      "  revert rate - (0 of 2: below the minimum sample of 3 changes)",
      "  unresolved reverts 0",
      "  evidence share - (1 of 2: below the minimum sample of 3 changes)",
      "  media evidence share - (1 of 2: below the minimum sample of 3 changes)",
      ...NOT_MEASURED,
      "",
    ].join("\n"),
  });
  expectExact({
    label: "json: the same numbers, null for what is not measured",
    args: ["metrics", "summary", "--until", "2026-11-03", "--window", "1", "--format", "json"],
    cwd: repo,
    exit: 0,
    out: `${JSON.stringify(
      {
        schema: 1,
        ref: head,
        min_sample: 1,
        rows: [
          {
            date: "2026-11-03",
            window_days: 1,
            changes: 2,
            reverted: 0,
            reverts_unresolved: 0,
            revert_rate: 0,
            evidence_changes: 1,
            evidence_share: 0.5,
            media_evidence_changes: 1,
            media_evidence_share: 0.5,
            ci_runs: null,
            ci_flaky_runs: null,
            flake_rate: null,
            lead_time_n: null,
            lead_time_p50_hours: null,
            lead_time_p90_hours: null,
            ci_minutes: null,
            ci_minutes_per_change: null,
            tokens_per_change: null,
          },
        ],
      },
      null,
      2,
    )}\n`,
  });
  expectExact({
    label: "--days 0 is refused, naming the option",
    args: ["metrics", "summary", "--days", "0"],
    cwd: repo,
    exit: 1,
    out: 'metrics summary: --days must be a whole number from 1 to 3660, got "0"\n',
  });
  expectExact({
    label: "an impossible date is refused, naming the option",
    args: ["metrics", "summary", "--until", "2026-02-30"],
    cwd: repo,
    exit: 1,
    out: 'metrics summary: --until must be a real date YYYY-MM-DD from 1970-01-01 on, got "2026-02-30"\n',
  });
}
