// Driver of features/metrics-changes.md: `aletha metrics changes`. Contract: ../SKILL.md.
import { appendFileSync, cpSync, readFileSync, writeFileSync } from "node:fs";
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
  "metrics/history/2/evidence.json",
  "metrics/history/2/P1.txt",
  "metrics/history/4/evidence.json",
  "metrics/history/4/P1.txt",
  "metrics/github/snapshot.json",
  "metrics/github/invalid-attempts.json",
  "metrics/github/invalid-first-commit.json",
  "metrics/github/invalid-job.json",
  "metrics/usage/usage.jsonl",
  "metrics/usage/advisory.jsonl",
  "metrics/rounds/rounds.jsonl",
  "metrics/rounds/invalid.jsonl",
  "metrics/rounds/green.jsonl",
];

const NOT_MEASURED =
  "not measured: started_at, opened_at, lead_time_hours, ci_runs, ci_flaky_runs, ci_minutes (need the GitHub API)";
const HEADER =
  "merged_at,commit,pr,kind,evidence,evidence_issues,media_evidence,reverted_by,started_at,opened_at,lead_time_hours,ci_runs,ci_flaky_runs,ci_minutes,tokens,tokens_by_model,cost_usd,stop_red_rounds,test_red_runs,handoff";
const SNAPSHOT_LINE = "github snapshot: acme/widgets from 2026-11-01, fetched 2026-11-05T12:00:00Z";
// fixtures/metrics/usage/usage.jsonl in bundle 1: session s1's last line (opus 9400, haiku 15)
// and s2 (sonnet 150); s1's first line is superseded. Cost 0.2 + 0.001 + 0.01.
// fixtures/metrics/rounds/rounds.jsonl in bundle 1: a red stop with test, a red pre-push run of
// test, a hand-over stop and a green stop. Bundle 2 (a failed run) carries the same file, bundle 4
// fixtures/metrics/rounds/invalid.jsonl (a pre-push line without red checks): both stay empty.
const A_CELLS = "9565,opus=9400;haiku=15;sonnet=150,0.2110,2,2,1";
const A_TEXT = "tokens=9565 red_rounds=2 test_red=2";
const tokensLine = (changes) => `tokens: 1 of ${String(changes)} changes, 9565 tokens, 0.2110 USD`;
const roundsLine = (changes) =>
  `rounds: 1 of ${String(changes)} changes, 2 red stop rounds, 2 red test runs, 1 hand-overs`;

/** Copies the fixture bundle of `issue` into `.aletha/evidence/<issue>/` of `repo`. */
function addBundle(repo, issue) {
  cpSync(
    join(FIXTURES, "metrics/history", String(issue)),
    join(repo, ".aletha/evidence", String(issue)),
    { recursive: true },
  );
}

/** Copies `fixtures/metrics/rounds/<name>` as the rounds file of bundle `issue` in `repo`. */
function addRounds(repo, issue, name) {
  cpSync(
    join(FIXTURES, "metrics/rounds", name),
    join(repo, ".aletha/evidence", String(issue), "rounds.jsonl"),
  );
}

/** `git revert --no-commit <sha>`, then a commit with `message` at `date` (GitHub's Revert button). */
function revertAs(repo, sha, message, date) {
  gitAt(["revert", "--no-commit", sha], repo, date);
  gitAt(["commit", "-q", "-m", message], repo, date);
  return gitAt(["rev-parse", "HEAD"], repo, date);
}

