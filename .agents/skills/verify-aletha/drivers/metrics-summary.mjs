// Driver of features/metrics-summary.md: `aletha metrics summary`. Contract: ../SKILL.md.
import { cpSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  FIXTURES,
  OWNER_MARKER,
  commitAt,
  expectExact,
  expectRun,
  git,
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
  "metrics/github/snapshot.json",
  "metrics/github/reviews.json",
  "metrics/usage/usage.jsonl",
  "metrics/usage/advisory.jsonl",
  "metrics/rounds/rounds.jsonl",
  "metrics/rounds/green.jsonl",
  "metrics/rounds/invalid.jsonl",
];

const HEADER =
  "date,window_days,changes,reverted,reverts_unresolved,revert_rate,evidence_changes,evidence_share,media_evidence_changes,media_evidence_share,ci_runs,ci_flaky_runs,flake_rate,lead_time_n,lead_time_p50_hours,lead_time_p90_hours,ci_minutes,ci_minutes_per_change,tokens_per_change,token_changes,cost_per_change_usd,rounds_changes,break_changes,break_rate,red_rounds_per_change,baseline_violations,trust_changes,trust_sample,trust_rate,classes_enforced,enforce_days_p50";
const noTrust = (why) => `  not measured: trust quota (${why})`;
const NO_TRUST = noTrust("needs a GitHub snapshot");
const NO_REVIEWS = noTrust("the snapshot holds no reviews; fetch it again");
const noQueue = (day) =>
  `  not measured: days to a check (no readable .aletha/corrections.jsonl at the last change on or before ${day})`;
/** The last three lines of a block without a baseline, a snapshot and a correction queue. */
const noBaseline = (day, trust = NO_TRUST) =>
  [
    `  not measured: baseline violations (no readable .aletha/baseline.json at the last change on or before ${day})`,
    trust,
    noQueue(day),
  ].join("\n");
const NO_ROUNDS =
  "  not measured: break rate (no change in the window has a valid rounds file in a passing bundle)";
const NOT_MEASURED = [
  "  not measured: flake rate (needs a GitHub snapshot)",
  NO_ROUNDS,
  "  not measured: lead time (needs a GitHub snapshot)",
  "  not measured: CI minutes (needs a GitHub snapshot)",
  "  not measured: tokens (no change in the window has a valid usage file in a passing bundle)",
];
const SNAPSHOT_LINE =
  "github snapshot: acme/widgets from 2026-11-01, fetched 2026-11-05T12:00:00Z; not compared: no GitHub origin remote";
const TOKENS = NOT_MEASURED[4];

/**
 * A CSV row: the ten git columns, the three flake-rate, three lead-time and two CI-minutes
 * columns, then the token columns of a window without usage files (`tokens_per_change` empty,
 * `token_changes` 0, `cost_per_change_usd` empty) and the four break-rate columns of a window
 * without rounds files, all empty. The history has no baseline and no correction queue, and the
 * snapshot, written before reviews were fetched, gives no trust columns.
 */
const csvRow = (git, ci, lead, minutes) =>
  [...git, ...ci, ...lead, ...minutes, "", "0", ...Array(11).fill("")].join(",");

