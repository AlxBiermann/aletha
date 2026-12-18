// The properties of .github/workflows/metrics.yml that make it safe to run unattended
// (docs/architecture/metrics-daily-run.md), read from the file itself: the workflow runs only
// after merge, so this test is how a change to it is judged before. It reads lines, not YAML:
// `gate:actions-pinned` keeps every workflow inside a line grammar without flow mappings or
// multi-line plain scalars, which these helpers rely on.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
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

  it("checks both CSV headers and summary.json pinned to schema 4, and fails on each wrong one", () => {
    const docs = readFileSync(join(ROOT, "docs", "architecture", "metrics.md"), "utf8");
    const contract = (first) => new RegExp(`^ {4}(${first},[a-z0-9_,]+)$`, "m").exec(docs)[1];
    const check = script(stepNamed("Check the CSV headers"));
    expect(check).toContain(`expected_summary='${contract("date")}'`);
    expect(check).toContain(`expected_changes='${contract("merged_at")}'`);
    expect(script(stepNamed("Compute the CSVs"))).toContain(
      '"${metrics[@]}" summary --ref HEAD --until "$UNTIL" --window 30 --days 30 "${github[@]}" --format json --schema 4 > "$out/summary.json"',
    );
    // Schema 4 rows hold the first 26 columns of the CSV contract (docs/architecture/metrics.md).
    const schema4 = contract("date").split(",").slice(0, 26);
    expect(schema4.slice(-2)).toEqual(["red_rounds_per_change", "baseline_violations"]);
    const row = (columns) => Object.fromEntries(columns.map((column) => [column, null]));
    const rows = (n, schema = 4, columns = schema4) =>
      JSON.stringify({ schema, rows: Array.from({ length: n }, () => row(columns)) });
    const good = {
      "summary.csv": `${contract("date")}\n2026-11-23,30\n`,
      "changes.csv": `${contract("merged_at")}\n`,
      "summary.json": rows(30),
    };
    expect(runCheck(check, good)).toEqual({ code: 0, out: "" });
    const swapped = contract("date").replace("date,window_days", "window_days,date");
    const bad = [
      [{ ...good, "summary.csv": `${swapped}\n` }, "::error::summary.csv starts with 'window_days"],
      [{ ...good, "changes.csv": "" }, "::error::changes.csv starts with '',"],
      [{ ...good, "changes.csv": undefined }, "::error::changes.csv starts with '',"],
      [{ ...good, "summary.json": rows(29) }, "::error::summary.json is not"],
      [{ ...good, "summary.json": "" }, "::error::summary.json is not"],
      [{ ...good, "summary.json": rows(30, 2) }, "::error::summary.json is not a schema-4"],
      [{ ...good, "summary.json": rows(30, 3) }, "::error::summary.json is not a schema-4"],
      [{ ...good, "summary.json": rows(30, 4, schema4.slice(0, 21)) }, "::error::summary.json is"],
      [{ ...good, "summary.json": rows(30, 4, schema4.slice(0, 25)) }, "::error::summary.json is"],
      [{ ...good, "summary.json": rows(30, 4, [...schema4, "x"]) }, "::error::summary.json is"],
      [{ ...good, "summary.json": rows(30, 4, [schema4.join(",")]) }, "::error::summary.json is"],
    ];
    for (const [files, error] of bad) {
      const result = runCheck(check, files);
      expect(result.code).toBe(1);
      expect(result.out).toContain(error);
    }
  });

  it("uploads the two CSVs and the JSON summary for 90 days, never the snapshot", () => {
    const upload = stepNamed("Upload the CSVs");
    expect(field(upload, "uses")).toMatch(/^actions\/upload-artifact@/);
    const names = steps().map((s) => field(s, "name"));
    expect(names.slice(-2)).toEqual(["Upload the CSVs", "Job summary"]);
    expect(block(upload, "          path: |").map((l) => l.trim())).toEqual([
      "${{ runner.temp }}/metrics-out/summary.csv",
      "${{ runner.temp }}/metrics-out/changes.csv",
      "${{ runner.temp }}/metrics-out/summary.json",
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