/** Builds the history of features/metrics-changes.md with fixed dates and identity. */
function buildHistory(repo) {
  initRepo(repo, [OWNER_MARKER]);
  commitAt(repo, "chore: root", "2026-11-01T09:00:00Z", { "README.md": "widgets\n" });
  addBundle(repo, 1);
  cpSync(join(FIXTURES, "metrics/usage/usage.jsonl"), join(repo, ".aletha/evidence/1/usage.jsonl"));
  addRounds(repo, 1, "rounds.jsonl");
  const a = commitAt(repo, "feat: a (#1)", "2026-11-02T10:00:00+01:00", { "a.txt": "a\n" });
  addBundle(repo, 2);
  addRounds(repo, 2, "rounds.jsonl");
  const b = commitAt(repo, "feat: b (#2)", "2026-11-03T09:00:00Z", { "b.txt": "b\n" });
  const c = commitAt(repo, "feat: c (#3)", "2026-11-04T09:00:00Z", { "c.txt": "c\n" });
  gitAt(["switch", "-q", "-c", "d"], repo, "2026-11-05T08:00:00Z");
  addBundle(repo, 4);
  addRounds(repo, 4, "invalid.jsonl");
  commitAt(repo, "feat: d", "2026-11-05T08:00:00Z", { "d.txt": "d\n" });
  gitAt(["switch", "-q", "main"], repo, "2026-11-05T09:00:00Z");
  gitAt(
    ["merge", "-q", "--no-ff", "-m", "Merge pull request #4 from acme/d", "d"],
    repo,
    "2026-11-05T09:00:00Z",
  );
  const d = gitAt(["rev-parse", "HEAD"], repo, "2026-11-05T09:00:00Z");
  gitAt(["revert", "--no-edit", c], repo, "2026-11-06T09:00:00Z");
  const e = gitAt(["rev-parse", "HEAD"], repo, "2026-11-06T09:00:00Z");
  const f = revertAs(
    repo,
    b,
    'Revert "feat: b (#2)" (#6)\n\nReverts acme/widgets#2',
    "2026-11-07T09:00:00Z",
  );
  const g = revertAs(
    repo,
    f,
    'Revert "Revert "feat: b (#2)" (#6)" (#7)\n\nReverts acme/widgets#6',
    "2026-11-08T09:00:00Z",
  );
  const h = commitAt(repo, 'Revert "feat: z"', "2026-11-09T09:00:00Z", { "z.txt": "z\n" });
  return { a, b, c, d, e, f, g, h };
}

export default function drive() {
  driveMixedUsage();
  const repo = makeTempDir();
  const { a, b, c, d, e, f, g, h } = buildHistory(repo);
  const s = (sha) => sha.slice(0, 7);
  expectExact({
    label:
      "text: one line per change, tokens and rounds where a passing bundle has their files; reverts resolved by SHA, by PR and by subject; totals",
    args: ["metrics", "changes"],
    cwd: repo,
    exit: 0,
    out: [
      `2026-11-02T09:00:00Z ${s(a)} #1 change evidence=yes media=no reverted_by=- ${A_TEXT}`,
      `2026-11-03T09:00:00Z ${s(b)} #2 change evidence=invalid media=no reverted_by=-`,
      `2026-11-04T09:00:00Z ${s(c)} #3 change evidence=no media=no reverted_by=${s(e)}`,
      `2026-11-05T09:00:00Z ${s(d)} #4 change evidence=yes media=yes reverted_by=-`,
      `2026-11-06T09:00:00Z ${s(e)} - revert evidence=no media=no reverted_by=-`,
      `2026-11-07T09:00:00Z ${s(f)} #6 revert evidence=no media=no reverted_by=${s(g)}`,
      `2026-11-08T09:00:00Z ${s(g)} #7 revert evidence=invalid media=no reverted_by=-`,
      `2026-11-09T09:00:00Z ${s(h)} - revert evidence=no media=no reverted_by=-`,
      "4 changes, 2 with evidence, 1 with media evidence, 1 reverted, 1 unresolved reverts",
      tokensLine(4),
      roundsLine(4),
      NOT_MEASURED,
      "",
    ].join("\n"),
  });
  expectExact({
    label:
      "csv: the contract header, full SHAs, tokens_by_model and cost_usd from the usage file, round counts from the rounds file, the unmeasured columns empty",
    args: ["metrics", "changes", "--format", "csv"],
    cwd: repo,
    exit: 0,
    out: [
      HEADER,
      `2026-11-02T09:00:00Z,${a},1,change,yes,1,no,,,,,,,,${A_CELLS}`,
      `2026-11-03T09:00:00Z,${b},2,change,invalid,,no,,,,,,,,,,,,,`,
      `2026-11-04T09:00:00Z,${c},3,change,no,,no,${e},,,,,,,,,,,,`,
      `2026-11-05T09:00:00Z,${d},4,change,yes,4,yes,,,,,,,,,,,,,`,
      `2026-11-06T09:00:00Z,${e},,revert,no,,no,,,,,,,,,,,,,`,
      `2026-11-07T09:00:00Z,${f},6,revert,no,,no,${g},,,,,,,,,,,,`,
      `2026-11-08T09:00:00Z,${g},7,revert,invalid,,no,,,,,,,,,,,,,`,
      `2026-11-09T09:00:00Z,${h},,revert,no,,no,,,,,,,,,,,,,`,
      "",
    ].join("\n"),
  });
  expectExact({
    label: "--ref reads the history up to the merge commit",
    args: ["metrics", "changes", "--ref", d],
    cwd: repo,
    exit: 0,
    out: [
      `2026-11-02T09:00:00Z ${s(a)} #1 change evidence=yes media=no reverted_by=- ${A_TEXT}`,
      `2026-11-03T09:00:00Z ${s(b)} #2 change evidence=invalid media=no reverted_by=-`,
      `2026-11-04T09:00:00Z ${s(c)} #3 change evidence=no media=no reverted_by=-`,
      `2026-11-05T09:00:00Z ${s(d)} #4 change evidence=yes media=yes reverted_by=-`,
      "4 changes, 2 with evidence, 1 with media evidence, 0 reverted, 0 unresolved reverts",
      tokensLine(4),
      roundsLine(4),
      NOT_MEASURED,
      "",
    ].join("\n"),
  });
  const clones = makeTempDir();
  gitAt(
    ["clone", "-q", "--depth", "1", `file://${repo}`, "shallow"],
    clones,
    "2026-11-10T09:00:00Z",
  );
  expectExact({
    label: "a shallow clone is refused",
    args: ["metrics", "changes"],
    cwd: join(clones, "shallow"),
    exit: 1,
    out: [
      "metrics changes: this repository is a shallow clone; its history is cut off, so every count would be wrong",
      "fix: run `git fetch --unshallow`, then try again",
      "",
    ].join("\n"),
  });
  expectExact({
    label: "an unknown ref is refused",
    args: ["metrics", "changes", "--ref", "no-such-ref"],
    cwd: repo,
    exit: 1,
    out: 'metrics changes: unknown ref "no-such-ref"; name a branch, tag or commit of this repository\n',
  });
  driveGithub(repo, { a, b, c, d, e, f, g, h });
  driveRounds();
}

