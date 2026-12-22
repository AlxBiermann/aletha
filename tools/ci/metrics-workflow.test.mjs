// The properties of .github/workflows/metrics.yml that make it safe to run unattended
// (docs/architecture/metrics-daily-run.md), read from the file itself: the workflow runs only
// after merge, so this test is how a change to it is judged before. It reads lines, not YAML:
// `gate:actions-pinned` keeps every workflow inside a line grammar without flow mappings or
// multi-line plain scalars, which these helpers rely on.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { initScratchGit } from "../../fixtures/git/scratch.ts";
import { workflowProblems } from "../gate/checks/actions-pinned.mjs";
import { ROOT } from "../lib/sh.mjs";

const PATH = ".github/workflows/metrics.yml";
const TEXT = readFileSync(join(ROOT, PATH), "utf8");
const LINES = TEXT.split("\n");

const indentOf = (line) => /^ */.exec(line)[0].length;
const isCode = (line) => line.trim() !== "" && !line.trim().startsWith("#");
/** `line` without a trailing ` # comment` (values here hold no ` #`). */
const code = (line) => line.replace(/ +#.*$/, "");

/** The code lines under the line `header` (exact), up to the next code line indented no deeper. */
function block(lines, header) {
  const start = lines.indexOf(header);
  if (start === -1) throw new Error(`${PATH}: no line ${JSON.stringify(header)}`);
  const own = indentOf(header);
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (isCode(line) && indentOf(line) <= own) break;
    if (isCode(line)) body.push(code(line));
  }
  return body;
}

/** The top-level keys of the file, in order. */
const topKeys = () => LINES.filter((l) => /^[a-z-]+:/.test(l)).map((l) => l.split(":")[0]);

/** Each step of the job as its lines, the `- ` of the first one replaced by two spaces. */
function steps() {
  const all = [];
  for (const line of block(LINES, "    steps:")) {
    if (line.startsWith("      - ")) all.push([`        ${line.slice(8)}`]);
    else all.at(-1).push(line);
  }
  return all;
}

/** The value of the key `key` at the step's own level, or null. */
function field(step, key) {
  const prefix = `        ${key}: `;
  const line = step.find((l) => l.startsWith(prefix));
  return line === undefined ? null : line.slice(prefix.length);
}

/** The mapping under the step's key `key` (`with`, `env`) as an object of strings. */
function mapping(step, key) {
  const lines = block(step, `        ${key}:`).filter((l) => indentOf(l) === 10);
  return Object.fromEntries(
    lines.map((l) =>
      l
        .trim()
        .split(/: (.*)/s)
        .slice(0, 2),
    ),
  );
}

/** The step's shell lines: a `run: |` script without its indent, a one-line `run:`, or none. */
function script(step) {
  if (step.includes("        run: |")) return block(step, "        run: |").map((l) => l.slice(10));
  const line = field(step, "run");
  return line === null ? [] : [line];
}

const stepNamed = (name) => {
  const found = steps().filter((s) => field(s, "name") === name);
  expect(found, `one step named ${name}`).toHaveLength(1);
  return found[0];
};

const ACTIONS = [
  "actions/checkout",
  "pnpm/action-setup",
  "actions/setup-node",
  "actions/cache/restore",
  "actions/cache/save",
  "actions/upload-artifact",
];
const SNAPSHOT = "${{ runner.temp }}/metrics/github.json";
const CACHE_KEY = "metrics-snapshot-${{ github.run_id }}-${{ github.run_attempt }}";