/** Copies the fixture bundle of `issue` into `.aletha/evidence/<issue>/` of `repo`. */
function addBundle(repo, issue) {
  cpSync(
    join(FIXTURES, "metrics/history", String(issue)),
    join(repo, ".aletha/evidence", String(issue)),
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

/**
 * Two changes on 2026-11-02, each with a passing bundle that holds a copy of
 * fixtures/metrics/usage/usage.jsonl (9565 tokens, 0.2110 USD each): the token columns and line.
 */
function driveTokens() {
  const repo = makeTempDir();
  initRepo(repo, [OWNER_MARKER]);
  commitAt(repo, "chore: root", "2026-11-01T09:00:00Z", { "README.md": "widgets\n" });
  for (const [issue, at] of [
    [1, "2026-11-02T09:00:00Z"],
    [4, "2026-11-02T10:00:00Z"],
  ]) {
    addBundle(repo, issue);
    cpSync(
      join(FIXTURES, "metrics/usage/usage.jsonl"),
      join(repo, `.aletha/evidence/${String(issue)}/usage.jsonl`),
    );
    commitAt(repo, `feat: ${String(issue)} (#${String(issue)})`, at, {
      [`${String(issue)}.txt`]: "x\n",
    });
  }
  const day = ["metrics", "summary", "--until", "2026-11-02", "--window", "1"];
  expectExact({
    label: "csv: tokens_per_change, token_changes and cost_per_change_usd from the usage files",
    args: [...day, "--format", "csv"],
    cwd: repo,
    exit: 0,
    out: `${HEADER}\n2026-11-02,1,2,0,0,0.0000,2,1.0000,1,0.5000,,,,,,,,,9565,2,0.2110,,,,,,,,,,\n`,
  });
  expectExact({
    label: "text: the tokens line, then '-' below --min-sample changes with tokens",
    args: [...day, "--min-sample", "3"],
    cwd: repo,
    exit: 0,
    out: [
      "2026-11-02: 1 day, 2026-11-02 to 2026-11-02",
      "  changes 2",
      "  revert rate - (0 of 2: below the minimum sample of 3 changes)",
      "  unresolved reverts 0",
      "  evidence share - (2 of 2: below the minimum sample of 3 changes)",
      "  media evidence share - (1 of 2: below the minimum sample of 3 changes)",
      ...NOT_MEASURED.slice(0, 4),
      "  tokens per change - (2 of 2 changes: below the minimum sample of 3 changes)",
      noBaseline("2026-11-02"),
      "",
    ].join("\n"),
  });
  const record = ".aletha/evidence/1/evidence.json";
  const usage = ".aletha/evidence/1/usage.jsonl";
  commitAt(repo, "feat: mixed (#41)", "2026-11-03T09:00:00Z", {
    [record]: readFileSync(join(repo, record), "utf8").replaceAll("1".repeat(64), "2".repeat(64)),
    [usage]:
      readFileSync(join(repo, usage), "utf8") +
      readFileSync(join(FIXTURES, "metrics/usage/advisory.jsonl"), "utf8"),
  });
  expectExact({
    label: "one mixed change: sessions again, two new local calls, no replay or partial price",
    args: ["metrics", "summary", "--until", "2026-11-03", "--window", "1", "--format", "csv"],
    cwd: repo,
    exit: 0,
    out: `${HEADER}\n2026-11-03,1,1,0,0,0.0000,1,1.0000,0,0.0000,,,,,,,,,9579,1,,,,,,,,,,,\n`,
  });
}

/**
 * Three changes on 2026-11-02: `feat: a (#1)` whose bundle holds fixtures/metrics/rounds/rounds.jsonl
 * (2 red stop rounds, 2 red test runs), `feat: b (#4)` whose bundle holds green.jsonl (0 and 0),
 * `feat: c (#3)` without a bundle; on 11-03 `feat: d (#1)` modifies bundle 1 (its record, and its
 * rounds file now fixtures/metrics/rounds/invalid.jsonl): the change has evidence, but its invalid
 * rounds file counts as none. The break rate divides by the 2 changes with rounds data.
 */
function driveRounds() {
  const repo = makeTempDir();
  initRepo(repo, [OWNER_MARKER]);
  commitAt(repo, "chore: root", "2026-11-01T09:00:00Z", { "README.md": "widgets\n" });
  for (const [issue, file, at] of [
    [1, "rounds.jsonl", "2026-11-02T09:00:00Z"],
    [4, "green.jsonl", "2026-11-02T10:00:00Z"],
  ]) {
    addBundle(repo, issue);
    cpSync(
      join(FIXTURES, "metrics/rounds", file),
      join(repo, `.aletha/evidence/${String(issue)}/rounds.jsonl`),
    );
    commitAt(repo, `feat: ${String(issue)} (#${String(issue)})`, at, {
      [`${String(issue)}.txt`]: "x\n",
    });
  }
  commitAt(repo, "feat: c (#3)", "2026-11-02T11:00:00Z", {
    "c.txt": "c\n",
    ".aletha/baseline.json": '{"schema":1,"counts":{"a.ts":{"eqeqeq":3},"b.ts":{"eqeqeq":2}}}',
  });
  const record = join(repo, ".aletha/evidence/1/evidence.json");
  writeFileSync(record, readFileSync(record, "utf8").replaceAll("1".repeat(64), "2".repeat(64)));
  cpSync(
    join(FIXTURES, "metrics/rounds/invalid.jsonl"),
    join(repo, ".aletha/evidence/1/rounds.jsonl"),
  );
  commitAt(repo, "feat: d (#1)", "2026-11-03T09:00:00Z", {
    "d.txt": "d\n",
    ".aletha/baseline.json": "{",
  });
  const days = ["metrics", "summary", "--until", "2026-11-03", "--window", "1", "--days", "2"];
  expectExact({
    label:
      "csv: break-rate columns over changes with rounds data; baseline_violations is 5, then empty when the baseline and rounds files are invalid",
    args: [...days, "--format", "csv"],
    cwd: repo,
    exit: 0,
    out: [
      HEADER,
      "2026-11-02,1,3,0,0,0.0000,2,0.6667,1,0.3333,,,,,,,,,,0,,2,1,0.5000,1.00,5,,,,,",
      "2026-11-03,1,1,0,0,0.0000,1,1.0000,0,0.0000,,,,,,,,,,0,,,,,,,,,,,",
      "",
    ].join("\n"),
  });
  const block = (minSample, breakLine) => ({
    label:
      minSample === "1"
        ? "text: the break rate right after the flake-rate line, with its fraction and the red stop rounds per change"
        : "text: '-' below --min-sample changes with rounds data, naming how many have it",
    args: [
      "metrics",
      "summary",
      "--until",
      "2026-11-02",
      "--window",
      "1",
      "--min-sample",
      minSample,
    ],
    cwd: repo,
    exit: 0,
    out: [
      "2026-11-02: 1 day, 2026-11-02 to 2026-11-02",
      "  changes 3",
      "  revert rate 0.0000 (0 of 3)",
      "  unresolved reverts 0",
      "  evidence share 0.6667 (2 of 3)",
      "  media evidence share 0.3333 (1 of 3)",
      NOT_MEASURED[0],
      breakLine,
      ...NOT_MEASURED.slice(2),
      "  baseline violations 5",
      NO_TRUST,
      noQueue("2026-11-02"),
      "",
    ].join("\n"),
  });
  expectExact(
    block(
      "1",
      "  break rate 0.5000 (1 of 2 changes with a red test run), red stop rounds per change 1.00",
    ),
  );
  expectExact(
    block(
      "3",
      "  break rate -, red stop rounds per change - (2 of 3 changes with rounds data: below the minimum sample of 3 changes)",
    ),
  );
}

function driveBaseline() {
  const repo = makeTempDir();
  initRepo(repo, [OWNER_MARKER]);
  git(["config", "log.showRoot", "false"], repo);
  mkdirSync(join(repo, ".aletha"));
  const path = ".aletha/baseline.json";
  const file = join(repo, path);
  const seven = '{"schema":1,"counts":{"a.ts":{"eqeqeq":7}}}';
  commitAt(repo, "root", "2026-11-01T10:00:00Z", { [path]: seven, "other.json": seven });
  unlinkSync(file);
  symlinkSync("../other.json", file);
  commitAt(repo, "replace with symlink", "2026-11-02T10:00:00Z", {});
  unlinkSync(file);
  commitAt(repo, "restore regular file", "2026-11-03T10:00:00Z", {
    [path]: '{"schema":2,"counts":{}}',
  });
  expectExact({
    label: "baseline_violations: hidden root diff, symlink instead of a file, then zero counts",
    args: [
      "metrics",
      "summary",
      "--until",
      "2026-11-03",
      "--window",
      "1",
      "--days",
      "3",
      "--format",
      "csv",
    ],
    cwd: repo,
    exit: 0,
    out: [
      HEADER,
      "2026-11-01,1,0,0,0,,0,,0,,,,,,,,,,,0,,,,,,7,,,,,",
      "2026-11-02,1,1,0,0,0.0000,0,0.0000,0,0.0000,,,,,,,,,,0,,,,,,,,,,,",
      "2026-11-03,1,1,0,0,0.0000,0,0.0000,0,0.0000,,,,,,,,,,0,,,,,,0,,,,,",
      "",
    ].join("\n"),
  });
}

/** One line of the correction queue about issue `issue`. */
const correction = (name, date, issue, rule) =>
  `${JSON.stringify({ date, class: name, source: `https://github.com/acme/widgets/issues/${issue}`, note: "what went wrong", rule })}\n`;

/**
 * Four merged pull requests and `fixtures/metrics/github/reviews.json`: #1 merged by a bot (11-02);
 * #2 by a person on a diff approval (11-03); #3 on an evidence approval, reverted on day 14
 * (11-04, 11-18); #4 the same, reverted on day 15 (11-05, 11-20). So 2 of 4. The queue: a class with
 * its second occurrence on 11-03, whose check lands on 11-06 at noon (3.5 days), one that still
 * waits and one with a prose rule.
 */
function driveTrust() {
  const repo = makeTempDir();
  initRepo(repo, [OWNER_MARKER, "github.json"]);
  cpSync(join(FIXTURES, "metrics/github/reviews.json"), join(repo, "github.json"));
  mkdirSync(join(repo, ".aletha"));
  const queue = ".aletha/corrections.jsonl";
  const twice = (name, rule) =>
    correction(name, "2026-11-02", 21, rule) + correction(name, "2026-11-03", 22, rule);
  const others = twice("slow-poll", null) + twice("vague-note", "docs/notes.md");
  commitAt(repo, "chore: root", "2026-11-01T09:00:00Z", { "README.md": "widgets\n" });
  commitAt(repo, "feat: a (#1)", "2026-11-02T09:00:00Z", { "a.txt": "a\n" });
  commitAt(repo, "feat: b (#2)", "2026-11-03T09:00:00Z", {
    "b.txt": "b\n",
    [queue]: twice("loose-parse", null) + others,
  });
  const c = commitAt(repo, "feat: c (#3)", "2026-11-04T09:00:00Z", { "c.txt": "c\n" });
  const d = commitAt(repo, "feat: d (#4)", "2026-11-05T09:00:00Z", { "d.txt": "d\n" });
  commitAt(repo, "chore: a check for loose parses", "2026-11-06T12:00:00Z", {
    [queue]: twice("loose-parse", "gate:lint") + others,
  });
  gitAt(["revert", "--no-edit", c], repo, "2026-11-18T09:00:00Z");
  gitAt(["revert", "--no-edit", d], repo, "2026-11-20T09:00:00Z");
  const args = ["metrics", "summary", "--until", "2026-11-20", "--window", "19"];
  const run = (label, extra, includes) =>
    expectRun({ label, args: [...args, ...extra], cwd: repo, exit: 0, includes });
  run(
    "text --github: the trust quota and the days to a check, with the classes left",
    ["--github", "github.json"],
    [
      "\n  trust quota 0.5000 (2 of 4 pull requests at least 14 days old, without a diff review or a revert within 14 days)\n",
      "\n  days to a check p50 3.5 (1 correction class enforced in the window); 1 class waiting for more than 7 days: slow-poll; 1 class with a prose rule only for more than 7 days: vague-note\n",
    ],
  );
  run(
    "csv --github: the last five columns",
    ["--github", "github.json", "--format", "csv"],
    [`${HEADER}\n`, ",2,4,0.5000,1,3.5\n"],
  );
  run(
    "csv without a snapshot: the trust columns are empty, the correction columns are not",
    ["--format", "csv"],
    [",,,,1,3.5\n"],
  );
  run(
    "text --min-sample 5: four pull requests give no quota",
    ["--github", "github.json", "--min-sample", "5"],
    [
      "\n  trust quota - (2 of 4 pull requests at least 14 days old: below the minimum sample of 5 pull requests)\n",
    ],
  );
}

export default function drive() {
  driveTrust();
  driveTokens();
  driveRounds();
  driveBaseline();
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
      "2026-11-04,5,3,0,0,0.0000,2,0.6667,1,0.3333,,,,,,,,,,0,,,,,,,,,,,",
      "2026-11-05,5,3,1,0,0.3333,2,0.6667,1,0.3333,,,,,,,,,,0,,,,,,,,,,,",
      "2026-11-06,5,3,1,1,0.3333,2,0.6667,1,0.3333,,,,,,,,,,0,,,,,,,,,,,",
      "2026-11-07,5,2,0,1,0.0000,1,0.5000,1,0.5000,,,,,,,,,,0,,,,,,,,,,,",
      "2026-11-08,5,0,0,1,,0,,0,,,,,,,,,,,0,,,,,,,,,,,",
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
      noBaseline("2026-11-04"),
      "",
      "2026-11-05: 5 days, 2026-11-01 to 2026-11-05",
      "  changes 3",
      "  revert rate 0.3333 (1 of 3)",
      "  unresolved reverts 0",
      "  evidence share 0.6667 (2 of 3)",
      "  media evidence share 0.3333 (1 of 3)",
      ...NOT_MEASURED,
      noBaseline("2026-11-05"),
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
      noBaseline("2026-11-03"),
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
        schema: 6,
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
            token_changes: 0,
            cost_per_change_usd: null,
            rounds_changes: null,
            break_changes: null,
            break_rate: null,
            red_rounds_per_change: null,
            baseline_violations: null,
            trust_changes: null,
            trust_sample: null,
            trust_rate: null,
            classes_enforced: null,
            enforce_days_p50: null,
          },
        ],
      },
      null,
      2,
    )}\n`,
  });
  driveSchema(repo, head);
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
  driveGithub(repo, head);
}

/**
 * The flake-rate, lead-time and CI-minutes columns from `fixtures/metrics/github/snapshot.json`
 * (since 11-01, fetched 11-05): counted attempts 3 on 11-01 (a failed run before the PR existed; a
 * run re-run from failure to success: 1 flaky), 4 on 11-02 (a push run; a failed run and a later
 * passing run of the same commit: 1 flaky; a passing run), 2 on 11-03 (a cancelled attempt then a
 * success; a failure on a branch of no merged PR, day from `createdAt`); left out: a
 * `pull_request_target` failure, a `schedule` failure, an unfinished attempt. Lead times by merge
 * day: `feat: a (#1)` 21.5 h on 11-02; `feat: c (#3)` 16.2 h on 11-03 (16 h 14 min 59 s);
 * `feat: b (#4)` none (its PR has no first commit); reverts are no changes. Runner time of the jobs
 * by the day they started, every event and branch: 1110 s on 11-01 (the `pull_request_target`
 * job included), 2073 s on 11-02 (the push run on main and the nightly `schedule` run included),
 * so 3183 s = 53.05 min, rounded half up to 53.1, in the window to 11-02; the unfinished run of
 * 11-03 has no jobs, so no window that holds 11-03 or starts the day after has CI minutes.
 */
function driveGithub(repo, head) {
  cpSync(join(FIXTURES, "metrics/github/snapshot.json"), join(repo, "github.json"));
  const args = ["metrics", "summary", "--github", "github.json", "--window", "2"];
  expectExact({
    label:
      "csv --github: the flake-rate columns, lead_time_n, lead_time_p50_hours, lead_time_p90_hours (nearest rank), ci_minutes and ci_minutes_per_change per window; empty before the snapshot's since, after its fetch day, and while a run in the window lacks jobs",
    args: [...args, "--until", "2026-11-06", "--days", "6", "--format", "csv"],
    cwd: repo,
    exit: 0,
    out: [
      HEADER,
      csvRow(
        ["2026-11-01", "2", "0", "0", "0", "", "0", "", "0", ""],
        ["", "", ""],
        ["", "", ""],
        ["", ""],
      ),
      csvRow(
        ["2026-11-02", "2", "1", "0", "0", "0.0000", "1", "1.0000", "0", "0.0000"],
        ["7", "2", "0.2857"],
        ["1", "21.5", "21.5"],
        ["53.1", "53.1"],
      ),
      csvRow(
        ["2026-11-03", "2", "3", "0", "0", "0.0000", "2", "0.6667", "1", "0.3333"],
        ["6", "1", "0.1667"],
        ["2", "16.2", "21.5"],
        ["", ""],
      ),
      csvRow(
        ["2026-11-04", "2", "2", "0", "0", "0.0000", "1", "0.5000", "1", "0.5000"],
        ["2", "0", "0.0000"],
        ["1", "16.2", "16.2"],
        ["", ""],
      ),
      csvRow(
        ["2026-11-05", "2", "0", "0", "0", "", "0", "", "0", ""],
        ["0", "0", ""],
        ["0", "", ""],
        ["", ""],
      ),
      csvRow(
        ["2026-11-06", "2", "0", "0", "1", "", "0", "", "0", ""],
        ["", "", ""],
        ["", "", ""],
        ["", ""],
      ),
      "",
    ].join("\n"),
  });
  expectExact({
    label:
      "text --github: the snapshot line; flake_rate, lead time and CI minutes with their fractions, or why they are empty; tokens stay unmeasured",
    args: [...args, "--until", "2026-11-02", "--days", "2"],
    cwd: repo,
    exit: 0,
    out: [
      SNAPSHOT_LINE,
      "",
      "2026-11-01: 2 days, 2026-10-31 to 2026-11-01",
      "  changes 0",
      "  revert rate - (0 of 0: no changes in the window)",
      "  unresolved reverts 0",
      "  evidence share - (0 of 0: no changes in the window)",
      "  media evidence share - (0 of 0: no changes in the window)",
      "  not measured: flake rate (the snapshot starts 2026-11-01)",
      NO_ROUNDS,
      "  not measured: lead time (the snapshot starts 2026-11-01)",
      "  not measured: CI minutes (the snapshot starts 2026-11-01)",
      TOKENS,
      noBaseline("2026-11-01", noTrust("the snapshot starts 2026-11-01")),
      "",
      "2026-11-02: 2 days, 2026-11-01 to 2026-11-02",
      "  changes 1",
      "  revert rate 0.0000 (0 of 1)",
      "  unresolved reverts 0",
      "  evidence share 1.0000 (1 of 1)",
      "  media evidence share 0.0000 (0 of 1)",
      "  flake rate 0.2857 (2 of 7 CI attempts)",
      NO_ROUNDS,
      "  lead time p50 21.5 h, p90 21.5 h (1 of 1 changes)",
      "  CI minutes 53.1, per change 53.1 (1 changes)",
      TOKENS,
      noBaseline("2026-11-02", NO_REVIEWS),
      "",
    ].join("\n"),
  });
  expectExact({
    label:
      "text --github: --min-sample applies to ci_runs, lead_time_n and changes; no attempts or changes in the window; a run without jobs; after the fetch day",
    args: [...args, "--until", "2026-11-06", "--days", "3", "--min-sample", "3"],
    cwd: repo,
    exit: 0,
    out: [
      SNAPSHOT_LINE,
      "",
      "2026-11-04: 2 days, 2026-11-03 to 2026-11-04",
      "  changes 2",
      "  revert rate - (0 of 2: below the minimum sample of 3 changes)",
      "  unresolved reverts 0",
      "  evidence share - (1 of 2: below the minimum sample of 3 changes)",
      "  media evidence share - (1 of 2: below the minimum sample of 3 changes)",
      "  flake rate - (0 of 2 CI attempts: below the minimum sample of 3 CI attempts)",
      NO_ROUNDS,
      "  lead time - (1 of 2 changes: below the minimum sample of 3 changes)",
      "  not measured: CI minutes (1 run without job data started in the window or the day before)",
      TOKENS,
      noBaseline("2026-11-04", NO_REVIEWS),
      "",
      "2026-11-05: 2 days, 2026-11-04 to 2026-11-05",
      "  changes 0",
      "  revert rate - (0 of 0: no changes in the window)",
      "  unresolved reverts 0",
      "  evidence share - (0 of 0: no changes in the window)",
      "  media evidence share - (0 of 0: no changes in the window)",
      "  flake rate - (0 of 0 CI attempts: no CI attempts in the window)",
      NO_ROUNDS,
      "  lead time - (0 of 0 changes: no changes in the window)",
      "  not measured: CI minutes (1 run without job data started in the window or the day before)",
      TOKENS,
      noBaseline("2026-11-05", NO_REVIEWS),
      "",
      "2026-11-06: 2 days, 2026-11-05 to 2026-11-06",
      "  changes 0",
      "  revert rate - (0 of 0: no changes in the window)",
      "  unresolved reverts 1",
      "  evidence share - (0 of 0: no changes in the window)",
      "  media evidence share - (0 of 0: no changes in the window)",
      "  not measured: flake rate (the snapshot ends 2026-11-05)",
      NO_ROUNDS,
      "  not measured: lead time (the snapshot ends 2026-11-05)",
      "  not measured: CI minutes (the snapshot ends 2026-11-05)",
      TOKENS,
      noBaseline("2026-11-06", noTrust("the snapshot ends 2026-11-05")),
      "",
    ].join("\n"),
  });
  expectExact({
    label: "json --github: the same numbers as csv and text",
    args: [...args, "--until", "2026-11-02", "--format", "json"],
    cwd: repo,
    exit: 0,
    out: `${JSON.stringify(
      {
        schema: 6,
        ref: head,
        min_sample: 1,
        rows: [
          {
            date: "2026-11-02",
            window_days: 2,
            changes: 1,
            reverted: 0,
            reverts_unresolved: 0,
            revert_rate: 0,
            evidence_changes: 1,
            evidence_share: 1,
            media_evidence_changes: 0,
            media_evidence_share: 0,
            ci_runs: 7,
            ci_flaky_runs: 2,
            flake_rate: 0.2857,
            lead_time_n: 1,
            lead_time_p50_hours: 21.5,
            lead_time_p90_hours: 21.5,
            ci_minutes: 53.1,
            ci_minutes_per_change: 53.1,
            tokens_per_change: null,
            token_changes: 0,
            cost_per_change_usd: null,
            rounds_changes: null,
            break_changes: null,
            break_rate: null,
            red_rounds_per_change: null,
            baseline_violations: null,
            trust_changes: null,
            trust_sample: null,
            trust_rate: null,
            classes_enforced: null,
            enforce_days_p50: null,
          },
        ],
      },
      null,
      2,
    )}\n`,
  });
  driveWithoutJobs(repo);
  gitAt(
    ["remote", "add", "origin", "https://github.com/acme/gadgets.git"],
    repo,
    "2026-11-10T09:00:00Z",
  );
  expectExact({
    label: "--github: a snapshot of another repository than origin is refused, naming both",
    args: [...args, "--until", "2026-11-02"],
    cwd: repo,
    exit: 1,
    out: [
      "metrics summary: the snapshot is of acme/widgets, but the origin remote is acme/gadgets",
      "fix: fetch one of this repository with `aletha metrics fetch --since <YYYY-MM-DD>`",
      "",
    ].join("\n"),
  });
}

/**
 * The same snapshot with every `jobs` key removed, as `metrics fetch` wrote it before it fetched
 * jobs: it still parses, the CI-minutes columns stay empty, and the text says why.
 */
function driveWithoutJobs(repo) {
  const snapshot = JSON.parse(readFileSync(join(repo, "github.json"), "utf8"));
  const runs = snapshot.runs.map((run) => ({
    ...run,
    attempts: run.attempts.map(({ attempt, conclusion, startedAt }) => ({
      attempt,
      conclusion,
      startedAt,
    })),
  }));
  writeFileSync(join(repo, "no-jobs.json"), `${JSON.stringify({ ...snapshot, runs }, null, 2)}\n`);
  const args = ["metrics", "summary", "--github", "no-jobs.json", "--window", "2"];
  expectExact({
    label: "a snapshot without job data: ci_minutes and ci_minutes_per_change empty",
    args: [...args, "--until", "2026-11-02", "--format", "csv"],
    cwd: repo,
    exit: 0,
    out: [
      HEADER,
      csvRow(
        ["2026-11-02", "2", "1", "0", "0", "0.0000", "1", "1.0000", "0", "0.0000"],
        ["7", "2", "0.2857"],
        ["1", "21.5", "21.5"],
        ["", ""],
      ),
      "",
    ].join("\n"),
  });
  expectExact({
    label: "... and the text says why",
    args: [...args, "--until", "2026-11-02"],
    cwd: repo,
    exit: 0,
    out: [
      SNAPSHOT_LINE,
      "",
      "2026-11-02: 2 days, 2026-11-01 to 2026-11-02",
      "  changes 1",
      "  revert rate 0.0000 (0 of 1)",
      "  unresolved reverts 0",
      "  evidence share 1.0000 (1 of 1)",
      "  media evidence share 0.0000 (0 of 1)",
      "  flake rate 0.2857 (2 of 7 CI attempts)",
      NO_ROUNDS,
      "  lead time p50 21.5 h, p90 21.5 h (1 of 1 changes)",
      "  not measured: CI minutes (the snapshot holds no job data; write it again with `aletha metrics fetch`)",
      TOKENS,
      noBaseline("2026-11-02", NO_REVIEWS),
      "",
    ].join("\n"),
  });
}

/**
 * `--schema 1`, the shape before #645: the JSON of 11-03 with the 19 columns up to
 * `tokens_per_change`, the same values as schema 2; an unsupported schema and `--schema` with CSV
 * are refused before git is read.
 */
function driveSchema(repo, head) {
  const day = ["metrics", "summary", "--until", "2026-11-03", "--window", "1"];
  expectExact({
    label: "json --schema 1: schema 1, each row the 19 columns up to tokens_per_change",
    args: [...day, "--format", "json", "--schema", "1"],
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
    label: "--schema 7 is refused, naming the supported schemas and the latest",
    args: [...day, "--format", "json", "--schema", "7"],
    cwd: repo,
    exit: 1,
    out: "metrics summary: --schema 7: supported 1, 2, 3, 4, 5, 6; omit --schema for the latest (6)\n",
  });
  expectExact({
    label: "--schema with --format csv is refused",
    args: [...day, "--format", "csv", "--schema", "1"],
    cwd: repo,
    exit: 1,
    out: "metrics summary: --schema applies to --format json only\n",
  });
}