function driveMixedUsage() {
  const repo = makeTempDir();
  initRepo(repo, [OWNER_MARKER]);
  commitAt(repo, "chore: root", "2026-11-01T09:00:00Z", { "README.md": "widgets\n" });
  addBundle(repo, 1);
  const sessions = readFileSync(join(FIXTURES, "metrics/usage/usage.jsonl"), "utf8");
  const calls = readFileSync(join(FIXTURES, "metrics/usage/advisory.jsonl"), "utf8");
  const sha = commitAt(repo, "feat: mixed (#41)", "2026-11-02T09:00:00Z", {
    ".aletha/evidence/1/usage.jsonl": sessions + calls,
  });
  expectExact({
    label: "mixed usage: two local calls, one replay, actual model and no partial price",
    args: ["metrics", "changes", "--format", "csv"],
    cwd: repo,
    exit: 0,
    out: `${HEADER}\n2026-11-02T09:00:00Z,${sha},41,change,yes,1,no,,,,,,,,9579,opus=9400;haiku=15;sonnet=150;kev-1=14,,,,\n`,
  });
  expectExact({
    label: "mixed usage text: the same tokens, without a USD total",
    args: ["metrics", "changes"],
    cwd: repo,
    exit: 0,
    out: [
      `2026-11-02T09:00:00Z ${sha.slice(0, 7)} #41 change evidence=yes media=no reverted_by=- tokens=9579`,
      "1 changes, 1 with evidence, 0 with media evidence, 0 reverted, 0 unresolved reverts",
      "tokens: 1 of 1 changes, 9579 tokens, cost not measured (advisory calls have no price)",
      "not measured: rounds (no change has a valid rounds file in a passing bundle)",
      NOT_MEASURED,
      "",
    ].join("\n"),
  });
}

/**
 * A history of its own for two rules of the round columns: a rounds file of green stops only
 * (fixtures/metrics/rounds/green.jsonl) counts 0, not empty; a later commit that modifies the same
 * bundle counts its rounds file again, the earlier lines included.
 */
