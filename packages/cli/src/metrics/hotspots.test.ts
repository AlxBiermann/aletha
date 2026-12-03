import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const BIN = join(resolve(import.meta.dirname, "../../../.."), "packages/cli/src/bin.ts");

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fresh temp dir (symlinks resolved). */
function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-hotspots-")));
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
function commit(dir: string, message: string, date: string, files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", message], date);
  return git(dir, ["rev-parse", "HEAD"]);
}

/** A repo whose root (11-01) holds `.aletha/baseline.json` as `baseline`, then two changes to `a.js`. */
function history(baseline: string | null): { dir: string; head: string } {
  const dir = tempDir();
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "gc.auto", "0"]);
  git(dir, ["config", "maintenance.auto", "false"]);
  const root = baseline === null ? { "README.md": "x\n" } : { ".aletha/baseline.json": baseline };
  commit(dir, "root", "2026-11-01T09:00:00Z", root);
  commit(dir, "feat: a (#1)", "2026-11-02T09:00:00Z", { "a.js": "1\n" });
  const head = commit(dir, "feat: a again (#2)", "2026-11-03T09:00:00Z", { "a.js": "22\n" });
  return { dir, head };
}

function hotspots(cwd: string, args: readonly string[] = []) {
  const result = spawnSync(process.execPath, [BIN, "metrics", "hotspots", ...args], {
    cwd,
    encoding: "utf8",
    env: ENV,
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

const RANGE = ["--until", "2026-11-03", "--window", "2"];

describe("aletha metrics hotspots", () => {
  it("sums the violations of the baseline in the tree of the ref, not the working directory's", () => {
    const { dir, head } = history(
      `${JSON.stringify({ schema: 1, counts: { "a.js": { complexity: 1, "max-lines": 2 } } })}\n`,
    );
    writeFileSync(join(dir, ".aletha/baseline.json"), "not json\n");
    expect(hotspots(dir, RANGE)).toEqual({
      code: 0,
      stdout: `hotspots: 2026-11-02 to 2026-11-03 (2 days) at ${head.slice(0, 7)}: 2 changes, 1 files\na.js changes=2 bytes=3 violations=3 findings=-\nnot measured: findings (no review record merged in the window)\n`,
      stderr: "",
    });
  });

  it("leaves violations unmeasured for a tree without a baseline and for one that does not parse", () => {
    const unmeasured = (head: string) =>
      `hotspots: 2026-11-02 to 2026-11-03 (2 days) at ${head.slice(0, 7)}: 2 changes, 1 files\na.js changes=2 bytes=3 violations=- findings=-\nnot measured: violations (no readable .aletha/baseline.json at ${head.slice(0, 7)})\nnot measured: findings (no review record merged in the window)\n`;
    for (const baseline of [null, "{ not json\n", '{"schema": 9, "counts": {}}\n']) {
      const { dir, head } = history(baseline);
      expect(hotspots(dir, RANGE)).toEqual({ code: 0, stdout: unmeasured(head), stderr: "" });
      expect(hotspots(dir, [...RANGE, "--format", "csv"]).stdout).toBe(
        "path,changes,bytes,violations,findings\na.js,2,3,,\n",
      );
    }
  });

  it("refuses an invalid --until or --window before reading git, then an unknown ref", () => {
    const outside = tempDir();
    const window = hotspots(outside, ["--window", "0"]);
    expect(window).toEqual({
      code: 1,
      stdout: "",
      stderr: 'metrics hotspots: --window must be a whole number from 1 to 3660, got "0"\n',
    });
    const until = hotspots(outside, ["--until", "2026-02-30"]);
    expect([until.code, until.stdout]).toEqual([1, ""]);
    expect(until.stderr).toMatch(/^metrics hotspots: --until must be a real date YYYY-MM-DD/);
    const repo = hotspots(outside);
    expect([repo.code, repo.stdout]).toEqual([1, ""]);
    expect(repo.stderr).toContain("metrics hotspots: not inside a git repository");
    const { dir } = history(null);
    const ref = hotspots(dir, ["--ref", "no-such-ref"]);
    expect([ref.code, ref.stdout]).toEqual([1, ""]);
    expect(ref.stderr).toContain('metrics hotspots: unknown ref "no-such-ref"');
    const format = hotspots(dir, ["--format", "json"]);
    expect([format.code, format.stdout]).toEqual([1, ""]);
    expect(format.stderr).toContain("--format");
  });
});
