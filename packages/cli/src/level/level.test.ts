import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { evaluateLevels, levelTable, levelText } from "@aletha/core";
import type { SummaryRow } from "@aletha/core";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = join(REPO_ROOT, "packages/cli/src/bin.ts");
const METRICS = pathToFileURL(join(REPO_ROOT, "packages/cli/src/metrics/index.ts")).href;
const SNAPSHOT = join(REPO_ROOT, "fixtures/metrics/github/snapshot.json");
const SNAPSHOT_LINE =
  "github snapshot: acme/widgets from 2026-11-01, fetched 2026-11-05T12:00:00Z; not compared: no GitHub origin remote";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fresh temp dir (symlinks resolved). */
function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-level-")));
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

/**
 * Root; `feat: a (#1)` with a passing bundle on 11-02; `feat: b (#2)` without one on 11-03; its
 * revert on 11-05; the re-land of b on 11-07.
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
  git(dir, ["revert", "--no-edit", revert], "2026-11-07T09:00:00Z");
  return dir;
}

function level(cwd: string, args: readonly string[] = []) {
  const result = spawnSync(process.execPath, [BIN, "level", ...args], {
    cwd,
    encoding: "utf8",
    env: ENV,
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

/**
 * The one row the reader of `metrics summary`, as the metrics module's entry exports it, returns
 * in `cwd`; called in a child with `ENV` (git.ts reads the environment on import).
 */
function rowIn(cwd: string, input: Record<string, string>, github: string | null = null) {
  const script = `import { readSummary } from ${JSON.stringify(METRICS)};
const { rows } = readSummary("main", ${JSON.stringify(input)}, process.cwd(), ${JSON.stringify(github)});
process.stdout.write(JSON.stringify(rows));`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd,
    encoding: "utf8",
    env: ENV,
  });
  if (result.status !== 0) throw new Error(result.stderr);
  const rows = JSON.parse(result.stdout) as SummaryRow[];
  const row = rows[0];
  if (rows.length !== 1 || row === undefined) throw new Error("expected one row");
  return row;
}

/** The text `aletha level` prints for `row`. */
const textOf = (row: SummaryRow) => `${levelText(evaluateLevels(levelTable(), row), row)}\n`;