function driveRounds() {
  const repo = makeTempDir();
  initRepo(repo, [OWNER_MARKER]);
  commitAt(repo, "chore: root", "2026-11-01T09:00:00Z", { "README.md": "widgets\n" });
  addBundle(repo, 4);
  addRounds(repo, 4, "green.jsonl");
  const a = commitAt(repo, "feat: d (#4)", "2026-11-02T09:00:00Z", {});
  addBundle(repo, 1);
  addRounds(repo, 1, "rounds.jsonl");
  const b = commitAt(repo, "feat: a (#1)", "2026-11-03T09:00:00Z", {});
  const record = join(repo, ".aletha/evidence/1/evidence.json");
  writeFileSync(record, readFileSync(record, "utf8").replaceAll("1".repeat(64), "2".repeat(64)));
  appendFileSync(
    join(repo, ".aletha/evidence/1/rounds.jsonl"),
    '{"schema":1,"at":"2026-11-04T08:00:00Z","source":"stop","session":"s5","verdict":"red","red":["test"]}\n',
  );
  const c = commitAt(repo, "fix: a again (#5)", "2026-11-04T09:00:00Z", {});
  const s = (sha) => sha.slice(0, 7);
  const empty = ",".repeat(10);
  expectExact({
    label:
      "rounds: green stops only count 0, not empty; a second commit to bundle 1 counts its whole rounds file again",
    args: ["metrics", "changes", "--format", "csv"],
    cwd: repo,
    exit: 0,
    out: [
      HEADER,
      `2026-11-02T09:00:00Z,${a},4,change,yes,4,yes${empty},0,0,0`,
      `2026-11-03T09:00:00Z,${b},1,change,yes,1,no${empty},2,2,1`,
      `2026-11-04T09:00:00Z,${c},5,change,yes,1,no${empty},3,3,1`,
      "",
    ].join("\n"),
  });
  expectExact({
    label: "rounds text: red_rounds=0 test_red=0 for green stops only, and the sums of all three",
    args: ["metrics", "changes"],
    cwd: repo,
    exit: 0,
    out: [
      `2026-11-02T09:00:00Z ${s(a)} #4 change evidence=yes media=yes reverted_by=- red_rounds=0 test_red=0`,
      `2026-11-03T09:00:00Z ${s(b)} #1 change evidence=yes media=no reverted_by=- red_rounds=2 test_red=2`,
      `2026-11-04T09:00:00Z ${s(c)} #5 change evidence=yes media=no reverted_by=- red_rounds=3 test_red=3`,
      "3 changes, 3 with evidence, 1 with media evidence, 0 reverted, 0 unresolved reverts",
      "tokens: 0 of 3 changes (none has a valid usage file in a passing bundle)",
      "rounds: 3 of 3 changes, 5 red stop rounds, 5 red test runs, 2 hand-overs",
      NOT_MEASURED,
      "",
    ].join("\n"),
  });
}

/**
 * `--github fixtures/metrics/github/snapshot.json`: PRs #1 to #4 matched by number (their merge
 * commits are not in this history). #1: a run before the PR was opened (left out), a run re-run
 * from failure to success (2 attempts, 1 flaky), a `pull_request_target` failure (left out). #2: a
 * failed run and a later passing run of the same commit (2, 1). #3: a cancelled attempt then a
 * success (1, 0) and an unfinished run. #4: one passing run (1, 0). Reverts without a snapshot PR
 * stay empty. Lead times to the change's `merged_at`: #1 from its first commit, 21.5 h; #2 from
 * its opening, 21.0 h, because its first commit is dated after it (a force-push); #3 25 h 15 min,
 * rounded half up to 25.3; #4 has no first commit: empty. CI minutes, every job of every attempt
 * of the PR's runs, `pull_request_target` included: #1 8 + 6 + 0.5 min = 14.5; #2 two runs of a
 * 5-minute and a 90 s or 93 s job, 783 s, rounded half up to 13.1; #3 empty (its unfinished run
 * has no jobs); #4 4.5.
 */
