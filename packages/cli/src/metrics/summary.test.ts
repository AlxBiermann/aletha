import { spawnSync } from "node:child_process";
import {
  constants,
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { SUMMARY_DECIMALS } from "@aletha/core";
import type { SummaryColumn } from "@aletha/core";
import { runCli } from "../testing/index.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const READER = pathToFileURL(join(REPO_ROOT, "packages/cli/src/metrics/summary.ts")).href;
const HEADER =
  "date,window_days,changes,reverted,reverts_unresolved,revert_rate,evidence_changes,evidence_share,media_evidence_changes,media_evidence_share,ci_runs,ci_flaky_runs,flake_rate,lead_time_n,lead_time_p50_hours,lead_time_p90_hours,ci_minutes,ci_minutes_per_change,tokens_per_change,token_changes,cost_per_change_usd,rounds_changes,break_changes,break_rate,red_rounds_per_change";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fresh temp dir (symlinks resolved). */
function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-summary-")));
  temps.push(dir);
  return dir;
}

/**
 * Environment for git and the CLI: no inherited `GIT_*`, no user or system git config, a fixed
 * identity, and no repository discovery above the temp dirs.
 */
const ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CEILING_DIRECTORIES: dirname(realpathSync(tmpdir())),
  GIT_AUTHOR_NAME: "aletha-test",
  GIT_AUTHOR_EMAIL: "aletha-test@example.invalid",
  GIT_COMMITTER_NAME: "aletha-test",
  GIT_COMMITTER_EMAIL: "aletha-test@example.invalid",
};

/** Runs git in `cwd` at `date` (author and committer); returns trimmed stdout. */
function git(cwd: string, args: readonly string[], date = "2026-11-01T10:00:00Z") {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

/** Writes `files` in `dir`, commits them all at `date`, returns the SHA. */
function commit(dir: string, message: string, date: string, files: Record<string, string> = {}) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "--allow-empty", "-m", message], date);
  return git(dir, ["rev-parse", "HEAD"]);
}

/** The files of a passing bundle for `issue` with one run. */
function bundle(issue: number) {
  const dir = `.aletha/evidence/${String(issue)}/`;
  const json = {
    schema: 1,
    issue,
    runs: [
      {
        id: "P1",
        claim: "it works",
        command: "true",
        expectExit: 0,
        exitCode: 0,
        transcript: `${dir}P1.txt`,
        sourceHash: "b".repeat(64),
      },
    ],
  };
  return {
    [`${dir}evidence.json`]: `${JSON.stringify(json, null, 2)}\n`,
    [`${dir}P1.txt`]: "$ true\n",
  };
}

/** Builds `history()`'s repository in `dir`. */
function buildHistory(dir: string): void {
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "gc.auto", "0"]);
  git(dir, ["config", "maintenance.auto", "false"]);
  commit(dir, "root", "2026-11-01T09:00:00Z");
  commit(dir, "feat: a (#1)", "2026-11-02T09:00:00Z", bundle(1));
  const b = commit(dir, "feat: b (#2)", "2026-11-03T23:59:59Z", { "b.txt": "b\n" });
  git(dir, ["revert", "--no-edit", b], "2026-11-05T00:00:00Z");
  const revert = git(dir, ["rev-parse", "HEAD"]);
  commit(dir, 'Revert "feat: z"', "2026-11-06T09:00:00Z", { "z.txt": "z\n" });
  git(dir, ["revert", "--no-edit", revert], "2026-11-07T09:00:00Z");
}

/** Built once per file by the first `history()`; each call gets a private copy. */
let historyTemplate: string | undefined;
afterAll(() => {
  if (historyTemplate !== undefined) rmSync(historyTemplate, { recursive: true, force: true });
});

/**
 * Root; `feat: a (#1)` with a passing bundle on 11-02; `feat: b (#2)` without one on 11-03; its
 * revert on 11-05; an unresolved `Revert "feat: z"` on 11-06; the re-land of b on 11-07.
 */
function history(): string {
  if (historyTemplate === undefined) {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "aletha-summary-template-")));
    buildHistory(base);
    historyTemplate = base;
  }
  const dir = tempDir();
  cpSync(historyTemplate, dir, {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
    verbatimSymlinks: true,
    preserveTimestamps: true,
  });
  // The copy's files have new inodes: one refresh, or every later git call hashes the tree again.
  git(dir, ["update-index", "-q", "--refresh"]);
  return dir;
}

