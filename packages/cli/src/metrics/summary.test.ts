import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { SUMMARY_DECIMALS } from "@trellis/core";
import type { SummaryColumn } from "@trellis/core";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = join(REPO_ROOT, "packages/cli/src/bin.ts");
const ENTRY = pathToFileURL(join(REPO_ROOT, "packages/cli/src/metrics/index.ts")).href;
const HEADER =
  "date,window_days,changes,reverted,reverts_unresolved,revert_rate,evidence_changes,evidence_share,media_evidence_changes,media_evidence_share,ci_runs,ci_flaky_runs,flake_rate,lead_time_n,lead_time_p50_hours,lead_time_p90_hours,ci_minutes,ci_minutes_per_change,tokens_per_change";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fresh temp dir (symlinks resolved). */
function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "trellis-summary-")));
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
  GIT_AUTHOR_NAME: "trellis-test",
  GIT_AUTHOR_EMAIL: "trellis-test@example.invalid",
  GIT_COMMITTER_NAME: "trellis-test",
  GIT_COMMITTER_EMAIL: "trellis-test@example.invalid",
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
  const dir = `.trellis/evidence/${String(issue)}/`;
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

/**
 * Root; `feat: a (#1)` with a passing bundle on 11-02; `feat: b (#2)` without one on 11-03; its
 * revert on 11-05; an unresolved `Revert "feat: z"` on 11-06; the re-land of b on 11-07.
 */
function history(): string {
  const dir = tempDir();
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
  return dir;
}

function summary(cwd: string, args: readonly string[] = []) {
  const result = spawnSync(process.execPath, [BIN, "metrics", "summary", ...args], {
    cwd,
    encoding: "utf8",
    env: ENV,
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Calls the exported reader in a child with `ENV` (git.ts reads the environment on import). */
function readSummaryIn(cwd: string, ref: string, input: Record<string, unknown>): unknown {
  const script = `import { readSummary } from ${JSON.stringify(ENTRY)};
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

describe("trellis metrics summary", () => {
  it("prints the rolling window per day: revert from its day on, re-land, unresolved revert", () => {
    const dir = history();
    const { code, stdout, stderr } = summary(dir, [...RANGE, "--format", "csv"]);
    expect([code, stderr]).toEqual([0, ""]);
    expect(stdout).toBe(
      [
        HEADER,
        "2026-11-04,5,2,0,0,0.0000,1,0.5000,0,0.0000,,,,,,,,,",
        "2026-11-05,5,2,1,0,0.5000,1,0.5000,0,0.0000,,,,,,,,,",
        "2026-11-06,5,2,1,1,0.5000,1,0.5000,0,0.0000,,,,,,,,,",
        "2026-11-07,5,1,0,1,0.0000,0,0.0000,0,0.0000,,,,,,,,,",
        "2026-11-08,5,0,0,1,,0,,0,,,,,,,,,,",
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
      "2026-11-08,10,2,0,1,,1,,0,,,,,,,,,,",
    );
    expect(summary(dir, [...args, "--ref", "early"]).stdout.split("\n")[1]).toBe(
      "2026-11-08,10,2,0,0,0.0000,1,0.5000,0,0.0000,,,,,,,,,",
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