function driveGithub(repo, { a, b, c, d, e, f, g, h }) {
  const s = (sha) => sha.slice(0, 7);
  for (const name of ["snapshot", "invalid-attempts", "invalid-first-commit", "invalid-job"]) {
    cpSync(join(FIXTURES, `metrics/github/${name}.json`), join(repo, `${name}.json`));
  }
  expectExact({
    label:
      "text --github: ci_runs, ci_flaky_runs, lead_time_hours and ci_minutes per change; - without a snapshot PR, a first commit or job data; the lead-time and CI-minutes totals",
    args: ["metrics", "changes", "--github", "snapshot.json"],
    cwd: repo,
    exit: 0,
    out: [
      `${SNAPSHOT_LINE}; not compared: no GitHub origin remote`,
      `2026-11-02T09:00:00Z ${s(a)} #1 change evidence=yes media=no reverted_by=- ${A_TEXT} ci_runs=2 ci_flaky_runs=1 lead_time_hours=21.5 ci_minutes=14.5`,
      `2026-11-03T09:00:00Z ${s(b)} #2 change evidence=invalid media=no reverted_by=- ci_runs=2 ci_flaky_runs=1 lead_time_hours=21.0 ci_minutes=13.1`,
      `2026-11-04T09:00:00Z ${s(c)} #3 change evidence=no media=no reverted_by=${s(e)} ci_runs=1 ci_flaky_runs=0 lead_time_hours=25.3 ci_minutes=-`,
      `2026-11-05T09:00:00Z ${s(d)} #4 change evidence=yes media=yes reverted_by=- ci_runs=1 ci_flaky_runs=0 lead_time_hours=- ci_minutes=4.5`,
      `2026-11-06T09:00:00Z ${s(e)} - revert evidence=no media=no reverted_by=- ci_runs=- ci_flaky_runs=- lead_time_hours=- ci_minutes=-`,
      `2026-11-07T09:00:00Z ${s(f)} #6 revert evidence=no media=no reverted_by=${s(g)} ci_runs=- ci_flaky_runs=- lead_time_hours=- ci_minutes=-`,
      `2026-11-08T09:00:00Z ${s(g)} #7 revert evidence=invalid media=no reverted_by=- ci_runs=- ci_flaky_runs=- lead_time_hours=- ci_minutes=-`,
      `2026-11-09T09:00:00Z ${s(h)} - revert evidence=no media=no reverted_by=- ci_runs=- ci_flaky_runs=- lead_time_hours=- ci_minutes=-`,
      "4 changes, 2 with evidence, 1 with media evidence, 1 reverted, 1 unresolved reverts",
      tokensLine(4),
      roundsLine(4),
      "lead time: 3 of 4 changes; 0 without a snapshot PR, 1 without a first commit, 0 skipped (started after the merge)",
      "ci minutes: 3 of 4 changes; 0 without their runs in the snapshot, 1 with a run without job data",
      "",
    ].join("\n"),
  });
  gitAt(
    ["remote", "add", "origin", "https://github.com/ACME/widgets.git"],
    repo,
    "2026-11-10T09:00:00Z",
  );
  expectExact({
    label:
      "csv --github: the same numbers in ci_runs, ci_flaky_runs, ci_minutes and started_at, opened_at, lead_time_hours; origin matches (any case)",
    args: ["metrics", "changes", "--github", "snapshot.json", "--format", "csv"],
    cwd: repo,
    exit: 0,
    out: [
      HEADER,
      `2026-11-02T09:00:00Z,${a},1,change,yes,1,no,,2026-11-01T11:30:00Z,2026-11-01T12:00:00Z,21.5,2,1,14.5,${A_CELLS}`,
      `2026-11-03T09:00:00Z,${b},2,change,invalid,,no,,2026-11-02T12:00:00Z,2026-11-02T12:00:00Z,21.0,2,1,13.1,,,,,,`,
      `2026-11-04T09:00:00Z,${c},3,change,no,,no,${e},2026-11-03T07:45:00Z,2026-11-03T08:00:00Z,25.3,1,0,,,,,,,`,
      `2026-11-05T09:00:00Z,${d},4,change,yes,4,yes,,,2026-11-02T20:00:00Z,,1,0,4.5,,,,,,`,
      `2026-11-06T09:00:00Z,${e},,revert,no,,no,,,,,,,,,,,,,`,
      `2026-11-07T09:00:00Z,${f},6,revert,no,,no,${g},,,,,,,,,,,,`,
      `2026-11-08T09:00:00Z,${g},7,revert,invalid,,no,,,,,,,,,,,,,`,
      `2026-11-09T09:00:00Z,${h},,revert,no,,no,,,,,,,,,,,,,`,
      "",
    ].join("\n"),
  });
  expectExact({
    label: "text --github with a matching origin: the snapshot line without a note",
    args: ["metrics", "changes", "--github", "snapshot.json", "--ref", a],
    cwd: repo,
    exit: 0,
    out: [
      SNAPSHOT_LINE,
      `2026-11-02T09:00:00Z ${s(a)} #1 change evidence=yes media=no reverted_by=- ${A_TEXT} ci_runs=2 ci_flaky_runs=1 lead_time_hours=21.5 ci_minutes=14.5`,
      "1 changes, 1 with evidence, 0 with media evidence, 0 reverted, 0 unresolved reverts",
      tokensLine(1),
      roundsLine(1),
      "lead time: 1 of 1 changes; 0 without a snapshot PR, 0 without a first commit, 0 skipped (started after the merge)",
      "ci minutes: 1 of 1 changes; 0 without their runs in the snapshot, 0 with a run without job data",
      "",
    ].join("\n"),
  });
  driveWithoutJobs(repo, a);
  expectExact({
    label: "an invalid snapshot is refused with its key path; nothing computed",
    args: ["metrics", "changes", "--github", "invalid-attempts.json"],
    cwd: repo,
    exit: 1,
    out: [
      "metrics changes: --github invalid-attempts.json is not a valid snapshot; nothing computed:",
      "runs.0.attempts: must hold attempts 1 to n, in order",
      "fix: write it again with `aletha metrics fetch --since <YYYY-MM-DD> --out invalid-attempts.json`",
      "",
    ].join("\n"),
  });
  expectExact({
    label: "a snapshot whose firstCommitAt is not a timestamp is refused with its key path",
    args: ["metrics", "changes", "--github", "invalid-first-commit.json"],
    cwd: repo,
    exit: 1,
    out: [
      "metrics changes: --github invalid-first-commit.json is not a valid snapshot; nothing computed:",
      "pulls.0.firstCommitAt: Invalid ISO datetime",
      "fix: write it again with `aletha metrics fetch --since <YYYY-MM-DD> --out invalid-first-commit.json`",
      "",
    ].join("\n"),
  });
  expectExact({
    label: "a snapshot whose job completedAt is not a timestamp is refused with its key path",
    args: ["metrics", "changes", "--github", "invalid-job.json"],
    cwd: repo,
    exit: 1,
    out: [
      "metrics changes: --github invalid-job.json is not a valid snapshot; nothing computed:",
      "runs.0.attempts.0.jobs.0.completedAt: Invalid ISO datetime",
      "fix: write it again with `aletha metrics fetch --since <YYYY-MM-DD> --out invalid-job.json`",
      "",
    ].join("\n"),
  });
}