describe("aletha level", () => {
  it("judges the row readSummary returns for the same options, in the table's 30-day window", () => {
    const dir = history();
    const { code, stdout, stderr } = level(dir, ["--until", "2026-11-06"]);
    expect([code, stderr]).toEqual([0, ""]);
    const row = rowIn(dir, { until: "2026-11-06", window: "30", days: "1", minSample: "1" });
    expect(row).toMatchObject({ window_days: levelTable().windowDays, changes: 2, reverted: 1 });
    expect(stdout).toBe(textOf(row));
    const lines = stdout.split("\n");
    expect(lines[0]).toBe("2026-11-06: 30 days, 2026-10-08 to 2026-11-06, 2 changes");
    expect(lines).toContain(
      "  [met] first PR with evidence merged: evidence_changes 1 (needs >= 1)",
    );
    expect(lines).toContain("  [open] evidence share ≥ 90 %: evidence_share 0.5000 (needs >= 0.9)");
    expect(lines).toContain(
      "  [open] revert rate ≤ 2 % over 30 days: revert_rate 0.5000 (needs <= 0.02)",
    );
    expect(lines.filter((line) => line.endsWith(": no measurement defined"))).toHaveLength(5);
    expect(lines).toContain("reached: none (level 0 is open)");
    expect(lines).toContain(
      "demotion to level 2: triggered (revert_rate 0.5000 > 0.02; flake_rate not measured)",
    );
  });

  it("reads --window, --min-sample and --ref", () => {
    const dir = history();
    const head = git(dir, ["rev-parse", "HEAD"]);
    git(dir, ["switch", "-q", "-c", "other"]);
    commit(dir, "feat: c (#3)", "2026-11-07T10:00:00Z", bundle(3));
    const options = { until: "2026-11-07", window: "5", days: "1", minSample: "2" };
    const onMain = level(dir, ["--until", "2026-11-07", "--window", "5", "--min-sample", "2"]);
    expect([onMain.code, onMain.stderr]).toEqual([0, ""]);
    expect(onMain.stdout).toBe(textOf(rowIn(dir, options)));
    const lines = onMain.stdout.split("\n");
    expect(lines[0]).toBe("2026-11-07: 5 days, 2026-11-03 to 2026-11-07, 1 change");
    expect(lines).toContain(
      "  [not measured] revert rate ≤ 2 % over 30 days: revert_rate is empty (needs <= 0.02)",
    );
    expect(level(dir, ["--until", "2026-11-07", "--ref", head]).stdout).toBe(
      level(dir, ["--until", "2026-11-07"]).stdout,
    );
    const other = level(dir, ["--until", "2026-11-07", "--ref", "other"]);
    expect(other.stdout.split("\n")[0]).toBe(
      "2026-11-07: 30 days, 2026-10-09 to 2026-11-07, 3 changes",
    );
  });

  it("starts with the snapshot's line and fills the flake rate with --github", () => {
    const dir = history();
    const args = ["--until", "2026-11-02", "--window", "2", "--github", SNAPSHOT];
    const { code, stdout, stderr } = level(dir, args);
    expect([code, stderr]).toEqual([0, ""]);
    const row = rowIn(
      dir,
      { until: "2026-11-02", window: "2", days: "1", minSample: "1" },
      SNAPSHOT,
    );
    expect(stdout).toBe(`${SNAPSHOT_LINE}\n\n${textOf(row)}`);
    expect(stdout).toContain("\n  [open] flake rate < 2 %: flake_rate 0.2857 (needs < 0.02)\n");
    expect(stdout).toContain(
      "\ndemotion to level 2: triggered (revert_rate 0.0000; flake_rate 0.2857 > 0.02)\n",
    );
  });

  it("refuses what the reader refuses: its lines on stderr, nothing on stdout, exit 1", () => {
    const dir = history();
    expect(level(dir, ["--until", "2026-02-30"])).toEqual({
      code: 1,
      stdout: "",
      stderr:
        'metrics summary: --until must be a real date YYYY-MM-DD from 1970-01-01 on, got "2026-02-30"\n',
    });
    expect(level(dir, ["--window", "0"])).toEqual({
      code: 1,
      stdout: "",
      stderr: 'metrics summary: --window must be a whole number from 1 to 3660, got "0"\n',
    });
    expect(level(dir, ["--github", "missing.json"])).toEqual({
      code: 1,
      stdout: "",
      stderr: [
        "metrics summary: cannot read --github missing.json: no such file",
        "fix: write it with `aletha metrics fetch --since <YYYY-MM-DD> --out missing.json`",
        "",
      ].join("\n"),
    });
    expect(level(dir, ["--ref", "nope"])).toEqual({
      code: 1,
      stdout: "",
      stderr:
        'metrics summary: unknown ref "nope"; name a branch, tag or commit of this repository\n',
    });
    const outside = level(tempDir());
    expect([outside.code, outside.stdout]).toEqual([1, ""]);
    expect(outside.stderr).toMatch(/^metrics summary: /u);
  });

  it("refuses an invalid snapshot with its key path and the options it does not have", () => {
    const dir = history();
    const invalid = join(REPO_ROOT, "fixtures/metrics/github/invalid-job.json");
    const snapshot = level(dir, ["--github", invalid]);
    expect([snapshot.code, snapshot.stdout]).toEqual([1, ""]);
    expect(snapshot.stderr).toContain(
      "\nruns.0.attempts.0.jobs.0.completedAt: Invalid ISO datetime\n",
    );
    for (const option of ["--days", "--format"]) {
      const refused = level(dir, [option, "1"]);
      expect([refused.code, refused.stdout]).toEqual([1, ""]);
      expect(refused.stderr).toContain(`unknown option '${option}'`);
    }
  });
});