function summary(cwd: string, args: readonly string[] = []) {
  const result = runCli(["metrics", "summary", ...args], { cwd, env: ENV });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Calls the exported reader in a child with `ENV` (git.ts reads the environment on import). */
function readSummaryIn(cwd: string, ref: string, input: Record<string, unknown>): unknown {
  const script = `import { readSummary } from ${JSON.stringify(READER)};
process.stdout.write(JSON.stringify(readSummary(${JSON.stringify(ref)}, ${JSON.stringify(input)}, process.cwd())));`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd,
    encoding: "utf8",
    env: ENV,
  });
  if (result.status !== 0) throw new Error(result.stderr);
  return JSON.parse(result.stdout);
}

const RANGE = ["--until", "2026-11-08", "--window", "5", "--days", "5"];

describe("aletha metrics summary", () => {
  it("prints the rolling window per day: revert from its day on, re-land, unresolved revert", () => {
    const dir = history();
    const { code, stdout, stderr } = summary(dir, [...RANGE, "--format", "csv"]);
    expect([code, stderr]).toEqual([0, ""]);
    expect(stdout).toBe(
      [
        HEADER,
        "2026-11-04,5,2,0,0,0.0000,1,0.5000,0,0.0000,,,,,,,,,,0,,,,,",
        "2026-11-05,5,2,1,0,0.5000,1,0.5000,0,0.0000,,,,,,,,,,0,,,,,",
        "2026-11-06,5,2,1,1,0.5000,1,0.5000,0,0.0000,,,,,,,,,,0,,,,,",
        "2026-11-07,5,1,0,1,0.0000,0,0.0000,0,0.0000,,,,,,,,,,0,,,,,",
        "2026-11-08,5,0,0,1,,0,,0,,,,,,,,,,,0,,,,,",
        "",
      ].join("\n"),
    );
  });

  it("renders the same rows as text, CSV and JSON, and the exported reader returns them", () => {
    const dir = history();
    const json = JSON.parse(summary(dir, [...RANGE, "--format", "json"]).stdout) as {
      ref: string;
      rows: Record<string, number | string | null>[];
    };
    const [header = "", ...lines] = summary(dir, [...RANGE, "--format", "csv"])
      .stdout.trimEnd()
      .split("\n");
    const text = summary(dir, RANGE).stdout;
    const columns = header.split(",");
    expect(json.rows.map((row) => Object.keys(row))).toEqual(lines.map(() => columns));
    json.rows.forEach((row, i) => {
      const cells = columns.map((column) => {
        const value = row[column] ?? null;
        if (value === null) return "";
        const decimals = SUMMARY_DECIMALS[column as SummaryColumn];
        return typeof value === "number" && decimals !== undefined
          ? value.toFixed(decimals)
          : String(value);
      });
      expect(lines[i]).toBe(cells.join(","));
      const block = text.split("\n\n")[i] ?? "";
      const n = String(row.changes);
      expect(block).toMatch(new RegExp(`^${String(row.date)}: 5 days, `));
      expect(block).toContain(`\n  changes ${n}\n`);
      for (const [label, rate, count] of [
        ["revert rate", "revert_rate", "reverted"],
        ["evidence share", "evidence_share", "evidence_changes"],
        ["media evidence share", "media_evidence_share", "media_evidence_changes"],
      ] as const) {
        const value = row[rate];
        const shown = typeof value === "number" ? value.toFixed(4) : "-";
        expect(block).toContain(`\n  ${label} ${shown} (${String(row[count])} of ${n}`);
      }
      expect(block).toContain(`\n  unresolved reverts ${String(row.reverts_unresolved)}\n`);
    });
    const read = readSummaryIn(dir, "main", {
      until: "2026-11-08",
      window: 5,
      days: 5,
      minSample: 1,
    }) as { sha: string; rows: unknown[] };
    expect(read.sha).toBe(json.ref);
    expect(read.sha).toBe(git(dir, ["rev-parse", "main"]));
    expect(read.rows).toEqual(json.rows);
  });

  it("defaults to a 30-day window and one row ending today in UTC", () => {
    const dir = history();
    const before = new Date().toISOString().slice(0, 10);
    const { code, stdout } = summary(dir, ["--format", "csv"]);
    const after = new Date().toISOString().slice(0, 10);
    expect(code).toBe(0);
    const [, row = "", rest] = stdout.split("\n");
    expect([before, after]).toContain(row.split(",")[0]);
    expect(row.split(",")[1]).toBe("30");
    expect(rest).toBe("");
  });

  it("leaves rates empty below --min-sample and reads --ref", () => {
    const dir = history();
    git(dir, ["tag", "early", "HEAD~3"]);
    const args = ["--until", "2026-11-08", "--window", "10", "--format", "csv"];
    expect(summary(dir, [...args, "--min-sample", "3"]).stdout.split("\n")[1]).toBe(
      "2026-11-08,10,2,0,1,,1,,0,,,,,,,,,,,0,,,,,",
    );
    expect(summary(dir, [...args, "--ref", "early"]).stdout.split("\n")[1]).toBe(
      "2026-11-08,10,2,0,0,0.0000,1,0.5000,0,0.0000,,,,,,,,,,0,,,,,",
    );
  });

  it.each([
    [["--until", "2026-02-30"], "--until must be a real date"],
    [["--window", "0"], "--window must be a whole number from 1 to 3660"],
    [["--days", "0"], "--days must be a whole number from 1 to 3660"],
    [["--days", "-1"], "--days must be a whole number from 1 to 3660"],
    [["--min-sample", "0"], "--min-sample must be a whole number from 1 to 9007199254740991"],
  ])("refuses %j before reading git, naming the option", (args, message) => {
    const { code, stdout, stderr } = summary(tempDir(), args);
    expect([code, stdout]).toEqual([1, ""]);
    expect(stderr.startsWith(`metrics summary: ${message}`)).toBe(true);
    expect(stderr).toContain(`, got ${JSON.stringify(args[1])}\n`);
  });

  it("fills token_changes, tokens_per_change and cost_per_change_usd from the bundles' usage files", () => {
    const dir = history();
    const usage = (issue: number, input: number, cost: number) => ({
      ...bundle(issue),
      [`.aletha/evidence/${String(issue)}/usage.jsonl`]: `${JSON.stringify({
        schema: 1,
        session: `s${String(issue)}`,
        harness: "claude",
        at: "2026-11-08T08:00:00.000Z",
        models: [{ model: "opus", input, output: 0, cacheRead: 0, cacheWrite: 0, cost }],
      })}\n`,
    });
    commit(dir, "feat: c (#3)", "2026-11-08T09:00:00Z", usage(3, 300, 0.1));
    commit(dir, "feat: d (#4)", "2026-11-08T10:00:00Z", usage(4, 101, 0.2));
    commit(dir, "feat: e (#5)", "2026-11-08T11:00:00Z", bundle(5));
    const day = ["--until", "2026-11-08", "--window", "1", "--days", "1"];
    const csv = summary(dir, [...day, "--format", "csv", "--min-sample", "2"]).stdout;
    expect(csv.split("\n")[1]?.split(",").slice(-7, -4)).toEqual(["201", "2", "0.1500"]);
    const json = JSON.parse(summary(dir, [...day, "--format", "json"]).stdout) as {
      rows: Record<string, unknown>[];
    };
    expect(json.rows[0]).toMatchObject({
      tokens_per_change: 201,
      token_changes: 2,
      cost_per_change_usd: 0.15,
    });
    const text = (sample: string) =>
      summary(dir, [...day, "--min-sample", sample])
        .stdout.split("\n")
        .at(-2);
    expect(text("2")).toBe("  tokens per change 201, cost per change 0.1500 USD (2 of 3 changes)");
    expect(text("3")).toBe(
      "  tokens per change - (2 of 3 changes: below the minimum sample of 3 changes)",
    );
    expect(
      summary(dir, ["--until", "2026-11-07", "--window", "1", "--days", "1"]).stdout,
    ).toContain(
      "  not measured: tokens (no change in the window has a valid usage file in a passing bundle)\n",
    );
  });

  it("fills the break rate and red stop rounds per change from the bundles' rounds files", () => {
    const dir = history();
    const line = (verdict: string, red: string[]) =>
      `${JSON.stringify({ schema: 1, at: "2026-11-08T08:00:00Z", source: "stop", session: "s", verdict, red })}\n`;
    const rounds = (issue: number, text: string) => ({
      ...bundle(issue),
      [`.aletha/evidence/${String(issue)}/rounds.jsonl`]: text,
    });
    commit(dir, "feat: c (#3)", "2026-11-08T09:00:00Z", rounds(3, line("red", ["test"])));
    commit(dir, "feat: d (#4)", "2026-11-08T10:00:00Z", rounds(4, line("red", ["lint"])));
    commit(dir, "feat: e (#5)", "2026-11-08T11:00:00Z", rounds(5, line("green", [])));
    commit(dir, "feat: f (#6)", "2026-11-08T12:00:00Z", bundle(6));
    const day = ["--until", "2026-11-08", "--window", "1", "--days", "1"];
    const csv = summary(dir, [...day, "--format", "csv"]).stdout.split("\n");
    expect(csv[1]?.split(",").slice(-4)).toEqual(["3", "1", "0.3333", "0.67"]);
    const json = (args: readonly string[]) =>
      JSON.parse(summary(dir, [...day, "--format", "json", ...args]).stdout) as {
        rows: Record<string, unknown>[];
      };
    expect(json([]).rows[0]).toMatchObject({
      changes: 4,
      rounds_changes: 3,
      break_changes: 1,
      break_rate: 0.3333,
      red_rounds_per_change: 0.67,
    });
    for (const column of ["rounds_changes", "break_changes", "break_rate"]) {
      expect(Object.keys(json(["--schema", "2"]).rows[0] ?? {})).not.toContain(column);
    }
    const text = (args: readonly string[]) =>
      summary(dir, [...day, ...args])
        .stdout.split("\n")
        .filter((l) => l.includes("break rate"));
    expect(text([])).toEqual([
      "  break rate 0.3333 (1 of 3 changes with a red test run), red stop rounds per change 0.67",
    ]);
    expect(text(["--min-sample", "4"])).toEqual([
      "  break rate -, red stop rounds per change - (3 of 4 changes with rounds data: below the minimum sample of 4 changes)",
    ]);
    expect(text(["--until", "2026-11-07"])).toEqual([
      "  not measured: break rate (no change in the window has a valid rounds file in a passing bundle)",
    ]);
    expect(summary(dir, [...day, "--format", "csv", "--until", "2026-11-07"]).stdout).toMatch(
      /,0,,,,,\n$/,
    );
  });

  it("refuses an unknown format, an unknown ref, a shallow clone and a directory outside git", () => {
    const dir = history();
    const format = summary(dir, ["--format", "xml"]);
    expect([format.code, format.stdout]).toEqual([1, ""]);
    expect(format.stderr).toContain("--format");
    const ref = summary(dir, ["--ref", "no-such-ref"]);
    expect([ref.code, ref.stdout]).toEqual([1, ""]);
    expect(ref.stderr).toContain('metrics summary: unknown ref "no-such-ref"');
    const clone = join(tempDir(), "clone");
    git(tmpdir(), ["clone", "-q", "--depth", "1", `file://${dir}`, clone]);
    const shallow = summary(clone);
    expect([shallow.code, shallow.stdout]).toEqual([1, ""]);
    expect(shallow.stderr).toMatch(/^metrics summary: this repository is a shallow clone;/);
    const outside = summary(tempDir());
    expect([outside.code, outside.stdout]).toEqual([1, ""]);
    expect(outside.stderr).toContain("metrics summary: not inside a git repository");
  });
});