describe(PATH, () => {
  it("runs on the daily schedule and by hand only, never for a pull request or a push", () => {
    expect(topKeys()).toEqual(["name", "on", "permissions", "concurrency", "jobs"]);
    expect(block(LINES, "on:")).toEqual([
      "  schedule:",
      '    - cron: "37 5 * * *"',
      "  workflow_dispatch:",
    ]);
    expect(TEXT).not.toMatch(/pull_request|push:|workflow_run|merge_group/);
  });

  it("has one job, only on main, with a time limit, never two runs at once", () => {
    expect(block(LINES, "jobs:").filter((l) => indentOf(l) === 2)).toEqual(["  metrics:"]);
    const job = block(LINES, "  metrics:").filter((l) => indentOf(l) === 4);
    expect(job).toEqual([
      "    if: github.ref == 'refs/heads/main'",
      "    runs-on: ubuntu-latest",
      "    timeout-minutes: 15",
      "    permissions:",
      "    steps:",
    ]);
    expect(block(LINES, "concurrency:")).toEqual([
      "  group: metrics",
      "  cancel-in-progress: false",
    ]);
  });

  it("reads contents, Actions and pull requests and writes nothing", () => {
    expect(block(LINES, "permissions:")).toEqual(["  contents: read"]);
    expect(block(LINES, "    permissions:").sort()).toEqual([
      "      actions: read",
      "      contents: read",
      "      pull-requests: read",
    ]);
    expect(TEXT).not.toMatch(/: *write\b|write-all|read-all/);
  });

  it("uses only known actions, each pinned to a commit with its version", () => {
    expect(workflowProblems(PATH, TEXT)).toEqual([]);
    const uses = steps()
      .map((s) => s.find((l) => /^ {8}uses: /.test(l)))
      .filter((l) => l !== undefined);
    expect(uses.length).toBeGreaterThan(0);
    // Every `uses:` of the file, also one outside a step, with its version comment.
    const raw = LINES.filter((l) => /^ *(- )?uses:/.test(l));
    expect(raw).toHaveLength(uses.length);
    const pinned = /^ {6}(?:- | {2})uses: ([\w./-]+)@[0-9a-f]{40} # v\d+\.\d+\.\d+$/;
    for (const line of raw) {
      const match = pinned.exec(line);
      expect(match, line).not.toBeNull();
      expect(ACTIONS, line).toContain(match[1]);
    }
  });

  it("checks out main with its history and keeps no credentials", () => {
    const checkout = steps()[0];
    expect(field(checkout, "uses")).toMatch(/^actions\/checkout@/);
    expect(mapping(checkout, "with")).toEqual({
      ref: "main",
      "fetch-depth": "0",
      "persist-credentials": "false",
    });
    const setupNode = steps().find((s) => /^actions\/setup-node@/.test(field(s, "uses") ?? ""));
    expect(mapping(setupNode, "with")).toEqual({ "node-version-file": ".nvmrc" });
    expect(script(stepNamed("Install"))).toEqual([
      "pnpm install --frozen-lockfile --ignore-scripts",
    ]);
  });

  it("gives the token to the fetch step's env only, which runs the source CLI through the wrapper", () => {
    expect(TEXT.match(/github\.token/g)).toHaveLength(1);
    expect(TEXT).not.toMatch(/secrets\./);
    const fetch = stepNamed("Fetch the GitHub snapshot");
    expect(mapping(fetch, "env")).toEqual({
      GITHUB_TOKEN: "${{ github.token }}",
      SINCE: "${{ steps.dates.outputs.since }}",
    });
    for (const step of steps().filter((s) => field(s, "name") !== "Fetch the GitHub snapshot")) {
      expect(step.join("\n")).not.toMatch(/GITHUB_TOKEN|GH_TOKEN/);
    }
    expect(script(fetch)).toContain(
      'node tools/ci/metrics-fetch.mjs -- node packages/cli/src/bin.ts metrics fetch --since "$SINCE" --out "$snapshot"',
    );
    const runs = steps().flatMap(script).join("\n");
    expect(runs).not.toMatch(/\b(npx|pnpm dlx|pnpm exec|curl|wget|gh) /);
    expect(runs.match(/^"\$\{metrics\[@\]\}" (summary|changes) --ref HEAD /gm)).toHaveLength(4);
    expect(runs).toMatch(/^metrics=\(node packages\/cli\/src\/bin\.ts metrics\)$/m);
    // Values reach scripts through `env`, never as `${{ }}` inside a script.
    expect(runs).not.toMatch(/\$\{\{/);
  });

  it("restores the latest snapshot of main and saves it right after the fetch", () => {
    const names = steps().map((s) => field(s, "name"));
    const restore = stepNamed("Restore the previous snapshot");
    const save = stepNamed("Save the snapshot for the next run");
    expect(field(restore, "uses")).toMatch(/^actions\/cache\/restore@/);
    expect(mapping(restore, "with")).toEqual({
      path: SNAPSHOT,
      key: CACHE_KEY,
      "restore-keys": "metrics-snapshot-",
    });
    expect(field(save, "uses")).toMatch(/^actions\/cache\/save@/);
    expect(field(save, "if")).toBe("steps.fetch.outputs.snapshot == 'present'");
    expect(mapping(save, "with")).toEqual({ path: SNAPSHOT, key: CACHE_KEY });
    const at = (name) => names.indexOf(name);
    expect(at("Restore the previous snapshot")).toBe(at("Fetch the GitHub snapshot") - 1);
    expect(at("Save the snapshot for the next run")).toBe(at("Fetch the GitHub snapshot") + 1);
    expect(field(stepNamed("Fetch the GitHub snapshot"), "id")).toBe("fetch");
  });

  it("checks both CSV headers, summary.json and level.json pinned to their schemas, and fails on each wrong one", () => {
    const docs = readFileSync(join(ROOT, "docs", "architecture", "metrics.md"), "utf8");
    const contract = (first) => new RegExp(`^ {4}(${first},[a-z0-9_,]+)$`, "m").exec(docs)[1];
    const check = script(stepNamed("Check the CSV headers"));
    expect(check).toContain(`expected_summary='${contract("date")}'`);
    expect(check).toContain(`expected_changes='${contract("merged_at")}'`);
    expect(script(stepNamed("Compute the CSVs"))).toContain(
      '"${metrics[@]}" summary --ref HEAD --until "$UNTIL" --window 30 --days 30 "${github[@]}" --format json --schema 6 > "$out/summary.json"',
    );
    // Schema 6 rows hold the first 31 columns of the CSV contract (docs/architecture/metrics.md).
    const schema6 = contract("date").split(",").slice(0, 31);
    expect(schema6.slice(-2)).toEqual(["classes_enforced", "enforce_days_p50"]);
    const row = (columns) => Object.fromEntries(columns.map((column) => [column, null]));
    const rows = (n, schema = 6, columns = schema6) =>
      JSON.stringify({ schema, rows: Array.from({ length: n }, () => row(columns)) });
    // The workflow pins the schema `aletha level` writes today.
    const LEVEL_SCHEMA = JSON.parse(
      readFileSync(join(ROOT, "fixtures", "level", "json", "guarded.json"), "utf8"),
    ).schema;
    const level = (schema, date = null, levels = [{ level: 0 }]) =>
      JSON.stringify({ schema, date, levels });
    const good = {
      "summary.csv": `${contract("date")}\n2026-11-23,30\n`,
      "changes.csv": `${contract("merged_at")}\n`,
      "summary.json": rows(30),
      "level.json": level(LEVEL_SCHEMA),
    };
    expect(runCheck(check, good)).toEqual({ code: 0, out: "" });
    const swapped = contract("date").replace("date,window_days", "window_days,date");
    const bad = [
      [{ ...good, "summary.csv": `${swapped}\n` }, "::error::summary.csv starts with 'window_days"],
      [{ ...good, "changes.csv": "" }, "::error::changes.csv starts with '',"],
      [{ ...good, "changes.csv": undefined }, "::error::changes.csv starts with '',"],
      [{ ...good, "summary.json": rows(29) }, "::error::summary.json is not"],
      [{ ...good, "summary.json": "" }, "::error::summary.json is not"],
      [{ ...good, "summary.json": rows(30, 2) }, "::error::summary.json is not a schema-6"],
      [{ ...good, "summary.json": rows(30, 5) }, "::error::summary.json is not a schema-6"],
      [{ ...good, "summary.json": rows(30, 6, schema6.slice(0, 26)) }, "::error::summary.json is"],
      [{ ...good, "summary.json": rows(30, 6, schema6.slice(0, 29)) }, "::error::summary.json is"],
      [{ ...good, "summary.json": rows(30, 6, [...schema6, "x"]) }, "::error::summary.json is"],
      [{ ...good, "summary.json": rows(30, 6, [schema6.join(",")]) }, "::error::summary.json is"],
      [{ ...good, "level.json": undefined }, "::error::level.json is not"],
      [{ ...good, "level.json": "" }, "::error::level.json is not"],
      [{ ...good, "level.json": level(LEVEL_SCHEMA - 1) }, "::error::level.json is not"],
      [{ ...good, "level.json": level(LEVEL_SCHEMA, "2026-11-22") }, "::error::level.json is not"],
      [{ ...good, "level.json": level(LEVEL_SCHEMA, null, []) }, "::error::level.json is not"],
    ];
    for (const [files, error] of bad) {
      const result = runCheck(check, files);
      expect(result.code).toBe(1);
      expect(result.out).toContain(error);
    }
  });

  it("uploads the two CSVs, the JSON summary and the levels for 90 days, never the snapshot", () => {
    const upload = stepNamed("Upload the CSVs");
    expect(field(upload, "uses")).toMatch(/^actions\/upload-artifact@/);
    const names = steps().map((s) => field(s, "name"));
    expect(names.slice(-2)).toEqual(["Upload the CSVs", "Job summary"]);
    expect(block(upload, "          path: |").map((l) => l.trim())).toEqual([
      "${{ runner.temp }}/metrics-out/summary.csv",
      "${{ runner.temp }}/metrics-out/changes.csv",
      "${{ runner.temp }}/metrics-out/summary.json",
      "${{ runner.temp }}/metrics-out/level.json",
    ]);
    const settings = mapping(upload, "with");
    expect(settings).toMatchObject({
      name: "metrics-${{ steps.dates.outputs.today }}",
      "retention-days": "90",
      "if-no-files-found": "error",
    });
  });

  it("shows the latest row in the job summary; rows end where the fetch says, runs from 60 days back", () => {
    const summary = stepNamed("Job summary");
    expect(script(summary).join("\n")).toMatch(/cat "\$RUNNER_TEMP\/metrics-out\/latest\.txt"/);
    expect(script(summary).join("\n")).toMatch(/>> "\$GITHUB_STEP_SUMMARY"$/);
    expect(mapping(summary, "env").UNTIL).toBe("${{ steps.fetch.outputs.until }}");
    expect(script(stepNamed("Dates"))).toEqual([
      'echo "today=$(date -u +%F)" >> "$GITHUB_OUTPUT"',
      'echo "since=$(date -u -d \'60 days ago\' +%F)" >> "$GITHUB_OUTPUT"',
    ]);
    const compute = stepNamed("Compute the CSVs");
    expect(mapping(compute, "env")).toEqual({ UNTIL: "${{ steps.fetch.outputs.until }}" });
    const summaries = script(compute).filter((l) => l.includes(" summary "));
    expect(summaries).toHaveLength(3);
    for (const line of summaries) expect(line).toContain('--until "$UNTIL" --window 30 ');
    expect(summaries.at(-1)).toBe(
      '"${metrics[@]}" summary --ref HEAD --until "$UNTIL" --window 30 "${github[@]}" > "$out/latest.txt"',
    );
  });
});

const UNTIL = "2026-11-04";

/**
 * Runs the steps `names` in order with the source CLI, as the runner does, on a scratch repository
 * with one commit and the snapshot fixture `snapshot`: the exit code and output of the first that
 * fails, the files they wrote, and the job summary.
 */
function runSteps(names, snapshot) {
  const temp = mkdtempSync(join(tmpdir(), "aletha-metrics-steps-"));
  try {
    const repo = join(temp, "repo");
    mkdirSync(join(temp, "metrics"));
    mkdirSync(repo);
    const fixture = join(ROOT, "fixtures", "metrics", "github", snapshot);
    writeFileSync(join(temp, "metrics", "github.json"), readFileSync(fixture));
    const env = {
      PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`,
      HOME: temp,
      RUNNER_TEMP: temp,
      GITHUB_STEP_SUMMARY: join(temp, "step-summary.md"),
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.invalid",
      GIT_AUTHOR_DATE: `${UNTIL}T10:00:00Z`,
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.invalid",
      GIT_COMMITTER_DATE: `${UNTIL}T10:00:00Z`,
      TODAY: "2026-11-05",
      UNTIL,
    };
    initScratchGit({ cwd: repo, env, quiet: true, branch: "main" });
    const git = (...args) => spawnSync("git", args, { cwd: repo, env, encoding: "utf8" });
    git("remote", "add", "origin", "https://github.com/acme/widgets.git");
    expect(git("commit", "-q", "--allow-empty", "-m", "feat: a (#1)").status).toBe(0);
    symlinkSync(join(ROOT, "packages"), join(repo, "packages"));
    for (const name of names) {
      const result = spawnSync(
        "bash",
        ["-eo", "pipefail", "-c", script(stepNamed(name)).join("\n")],
        { cwd: repo, env, encoding: "utf8" },
      );
      if (result.status !== 0) {
        return { code: result.status, out: `${name}: ${result.stdout}${result.stderr}` };
      }
    }
    const out = join(temp, "metrics-out");
    const files = readdirSync(out).map((name) => [name, readFileSync(join(out, name), "utf8")]);
    const summary = readFileSync(env.GITHUB_STEP_SUMMARY, "utf8");
    return { code: 0, out: "", files: Object.fromEntries(files), summary };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

describe("the levels in the daily run", () => {
  const STEPS = ["Compute the CSVs", "Check the CSV headers", "Job summary"];

  it("come from the real CLI, pass the check step and name the checks GitHub says main requires", () => {
    const result = runSteps(STEPS, "required-delos.json");
    expect(result).toMatchObject({ code: 0, out: "" });
    const level = JSON.parse(result.files["level.json"]);
    const criteria = level.levels.flatMap(({ criteria }) => criteria);
    expect(level.date).toBe(UNTIL);
    expect(criteria.find(({ id }) => id === "required-checks")).toMatchObject({
      status: "met",
      value: 1,
      detail: 'main requires "Delos" (ruleset), says the GitHub snapshot',
    });
    expect(level.inForce.requiredChecksUnread).toBeNull();
    expect(result.summary).toContain(`## Levels on ${UNTIL}\n`);
    expect(result.summary).toContain('main requires "Delos" (ruleset), says the GitHub snapshot');
  }, 60_000);

  it("say so when the snapshot could not read the required checks", () => {
    const result = runSteps(STEPS, "required-unread.json");
    expect(result).toMatchObject({ code: 0, out: "" });
    const { inForce } = JSON.parse(result.files["level.json"]);
    expect(inForce.requiredChecksUnread).toMatch(/^GitHub did not let the snapshot's token read/);
    expect(result.summary).toMatch(/^unread: the required checks/m);
  }, 60_000);
});

/**
 * Runs the `Check the CSV headers` script `lines` as Actions does (`bash -e`, pipefail) with
 * `$RUNNER_TEMP/metrics-out` holding `files` (name → text; undefined: no such file).
 */
function runCheck(lines, files) {
  const temp = mkdtempSync(join(tmpdir(), "aletha-metrics-check-"));
  try {
    mkdirSync(join(temp, "metrics-out"));
    for (const [name, text] of Object.entries(files)) {
      if (text !== undefined) writeFileSync(join(temp, "metrics-out", name), text);
    }
    const env = {
      PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`,
      RUNNER_TEMP: temp,
    };
    const result = spawnSync("bash", ["-eo", "pipefail", "-c", lines.join("\n")], {
      env,
      encoding: "utf8",
    });
    return { code: result.status, out: `${result.stdout}${result.stderr}` };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