/**
 * The same snapshot with every `jobs` key removed, as `metrics fetch` wrote it before it fetched
 * jobs: it still parses, `ci_minutes` stays empty for every change, and the text says why.
 */
function driveWithoutJobs(repo, a) {
  const snapshot = JSON.parse(readFileSync(join(repo, "snapshot.json"), "utf8"));
  const runs = snapshot.runs.map((run) => ({
    ...run,
    attempts: run.attempts.map(({ attempt, conclusion, startedAt }) => ({
      attempt,
      conclusion,
      startedAt,
    })),
  }));
  writeFileSync(join(repo, "no-jobs.json"), `${JSON.stringify({ ...snapshot, runs }, null, 2)}\n`);
  expectExact({
    label:
      "a snapshot without job data (written before fetch recorded jobs): ci_minutes empty, and why",
    args: ["metrics", "changes", "--github", "no-jobs.json", "--ref", a],
    cwd: repo,
    exit: 0,
    out: [
      SNAPSHOT_LINE,
      `2026-11-02T09:00:00Z ${a.slice(0, 7)} #1 change evidence=yes media=no reverted_by=- ${A_TEXT} ci_runs=2 ci_flaky_runs=1 lead_time_hours=21.5 ci_minutes=-`,
      "1 changes, 1 with evidence, 0 with media evidence, 0 reverted, 0 unresolved reverts",
      tokensLine(1),
      roundsLine(1),
      "lead time: 1 of 1 changes; 0 without a snapshot PR, 0 without a first commit, 0 skipped (started after the merge)",
      "not measured: ci_minutes (the snapshot holds no job data; write it again with `aletha metrics fetch`)",
      "",
    ].join("\n"),
  });
}
