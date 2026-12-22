import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
import { initScratchGit, runCli } from "../testing/index.ts";
import {
  RATCHET_ESLINT_CONFIG_PATH,
  SIGNAL_LIMITS,
  STOP_HOOK_HARNESSES,
  effectiveLevel,
  evaluateLevels,
  initialGateConfig,
  initialPolicy,
  levelJson,
  levelJsonSchema,
  levelTable,
  levelText,
  planStopHook,
  ratchetEslintConfig,
  renderGateWorkflow,
  repoSignals,
  serializeBaseline,
  verifyRecordMapText,
  withRequiredChecks,
} from "@aletha/core";
import type { LevelEvaluation, RequiredChecks, SummaryRow } from "@aletha/core";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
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

type Files = Record<string, string>;

function writeFiles(dir: string, files: Files): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

/** Writes `files` in `dir`, commits them all at `date`, returns the SHA. */
function commit(dir: string, message: string, date: string, files: Files = {}) {
  writeFiles(dir, files);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "--allow-empty", "-m", message], date);
  return git(dir, ["rev-parse", "HEAD"]);
}

/** The files of a passing bundle for `issue` with one run. */
function bundle(issue: number): Files {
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

/** Makes `dir` an empty repository on `main` with its root commit on 11-01. */
function buildRepo(dir: string): void {
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
  commit(dir, "root", "2026-11-01T09:00:00Z");
}

/** Builds `history()`'s repository in `dir`. */
function buildHistory(dir: string): void {
  buildRepo(dir);
  commit(dir, "feat: a (#1)", "2026-11-02T09:00:00Z", bundle(1));
  const b = commit(dir, "feat: b (#2)", "2026-11-03T23:59:59Z", { "b.txt": "b\n" });
  git(dir, ["revert", "--no-edit", b], "2026-11-05T00:00:00Z");
  const revert = git(dir, ["rev-parse", "HEAD"]);
  git(dir, ["revert", "--no-edit", revert], "2026-11-07T09:00:00Z");
}

const templates: string[] = [];
afterAll(() => {
  for (const dir of templates.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * A builder that runs `build` once per file into a template and gives each call a private copy
 * of it: the git starts of a build are most of a test's time.
 */
function templated(build: (dir: string) => void): () => string {
  let template: string | undefined;
  return () => {
    if (template === undefined) {
      const base = realpathSync(mkdtempSync(join(tmpdir(), "aletha-level-template-")));
      templates.push(base);
      build(base);
      template = base;
    }
    const dir = tempDir();
    cpSync(template, dir, {
      recursive: true,
      mode: constants.COPYFILE_FICLONE,
      verbatimSymlinks: true,
      preserveTimestamps: true,
    });
    // The copy's files have new inodes: one refresh, or every later git call hashes the tree again.
    git(dir, ["update-index", "-q", "--refresh"]);
    return dir;
  };
}

/** An empty repository on `main` with its root commit on 11-01. */
const repo = templated(buildRepo);

/**
 * Root; `feat: a (#1)` with a passing bundle on 11-02; `feat: b (#2)` without one on 11-03; its
 * revert on 11-05; the re-land of b on 11-07.
 */
const history = templated(buildHistory);

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const CLI = "npx aletha";
const SKILL = ".agents/skills/verify-app";
const RECORD = `${SKILL}/features/counter.run.json`;

/** A verify skill with one verified feature and the record `verify drive --record` writes for it. */
function verifiedSkill(): Files {
  const app = "export async function doctor() {}\nexport async function launch() {}\n";
  const driver = "export default async function drive() {}\n";
  const frontmatter = ['covers:\n  - "src/**"', "last_verified: 2026-11-02", "status: verified"];
  const map = ["---", ...frontmatter, "---", "", "## Sub-features", "", "- the counter", ""].join(
    "\n",
  );
  const files = {
    "app.mjs": sha256(app),
    "drivers/counter.mjs": sha256(driver),
    "features/counter.md": sha256(verifyRecordMapText(map)),
  };
  return {
    [`${SKILL}/app.mjs`]: app,
    [`${SKILL}/drivers/counter.mjs`]: driver,
    [`${SKILL}/features/counter.md`]: map,
    [RECORD]: json({
      schema: 1,
      feature: "counter",
      verdict: "ok",
      date: "2026-11-02",
      aletha: "0.1.0",
      files,
    }),
  };
}

/**
 * What a repository holds after `aletha init`, a recorded verify run and one enforced correction:
 * the gate config, the ESLint config of baseline mode and the stop-hook file of every harness as
 * the planners of `@aletha/core` plan them, the workflow `aletha gate workflow` prints, an empty
 * baseline, the verify skill with its record, and a queue with one class whose rule is a gate
 * check.
 */
function plannedFiles(): Files {
  const gate = initialGateConfig({
    scripts: { names: ["test"], run: "npm run" },
    cli: CLI,
    eslint: "npx eslint",
    typescript: false,
  });
  const hooks: Files = {};
  for (const harness of STOP_HOOK_HARNESSES) {
    const plan = planStopHook({ harness, cli: CLI, existing: null });
    hooks[plan.path] = plan.content;
  }
  return {
    ...verifiedSkill(),
    ".aletha/gate.json": json(gate),
    ".aletha/baseline.json": serializeBaseline(new Map()),
    [RATCHET_ESLINT_CONFIG_PATH]: ratchetEslintConfig({
      presets: [],
      typescript: false,
      plugin: "@aletha/eslint-plugin",
    }),
    ...hooks,
    ".github/workflows/aletha.yml": renderGateWorkflow({ cli: CLI }),
    ".aletha/corrections.jsonl": `${JSON.stringify({
      date: "2026-11-02",
      class: "loose-parse",
      source: "https://github.com/acme/app/pull/1",
      note: "what went wrong",
      rule: "gate:lint",
    })}\n`,
  };
}

function level(cwd: string, args: readonly string[] = []) {
  const result = runCli(["level", ...args], { cwd, env: ENV });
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

/** The evaluation of `row` and a judged tree that holds exactly `files`; `required` as in `level`. */
function judged(row: SummaryRow, files: Files, required: RequiredChecks | null | undefined) {
  const signals = repoSignals({ paths: Object.keys(files), texts: files }, sha256);
  return evaluateLevels(levelTable(), row, withRequiredChecks(signals, required));
}

/** The level in force of `evaluation` without a policy. */
const unconfirmed = (evaluation: LevelEvaluation, row: SummaryRow) =>
  effectiveLevel({ evaluation, policy: null, on: row.date });

/** The text `aletha level` prints for that evaluation; `required` null: without a snapshot. */
function textOf(row: SummaryRow, files: Files = {}, required: RequiredChecks | null = null) {
  const evaluation = judged(row, files, required);
  return `${levelText(evaluation, row, unconfirmed(evaluation, row))}\n`;
}

const SMALL = "sample too small: changes 2 (needs >= 20)";

describe("aletha level", () => {
  it("judges the row readSummary returns for the same options and the tree of the commit, in the table's 30-day window", () => {
    const dir = history();
    const { code, stdout, stderr } = level(dir, ["--until", "2026-11-06"]);
    expect([code, stderr]).toEqual([0, ""]);
    const row = rowIn(dir, { until: "2026-11-06", window: "30", days: "1", minSample: "20" });
    expect(row).toMatchObject({ window_days: levelTable().windowDays, changes: 2, reverted: 1 });
    expect(stdout).toBe(textOf(row, bundle(1)));
    const lines = stdout.split("\n");
    expect(lines[0]).toBe("2026-11-06: 30 days, 2026-10-08 to 2026-11-06, 2 changes");
    expect(lines).toContain(
      "  [met] first PR with evidence merged: evidence_changes 1 (needs >= 1)",
    );
    expect(lines).toContain(`  [open] evidence share ≥ 90 %: ${SMALL}`);
    expect(lines).toContain(`  [open] revert rate ≤ 2 % over 30 days: ${SMALL}`);
    expect(lines).toContain(
      "  [open] stop gate active: stop-hooks 0 (needs >= 1): no hook file of a harness: .claude/settings.json, .omp/hooks/pre/aletha.ts, .cursor/hooks.json, .codex/hooks.json",
    );
    expect(lines.filter((line) => line.includes(" 0 (needs >= 1): "))).toHaveLength(5);
    expect(lines).toContain("reached: none (level 0 is open)");
    expect(lines).toContain(
      "demotion to level 2: not triggered (revert_rate sample too small; flake_rate not measured)",
    );
  });

  it("reaches level 1 on a repository that holds what the init planners plan, a recorded verify run and an enforced correction; the sample holds level 2 open", () => {
    const dir = repo();
    const files = { ...bundle(1), ...plannedFiles() };
    commit(dir, "feat: a (#1)", "2026-11-02T09:00:00Z", files);
    commit(dir, "feat: b (#2)", "2026-11-03T09:00:00Z", bundle(2));
    const { code, stdout, stderr } = level(dir, ["--until", "2026-11-06"]);
    expect([code, stderr]).toEqual([0, ""]);
    const row = rowIn(dir, { until: "2026-11-06", window: "30", days: "1", minSample: "20" });
    expect(row).toMatchObject({ changes: 2, evidence_changes: 2 });
    expect(stdout).toBe(textOf(row, { ...files, ...bundle(2) }));
    expect(stdout.split("\n").filter((line) => /^level |^  \[|^reached/u.test(line))).toEqual([
      "level 0 Verified: 2 of 2 criteria met",
      "  [met] the verify skill ran end to end: verified-features 1 (needs >= 1): 1 of 1 feature map(s) under .agents/skills/verify-<app>/features/<id>.md verified by their run record",
      "  [met] first PR with evidence merged: evidence_changes 2 (needs >= 1)",
      "level 1 Guarded: 3 of 3 criteria met",
      '  [met] presets in baseline mode: ratchet-baseline 1 (needs >= 1): .aletha/baseline.json is valid, check "ratchet" of .aletha/gate.json runs ratchet check with --eslint-json, eslint.config.ratchet.mjs exists',
      "  [met] stop gate active: stop-hooks 4 (needs >= 1): the stop command is wired for claude (.claude/settings.json), omp (.omp/hooks/pre/aletha.ts), cursor (.cursor/hooks.json), codex (.codex/hooks.json)",
      '  [met] required checks active: gate-workflows 1 (needs >= 1): judged by the workflow files alone, no GitHub snapshot given: a pull_request trigger, "gate run --results" and "gate publish --results" in .github/workflows/aletha.yml',
      "level 2 Proven: 1 of 3 criteria met",
      `  [open] evidence share ≥ 90 %: ${SMALL}`,
      "  [met] ≥ 1 correction class enforced as a check: enforced-classes 1 (needs >= 1): .aletha/corrections.jsonl: a gate:, ci: or hook: rule on loose-parse",
      "  [not measured] flake rate < 2 %: flake_rate is empty (needs < 0.02)",
      "level 3 Parallel: 0 of 1 criteria met; unlocks auto-merge on a path allowlist, parallel agents",
      `  [open] revert rate ≤ 2 % over 30 days: ${SMALL}`,
      "level 4 Factory: no criteria defined; unlocks signal automations, release fuzzing",
      "reached: level 1 Guarded",
    ]);
    expect(stdout.split("\n").slice(-7, -1)).toEqual([
      "repository signals are files at the judged commit; not shown:",
      ...Object.entries(SIGNAL_LIMITS).map(([signal, limit]) => `  ${signal}: ${limit}`),
    ]);
  });

  it("reads the tree of the judged commit, never the working directory", () => {
    const dir = repo();
    const planned = plannedFiles();
    const first = commit(dir, "feat: a (#1)", "2026-11-02T09:00:00Z", { ...bundle(1), ...planned });
    const args = ["--until", "2026-11-06", "--ref"];
    const committed = level(dir, [...args, first]).stdout;
    expect(committed).toContain("\nreached: level 1 Guarded\n");

    // The working directory loses the record and the hook files, uncommitted: nothing changes.
    rmSync(join(dir, RECORD));
    rmSync(join(dir, ".claude"), { recursive: true });
    writeFiles(dir, { ".aletha/corrections.jsonl": "not a queue\n" });
    expect(level(dir, [...args, first]).stdout).toBe(committed);
    expect(level(dir, [...args, "main"]).stdout).toBe(committed);

    // Committed, the same change counts; the first commit still reads as before.
    const second = commit(dir, "chore: drop the record (#2)", "2026-11-03T09:00:00Z");
    const dropped = level(dir, [...args, second]).stdout;
    expect(dropped).toContain(
      `\n  [open] the verify skill ran end to end: verified-features 0 (needs >= 1): ${SKILL}/features/counter.md: status verified without a run record that backs it (no record features/counter.run.json); none of 1 feature map(s) is verified by a run record\n`,
    );
    expect(dropped).toContain("stop-hooks 3 (needs >= 1)");
    expect(dropped).toContain("enforced-classes 0 (needs >= 1): .aletha/corrections.jsonl: ");
    expect(dropped).toContain("\nreached: none (level 0 is open)\n");
    expect(level(dir, [...args, first]).stdout).toBe(committed);

    // Files that are only in the working directory count for no commit.
    const bare = history();
    const before = level(bare, ["--until", "2026-11-06"]).stdout;
    writeFiles(bare, planned);
    expect(level(bare, ["--until", "2026-11-06"]).stdout).toBe(before);
  });

  it("puts a level in force by the policy of the judged commit, never the working directory's", () => {
    const dir = repo();
    const policy = (confirmed: number, extra = {}) =>
      json({
        ...initialPolicy({ repo: "acme/app" }),
        level: { confirmed, confirmedBy: "alex", confirmedAt: "2026-11-02" },
        ...extra,
      });
    const files = { ...bundle(1), ...plannedFiles() };
    commit(dir, "feat: a (#1)", "2026-11-02T09:00:00Z", files);
    const read = join(REPO_ROOT, "fixtures/metrics/github/required-delos.json");
    const inForce = (github = ["--github", read]) => {
      const { code, stdout } = level(dir, ["--until", "2026-11-06", ...github]);
      expect(code).toBe(0);
      return stdout
        .split("\n")
        .filter((line) => /^(?:in force|unread|proposed| {2}"level")/.test(line));
    };
    const proposal = [
      "in force: none (no level is confirmed in .aletha/policy.json)",
      "proposed: level 1; the tech lead confirms it with this key in .aletha/policy.json:",
      '  "level": { "confirmed": 1, "confirmedBy": "<login>", "confirmedAt": "2026-11-06" }',
    ];
    expect(inForce()).toEqual(proposal);
    writeFiles(dir, { ".aletha/policy.json": policy(1) });
    expect(inForce()).toEqual(proposal);
    commit(dir, "chore: confirm level 1 (#2)", "2026-11-03T09:00:00Z");
    expect(inForce()).toEqual(["in force: 1 (confirmed by alex on 2026-11-02)"]);
    expect(inForce([])).toEqual([
      "in force: 0 (level 1, confirmed by alex on 2026-11-02, is not covered: level 1 is reached, but only level 0 counts: the required checks are unread)",
      "unread: the required checks, so they do not count for the level in force: no GitHub snapshot given",
    ]);
    commit(dir, "chore: confirm too much (#3)", "2026-11-04T09:00:00Z", {
      ".aletha/policy.json": policy(7),
    });
    expect(inForce()).toEqual([
      expect.stringMatching(
        /^in force: none \(\.aletha\/policy\.json is not readable: level\.confirmed: /,
      ),
    ]);
    commit(dir, "chore: no json (#4)", "2026-11-05T09:00:00Z", { ".aletha/policy.json": "{" });
    expect(inForce()).toEqual([
      "in force: none (.aletha/policy.json is not readable: it is not JSON)",
    ]);
  });

  it("leaves out a signal file above the size bound: its signal says the text was not read", () => {
    const dir = repo();
    const files = { ...bundle(1), ...plannedFiles() };
    const queue = files[".aletha/corrections.jsonl"] ?? "";
    files[".aletha/corrections.jsonl"] = queue.repeat(Math.ceil((1024 * 1024 + 1) / queue.length));
    commit(dir, "feat: a (#1)", "2026-11-02T09:00:00Z", files);
    expect(level(dir, ["--until", "2026-11-06"]).stdout).toContain(
      "enforced-classes 0 (needs >= 1): .aletha/corrections.jsonl: its text was not read\n",
    );
  });

  it("raises the table's minimum sample with --min-sample and does not lower it", () => {
    const dir = repo();
    for (let change = 1; change <= 21; change += 1) {
      const message = `feat: change ${String(change)} (#${String(change)})`;
      git(dir, ["commit", "-q", "--allow-empty", "-m", message], "2026-11-02T09:00:00Z");
    }
    const until = ["--until", "2026-11-06"];
    const revert = "  [met] revert rate ≤ 2 % over 30 days: revert_rate 0.0000 (needs <= 0.02)";
    const byDefault = level(dir, until).stdout;
    expect(byDefault.split("\n")).toContain(revert);
    expect(level(dir, [...until, "--min-sample", "1"]).stdout).toBe(byDefault);
    expect(level(dir, [...until, "--min-sample", "21"]).stdout).toBe(byDefault);
    const raised = level(dir, [...until, "--min-sample", "22"]).stdout.split("\n");
    expect(raised).toContain(
      "  [open] revert rate ≤ 2 % over 30 days: sample too small: changes 21 (needs >= 22)",
    );
    expect(raised).toContain(
      "demotion to level 2: not triggered (revert_rate sample too small; flake_rate not measured)",
    );

    // Two changes: `--min-sample 1` gives the row its rates, the table's 20 still holds them open.
    const small = history();
    const lowered = level(small, [...until, "--min-sample", "1"]);
    const row = rowIn(small, { until: "2026-11-06", window: "30", days: "1", minSample: "1" });
    expect(row).toMatchObject({ changes: 2, revert_rate: 0.5 });
    expect(lowered.stdout).toBe(textOf(row, bundle(1)));
    expect(lowered.stdout).toContain(`\n  [open] revert rate ≤ 2 % over 30 days: ${SMALL}\n`);
    expect(lowered.stdout).toContain(
      "\ndemotion to level 2: not triggered (revert_rate sample too small; flake_rate not measured)\n",
    );
  });

  it("reads --window and --ref", () => {
    const dir = history();
    const head = git(dir, ["rev-parse", "HEAD"]);
    git(dir, ["switch", "-q", "-c", "other"]);
    commit(dir, "feat: c (#3)", "2026-11-07T10:00:00Z", bundle(3));
    const options = { until: "2026-11-07", window: "5", days: "1", minSample: "20" };
    const onMain = level(dir, ["--until", "2026-11-07", "--window", "5"]);
    expect([onMain.code, onMain.stderr]).toEqual([0, ""]);
    expect(onMain.stdout).toBe(textOf(rowIn(dir, options), { ...bundle(1), "b.txt": "b\n" }));
    const lines = onMain.stdout.split("\n");
    expect(lines[0]).toBe("2026-11-07: 5 days, 2026-11-03 to 2026-11-07, 1 change");
    expect(lines).toContain(
      "  [open] revert rate ≤ 2 % over 30 days: sample too small: changes 1 (needs >= 20)",
    );
    expect(level(dir, ["--until", "2026-11-07", "--ref", head]).stdout).toBe(
      level(dir, ["--until", "2026-11-07", "--ref", "main"]).stdout,
    );
    const other = level(dir, ["--until", "2026-11-07", "--ref", "other"]);
    expect(other.stdout.split("\n")[0]).toBe(
      "2026-11-07: 30 days, 2026-10-09 to 2026-11-07, 3 changes",
    );
  });

  it("starts with the snapshot's line and judges the flake rate by its sample of CI attempts with --github", () => {
    const dir = history();
    const args = ["--until", "2026-11-02", "--window", "2", "--github", SNAPSHOT];
    const { code, stdout, stderr } = level(dir, args);
    expect([code, stderr]).toEqual([0, ""]);
    const input = { until: "2026-11-02", window: "2", days: "1" };
    const row = rowIn(dir, { ...input, minSample: "20" }, SNAPSHOT);
    expect(row).toMatchObject({ ci_runs: 7, flake_rate: null });
    const evaluation = judged(row, bundle(1), undefined);
    expect(stdout).toBe(
      `${SNAPSHOT_LINE}\n\n${levelText(evaluation, row, unconfirmed(evaluation, row))}\n`,
    );
    expect(stdout).toContain(
      "\n  [open] flake rate < 2 %: sample too small: ci_runs 7 (needs >= 20)\n",
    );
    expect(stdout).toContain(
      "\ndemotion to level 2: not triggered (revert_rate sample too small; flake_rate sample too small)\n",
    );
    expect(rowIn(dir, { ...input, minSample: "1" }, SNAPSHOT).flake_rate).toBe(0.2857);
    expect(level(dir, [...args, "--min-sample", "1"]).stdout).toBe(stdout);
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
    const sample = level(dir, ["--min-sample", "0"]);
    expect([sample.code, sample.stdout]).toEqual([1, ""]);
    expect(sample.stderr).toMatch(/^metrics summary: --min-sample /u);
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

  it("refuses an invalid snapshot with its key path and an option it does not have", () => {
    const dir = history();
    const invalid = join(REPO_ROOT, "fixtures/metrics/github/invalid-job.json");
    const snapshot = level(dir, ["--github", invalid]);
    expect([snapshot.code, snapshot.stdout]).toEqual([1, ""]);
    expect(snapshot.stderr).toContain(
      "\nruns.0.attempts.0.jobs.0.completedAt: Invalid ISO datetime\n",
    );
    const refused = level(dir, ["--days", "1"]);
    expect([refused.code, refused.stdout]).toEqual([1, ""]);
    expect(refused.stderr).toContain("unknown option '--days'");
  });

  describe("judges the required checks", () => {
    const WORKFLOW = ".github/workflows/aletha.yml";
    const FOUND = `a pull_request trigger, "gate run --results" and "gate publish --results" in ${WORKFLOW}`;
    const NO_FILE = "no workflow file .github/workflows/*.yml or *.yaml";
    const LIMIT = "  gate-workflows: does not show that the checks are still required since";

    /** The required-checks line and its limit line for a repo with or without the workflow file. */
    function lines(workflow: boolean, snapshot?: string) {
      const dir = repo();
      const file = { [WORKFLOW]: renderGateWorkflow({ cli: CLI }) };
      commit(dir, "feat: a (#1)", "2026-11-02T09:00:00Z", workflow ? file : {});
      const github = join(REPO_ROOT, `fixtures/metrics/github/${snapshot ?? ""}.json`);
      const args = snapshot === undefined ? [] : ["--github", github];
      const { code, stdout } = level(dir, ["--until", "2026-11-06", ...args]);
      expect(code).toBe(0);
      const found = stdout
        .split("\n")
        .filter((line) => /] required checks active|^ {2}gate-/.test(line));
      return { line: found[0]?.trim(), bySnapshot: found[1]?.startsWith(LIMIT) };
    }

    it("meets the required checks with one of a GitHub App and no workflow file, naming it", () => {
      expect(lines(false, "required-delos")).toEqual({
        line: '[met] required checks active: gate-workflows 1 (needs >= 1): main requires "Delos" (ruleset), says the GitHub snapshot',
        bySnapshot: true,
      });
    });

    it.each([
      [true, `a gate workflow is there: ${FOUND}`],
      [false, `a gate workflow is missing too: ${NO_FILE}`],
    ])("holds the required checks open when none is required, workflow file %s", (file, half) => {
      expect(lines(file, "required-none")).toEqual({
        line: `[open] required checks active: gate-workflows 0 (needs >= 1): a required status check is missing: no ruleset and no branch protection of main requires one, says the GitHub snapshot; ${half}`,
        bySnapshot: true,
      });
    });

    it.each([
      [undefined, "no GitHub snapshot given"],
      ["snapshot", "the GitHub snapshot holds no required checks"],
      [
        "required-unread",
        "GitHub did not let the snapshot's token read the branch protection of main",
      ],
    ])("judges the required checks by the workflow files with snapshot %s", (snapshot, why) => {
      const alone = `judged by the workflow files alone, ${why}`;
      expect(lines(true, snapshot)).toEqual({
        line: `[met] required checks active: gate-workflows 1 (needs >= 1): ${alone}: ${FOUND}`,
        bySnapshot: false,
      });
      expect(lines(false, snapshot).line).toBe(
        `[open] required checks active: gate-workflows 0 (needs >= 1): ${alone}: ${NO_FILE}`,
      );
    });
  });

  it("prints as json the evaluation behind the text for the same options", () => {
    const dir = history();
    const args = ["--until", "2026-11-02", "--window", "2"];
    const row = rowIn(dir, { until: "2026-11-02", window: "2", days: "1", minSample: "20" });
    const { code, stdout, stderr } = level(dir, [...args, "--format", "json"]);
    expect([code, stderr]).toEqual([0, ""]);
    const evaluation = judged(row, bundle(1), null);
    expect(stdout).toBe(levelJson(evaluation, row, unconfirmed(evaluation, row), null));
    expect(levelJsonSchema.parse(JSON.parse(stdout))).toMatchObject({
      windowStart: "2026-11-01",
      githubSnapshot: null,
    });
    expect(level(dir, [...args, "--format", "text"])).toEqual(level(dir, args));

    const github = [...args, "--github", SNAPSHOT];
    const withSnapshot = level(dir, [...github, "--format", "json"]).stdout;
    const parsed = levelJsonSchema.parse(JSON.parse(withSnapshot));
    expect(parsed.githubSnapshot).toBe(SNAPSHOT_LINE);
    const text = level(dir, github).stdout;
    for (const { detail } of parsed.levels.flatMap(({ criteria }) => criteria)) {
      if (detail !== null) expect(text).toContain(`: ${detail}\n`);
    }
  });

  it("prints no json on a refusal, and refuses an unknown format as a usage error", () => {
    const dir = history();
    const refused = level(dir, ["--until", "2026-02-30", "--format", "json"]);
    expect([refused.code, refused.stdout]).toEqual([1, ""]);
    expect(refused).toEqual(level(dir, ["--until", "2026-02-30"]));
    const xml = level(dir, ["--format", "xml"]);
    expect([xml.code, xml.stdout]).toEqual([1, ""]);
    expect(xml.stderr).toContain("Allowed choices are text, json.");
  });
});