describe("aletha metrics summary --schema", () => {
  it("--schema 1 and 2 write their rows: the columns up to their last one, the latest values", () => {
    const dir = history();
    const json = (args: readonly string[]) => {
      const result = summary(dir, [...RANGE, "--format", "json", ...args]);
      expect([result.code, result.stderr]).toEqual([0, ""]);
      return JSON.parse(result.stdout) as { schema: number; rows: Record<string, unknown>[] };
    };
    const latest = json([]);
    expect(latest.schema).toBe(3);
    for (const [schema, columns, last] of [
      ["1", 19, "tokens_per_change"],
      ["2", 21, "cost_per_change_usd"],
    ] as const) {
      const pinned = json(["--schema", schema]);
      const keys = HEADER.split(",").slice(0, columns);
      expect(pinned.schema).toBe(Number(schema));
      expect(keys.at(-1)).toBe(last);
      expect(pinned.rows.map((row) => Object.keys(row))).toEqual(latest.rows.map(() => keys));
      expect(pinned.rows).toEqual(
        latest.rows.map((row) => Object.fromEntries(keys.map((column) => [column, row[column]]))),
      );
    }
    expect(json(["--schema", "3"])).toEqual(latest);
  });

  it.each([
    [
      ["--schema", "4", "--format", "json"],
      "--schema 4: supported 1, 2, 3; omit --schema for the latest (3)",
    ],
    [
      ["--schema", "x", "--format", "json"],
      "--schema x: supported 1, 2, 3; omit --schema for the latest (3)",
    ],
    [
      ["--schema", "01", "--format", "json"],
      "--schema 01: supported 1, 2, 3; omit --schema for the latest (3)",
    ],
    [["--schema", "1", "--format", "csv"], "--schema applies to --format json only"],
    [["--schema", "1"], "--schema applies to --format json only"],
  ])("refuses schema %j before reading git with one line naming the fix", (args, message) => {
    const { code, stdout, stderr } = summary(tempDir(), args);
    expect([code, stdout, stderr]).toEqual([1, "", `metrics summary: ${message}\n`]);
  });
});

/** A run on `agent/1-a` created at `createdAt` with `conclusions` as its attempts. */
const snapshotRun = (id: number, createdAt: string, conclusions: string[], headSha = "1") => ({
  id,
  workflow: ".github/workflows/gate.yml",
  event: "pull_request",
  headSha: headSha.repeat(40),
  headBranch: "agent/1-a",
  createdAt,
  attempts: conclusions.map((conclusion, i) => ({
    attempt: i + 1,
    conclusion,
    startedAt: createdAt,
  })),
});

/** A merged PR `number` of `history()` matched by number, opened at `createdAt`. */
const snapshotPull = (number: number, createdAt: string, firstCommitAt: string) => ({
  number,
  headRefName: `agent/${String(number)}-a`,
  headSha: "1".repeat(40),
  createdAt,
  mergedAt: "2026-11-04T00:00:00Z",
  mergeCommit: null,
  firstCommitAt,
});

/**
 * Writes a snapshot of `repo` from 11-02, fetched on 11-08, into a temp dir and returns its path:
 * on 11-02 a run re-run from failure to success (1 flaky of 2), on 11-03 a passing run and a
 * `pull_request_target` failure (left out); PR #1 (`feat: a`) started 3 h and PR #2 (`feat: b`)
 * 12 h before their merge; `extra` overrides keys.
 */
function writeSnapshot(extra: Record<string, unknown> = {}): string {
  const file = join(tempDir(), "github.json");
  const document = {
    schema: 1,
    repo: "acme/widgets",
    since: "2026-11-02",
    fetchedAt: "2026-11-08T00:00:00Z",
    pulls: [
      snapshotPull(1, "2026-11-02T08:00:00Z", "2026-11-02T06:00:00Z"),
      snapshotPull(2, "2026-11-03T12:00:00Z", "2026-11-03T11:59:59Z"),
    ],
    runs: [
      snapshotRun(1, "2026-11-02T08:00:00Z", ["failure", "success"]),
      snapshotRun(2, "2026-11-03T08:00:00Z", ["success"], "2"),
      { ...snapshotRun(3, "2026-11-03T08:00:00Z", ["failure"]), event: "pull_request_target" },
    ],
    ...extra,
  };
  writeFileSync(file, `${JSON.stringify(document, null, 2)}\n`);
  return file;
}

/** The CSV rows of `stdout` without the header, each split into cells. */
const csvCells = (stdout: string) =>
  stdout
    .trimEnd()
    .split("\n")
    .slice(1)
    .map((line) => line.split(","));

describe("aletha metrics summary --github", () => {
  const range = ["--until", "2026-11-04", "--window", "2", "--days", "3"];

  it("fills the flake-rate and lead-time columns and leaves every git column as it was", () => {
    const dir = history();
    const file = writeSnapshot();
    const plain = summary(dir, [...range, "--format", "csv"]);
    const filled = summary(dir, [...range, "--format", "csv", "--github", file]);
    expect([filled.code, filled.stderr]).toEqual([0, ""]);
    const ci = csvCells(filled.stdout).map((cells) => cells.slice(10, 13));
    expect(ci).toEqual([
      ["", "", ""],
      ["3", "1", "0.3333"],
      ["1", "0", "0.0000"],
    ]);
    const lead = csvCells(filled.stdout).map((cells) => cells.slice(13, 16));
    expect(lead).toEqual([
      ["", "", ""],
      ["2", "3.0", "12.0"],
      ["1", "12.0", "12.0"],
    ]);
    expect(
      csvCells(filled.stdout).map((cells) => [...cells.slice(0, 10), ...cells.slice(16)]),
    ).toEqual(csvCells(plain.stdout).map((cells) => [...cells.slice(0, 10), ...cells.slice(16)]));
    expect(filled.stdout.split("\n")[0]).toBe(HEADER);
  });

  it("prints the same numbers in text and JSON, with the snapshot line and why a rate is empty", () => {
    const dir = history();
    const file = writeSnapshot();
    const text = summary(dir, [...range, "--github", file]);
    expect(text.code).toBe(0);
    expect(text.stdout.split("\n")[0]).toBe(
      "github snapshot: acme/widgets from 2026-11-02, fetched 2026-11-08T00:00:00Z; not compared: no GitHub origin remote",
    );
    expect(text.stdout.split("\n").filter((line) => line.includes("flake rate"))).toEqual([
      "  not measured: flake rate (the snapshot starts 2026-11-02)",
      "  flake rate 0.3333 (1 of 3 CI attempts)",
      "  flake rate 0.0000 (0 of 1 CI attempts)",
    ]);
    expect(text.stdout.split("\n").filter((line) => line.includes("lead time"))).toEqual([
      "  not measured: lead time (the snapshot starts 2026-11-02)",
      "  lead time p50 3.0 h, p90 12.0 h (2 of 2 changes)",
      "  lead time p50 12.0 h, p90 12.0 h (1 of 1 changes)",
    ]);
    const json = summary(dir, [...range, "--github", file, "--format", "json"]);
    const { rows } = JSON.parse(json.stdout) as { rows: Record<string, unknown>[] };
    expect(rows.map((row) => [row.ci_runs, row.ci_flaky_runs, row.flake_rate])).toEqual([
      [null, null, null],
      [3, 1, 0.3333],
      [1, 0, 0],
    ]);
    expect(
      rows.map((row) => [row.lead_time_n, row.lead_time_p50_hours, row.lead_time_p90_hours]),
    ).toEqual([
      [null, null, null],
      [2, 3, 12],
      [1, 12, 12],
    ]);
  });

  it("fills ci_minutes and ci_minutes_per_change from the jobs started in each window, any event", () => {
    const dir = history();
    const withJobs = <T extends { attempts: { startedAt: string }[] }>(run: T) => ({
      ...run,
      attempts: run.attempts.map((attempt) => {
        const completedAt = new Date(Date.parse(attempt.startedAt) + 60_000).toISOString();
        const job = { name: "gate", startedAt: attempt.startedAt, completedAt };
        return { ...attempt, jobs: [job] };
      }),
    });
    const runs = [
      withJobs(snapshotRun(1, "2026-11-02T08:00:00Z", ["failure", "success"])),
      withJobs(snapshotRun(2, "2026-11-03T08:00:00Z", ["success"], "2")),
      {
        ...withJobs(snapshotRun(3, "2026-11-03T08:00:00Z", ["failure"])),
        event: "pull_request_target",
      },
    ];
    const file = writeSnapshot({ runs });
    const csv = summary(dir, [...range, "--format", "csv", "--github", file]);
    expect(csvCells(csv.stdout).map((cells) => cells.slice(16, 19))).toEqual([
      ["", "", ""],
      ["4.0", "2.0", ""],
      ["2.0", "2.0", ""],
    ]);
    const text = summary(dir, [...range, "--github", file]).stdout.split("\n");
    expect(text.filter((line) => / CI minutes|tokens/.test(line))).toEqual([
      "  not measured: CI minutes (the snapshot starts 2026-11-02)",
      "  not measured: tokens (no change in the window has a valid usage file in a passing bundle)",
      "  CI minutes 4.0, per change 2.0 (2 changes)",
      "  not measured: tokens (no change in the window has a valid usage file in a passing bundle)",
      "  CI minutes 2.0, per change 2.0 (1 changes)",
      "  not measured: tokens (no change in the window has a valid usage file in a passing bundle)",
    ]);
    const json = summary(dir, [...range, "--github", file, "--format", "json"]);
    const { rows } = JSON.parse(json.stdout) as { rows: Record<string, unknown>[] };
    expect(rows.map((row) => [row.ci_minutes, row.ci_minutes_per_change])).toEqual([
      [null, null],
      [4, 2],
      [2, 2],
    ]);
  });

  it("prints byte for byte what it printed before when --github is absent", () => {
    const dir = history();
    for (const format of ["text", "csv", "json"]) {
      const { stdout } = summary(dir, [...range, "--format", format]);
      expect(stdout).not.toContain("github snapshot");
      expect(stdout).not.toMatch(/flake rate \d|"ci_runs": \d/);
    }
    expect(summary(dir, [...range, "--format", "csv"]).stdout.split("\n")[2]).toBe(
      "2026-11-03,2,2,0,0,0.0000,1,0.5000,0,0.0000,,,,,,,,,,0,,,,,",
    );
    expect(summary(dir, ["--until", "2026-11-03", "--window", "2"]).stdout).toBe(
      [
        "2026-11-03: 2 days, 2026-11-02 to 2026-11-03",
        "  changes 2",
        "  revert rate 0.0000 (0 of 2)",
        "  unresolved reverts 0",
        "  evidence share 0.5000 (1 of 2)",
        "  media evidence share 0.0000 (0 of 2)",
        "  not measured: flake rate (needs a GitHub snapshot)",
        "  not measured: break rate (no change in the window has a valid rounds file in a passing bundle)",
        "  not measured: lead time (needs a GitHub snapshot)",
        "  not measured: CI minutes (needs a GitHub snapshot)",
        "  not measured: tokens (no change in the window has a valid usage file in a passing bundle)",
        "",
      ].join("\n"),
    );
  });

  it("refuses a snapshot of another repository than origin, naming both, and accepts any case", () => {
    const dir = history();
    const file = writeSnapshot();
    git(dir, ["remote", "add", "origin", "git@github.com:acme/gadgets.git"]);
    const other = summary(dir, [...range, "--github", file]);
    expect([other.code, other.stdout]).toEqual([1, ""]);
    expect(other.stderr.split("\n")[0]).toBe(
      "metrics summary: the snapshot is of acme/widgets, but the origin remote is acme/gadgets",
    );
    git(dir, ["remote", "set-url", "origin", "https://github.com/Acme/Widgets.git"]);
    const same = summary(dir, [...range, "--github", file]);
    expect(same.code).toBe(0);
    expect(same.stdout.split("\n")[0]).toBe(
      "github snapshot: acme/widgets from 2026-11-02, fetched 2026-11-08T00:00:00Z",
    );
  });

  it("refuses an invalid or missing snapshot before reading git, with one line per problem", () => {
    const outside = tempDir();
    const invalid = writeSnapshot({ since: "2026-02-30", runs: [{ id: 1 }] });
    const bad = summary(outside, ["--github", invalid]);
    expect([bad.code, bad.stdout]).toEqual([1, ""]);
    const lines = bad.stderr.trimEnd().split("\n");
    expect(lines[0]).toBe(
      `metrics summary: --github ${invalid} is not a valid snapshot; nothing computed:`,
    );
    expect(lines).toContain("since: must be a YYYY-MM-DD date");
    expect(lines).toContain("runs.0.workflow: required");
    expect(bad.stderr).not.toContain("not inside a git repository");
    const missing = summary(outside, ["--github", "no-such-file.json"]);
    expect([missing.code, missing.stdout]).toEqual([1, ""]);
    expect(missing.stderr.split("\n")[0]).toBe(
      "metrics summary: cannot read --github no-such-file.json: no such file",
    );
    const notJson = join(tempDir(), "github.json");
    writeFileSync(notJson, "{");
    expect(summary(outside, ["--github", notJson]).stderr).toMatch(
      /^metrics summary: --github .* is not JSON: /,
    );
  });

  it("reads the snapshot through readSummary", () => {
    const dir = history();
    const file = writeSnapshot();
    const script = `import { readSummary } from ${JSON.stringify(READER)};
const { rows } = readSummary("main", { until: "2026-11-03", window: 2, days: 1, minSample: 1 }, process.cwd(), ${JSON.stringify(file)});
process.stdout.write(JSON.stringify([rows[0].ci_runs, rows[0].ci_flaky_runs, rows[0].flake_rate, rows[0].lead_time_p90_hours]));`;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: dir,
      encoding: "utf8",
      env: ENV,
    });
    expect(result.stdout).toBe("[3,1,0.3333,12]");
  });
});
