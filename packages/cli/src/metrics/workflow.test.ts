import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { SUMMARY_SCHEMA_LATEST, renderMetricsWorkflow } from "@aletha/core";
import { describe, expect, it } from "vitest";
import { runCli } from "../testing/index.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const CLI = "npx aletha";
const INSTALL = "npm ci --ignore-scripts";

// Stage 0's workflow readers, loaded by URL: the product proves its file with the readers this
// repository proves its own workflows with.
const stage0 = (path: string): Promise<unknown> =>
  import(pathToFileURL(join(REPO_ROOT, path)).href);
const { parseWorkflowYaml } = (await stage0("tools/ci/workflow-yaml.mjs")) as {
  parseWorkflowYaml: (text: string) => unknown;
};
const { workflowProblems } = (await stage0("tools/gate/checks/actions-pinned.mjs")) as {
  workflowProblems: (path: string, text: string) => string[];
};

interface Step {
  readonly name?: string;
  readonly id?: string;
  readonly uses?: string;
  readonly if?: string;
  readonly env?: Record<string, string>;
  readonly with?: Record<string, string>;
  readonly run?: string;
}
interface Workflow {
  readonly on: Record<string, unknown>;
  readonly permissions: Record<string, string>;
  readonly concurrency: Record<string, string>;
  readonly jobs: Record<string, { readonly steps: Step[]; readonly [key: string]: unknown }>;
}

const parse = (text: string) => parseWorkflowYaml(text) as Workflow;

/** The steps of the one job of `text`. */
function stepsOf(text: string): Step[] {
  const { jobs } = parse(text);
  expect(Object.keys(jobs)).toEqual(["metrics"]);
  return jobs.metrics?.steps ?? [];
}

function stepNamed(text: string, name: string): Step {
  const [step, ...more] = stepsOf(text).filter((candidate) => candidate.name === name);
  if (step === undefined || more.length > 0) throw new Error(`not one step named ${name}`);
  return step;
}

const WITH_INSTALL = renderMetricsWorkflow({ cli: CLI, install: INSTALL });
const WITHOUT_INSTALL = renderMetricsWorkflow({ cli: CLI });
const BOTH = [WITH_INSTALL, WITHOUT_INSTALL];
const SNAPSHOT = "${{ runner.temp }}/aletha-metrics/github.json";
const KEY = "aletha-metrics-${{ github.run_id }}-${{ github.run_attempt }}";

function workflow(...args: string[]) {
  const result = runCli(["metrics", "workflow", ...args], { cwd: REPO_ROOT });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("the daily run as data", () => {
  it("runs on a daily schedule and by hand only, on the default branch only, never twice at once", () => {
    for (const text of BOTH) {
      const { on, jobs, concurrency } = parse(text);
      expect(Object.keys(on)).toEqual(["schedule", "workflow_dispatch"]);
      expect(text).toContain('  schedule:\n    - cron: "37 5 * * *"\n  workflow_dispatch:\n');
      expect(text).not.toMatch(/pull_request|push:|workflow_run/);
      const { steps, ...job } = jobs.metrics ?? { steps: [] };
      expect(steps.length).toBeGreaterThan(0);
      expect(job).toEqual({
        name: "aletha/metrics",
        if: "github.event_name == 'schedule' || github.ref == format('refs/heads/{0}', github.event.repository.default_branch)",
        "runs-on": "ubuntu-latest",
        "timeout-minutes": "15",
        permissions: { contents: "read", actions: "read", "pull-requests": "read" },
      });
      expect(concurrency).toEqual({ group: "aletha-metrics", "cancel-in-progress": "false" });
    }
  });

  it("writes nothing and gives the token to the fetch step's env only", () => {
    for (const text of BOTH) {
      expect(parse(text).permissions).toEqual({ contents: "read" });
      expect(text).not.toMatch(/: *write\b|write-all|read-all|secrets/);
      expect(text.split("github.token")).toHaveLength(2);
      expect(stepNamed(text, "Fetch the GitHub snapshot").env).toEqual({
        GITHUB_TOKEN: "${{ github.token }}",
        SINCE: "${{ steps.dates.outputs.since }}",
      });
      for (const step of stepsOf(text)) {
        if (step.id !== "fetch") expect(step.env).toBeUndefined();
        expect(Object.keys(step.with ?? {})).not.toContain("token");
        expect(step.run ?? "").not.toContain("${{");
      }
      expect(stepsOf(text)[0]?.with).toEqual({
        "fetch-depth": "0",
        "persist-credentials": "false",
      });
    }
  });

  it("uses only pinned actions, with the pins of this repository's own daily run", () => {
    const uses = (text: string) =>
      text.match(/actions\/\S+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/gm) ?? [];
    const own = new Set(
      uses(readFileSync(join(REPO_ROOT, ".github/workflows/metrics.yml"), "utf8")),
    );
    for (const text of BOTH) {
      expect(workflowProblems("aletha-metrics.yml", text)).toEqual([]);
      expect(uses(text).map((line) => line.replace(/@.*$/, ""))).toEqual([
        "actions/checkout",
        "actions/setup-node",
        "actions/cache/restore",
        "actions/cache/save",
        "actions/upload-artifact",
      ]);
      expect(text.match(/uses:/g)).toHaveLength(5);
      expect(uses(text).filter((line) => !own.has(line))).toEqual([]);
    }
  });

  it("restores the snapshot before the fetch and saves it right after it", () => {
    const names = stepsOf(WITHOUT_INSTALL).map(({ name }) => name);
    const at = names.indexOf("Fetch the GitHub snapshot");
    expect(names[at - 1]).toBe("Restore the previous snapshot");
    expect(names[at + 1]).toBe("Save the snapshot for the next run");
    const cached = { path: SNAPSHOT, key: KEY };
    expect(stepNamed(WITHOUT_INSTALL, "Restore the previous snapshot").with).toEqual({
      ...cached,
      "restore-keys": "aletha-metrics-",
    });
    const save = stepNamed(WITHOUT_INSTALL, "Save the snapshot for the next run");
    expect(save.with).toEqual(cached);
    expect(save.if).toBe("steps.fetch.outputs.snapshot == 'present'");
    expect(stepNamed(WITHOUT_INSTALL, "Fetch the GitHub snapshot").run).toContain(
      `\n${CLI} metrics fetch --since "$SINCE" --out "$snapshot" --allow-rate-limit\n`,
    );
  });

  it("computes the three files offline and uploads them as one artifact, never the snapshot", () => {
    const { run = "" } = stepNamed(WITHOUT_INSTALL, "Compute the metrics");
    const written = [...run.matchAll(/ > "\$out\/([a-z.]+)"$/gm)].map(([, file]) => file);
    expect(written).toEqual(["summary.csv", "summary.json", "changes.csv", "latest.txt"]);
    expect(run).toContain(` --format json --schema ${String(SUMMARY_SCHEMA_LATEST)} > `);
    const { with: upload } = stepNamed(WITHOUT_INSTALL, "Upload the metrics");
    expect(upload?.path?.trim().split("\n")).toEqual(
      ["summary.csv", "summary.json", "changes.csv"].map(
        (file) => `\${{ runner.temp }}/aletha-metrics/out/${file}`,
      ),
    );
    expect(upload).toMatchObject({ "retention-days": "90", "if-no-files-found": "error" });
  });

  it("installs only when told to, and holds scripts bash can read, also for an odd command", () => {
    expect(stepNamed(WITH_INSTALL, "Install").run).toBe(INSTALL);
    expect(WITHOUT_INSTALL).not.toContain("Install");
    const odd = `node "a: b.mjs" 'c # d'`;
    const text = renderMetricsWorkflow({ cli: odd, install: `echo "x: y" --ignore-scripts # z` });
    expect(workflowProblems("aletha-metrics.yml", text)).toEqual([]);
    expect(stepNamed(text, "Install").run).toBe(`echo "x: y" --ignore-scripts # z`);
    expect(stepNamed(text, "Compute the metrics").run).toContain(`\n${odd} metrics changes `);
    for (const { run } of [...stepsOf(text), ...stepsOf(WITH_INSTALL)]) {
      if (run === undefined) continue;
      const { status, stderr } = spawnSync("bash", ["-n"], { input: run, encoding: "utf8" });
      expect([status, stderr]).toEqual([0, ""]);
    }
  });

  it("is what the command prints", () => {
    expect(workflow("--cli", CLI, "--install", INSTALL)).toEqual({
      code: 0,
      stdout: WITH_INSTALL,
      stderr: "",
    });
    expect(workflow("--cli", CLI).stdout).toBe(WITHOUT_INSTALL);
  });
});

describe("refuses an input", () => {
  const SCRIPTS_ON =
    "install: must switch lifecycle scripts off (--ignore-scripts, or --mode=skip-build for Yarn 2+): the job that holds a token of the repository runs it";

  it.each<[string, string[], string[]]>([
    [
      "that holds an expression",
      ["--cli", "node ${{ github.token }}"],
      ["cli: must not contain ${{ (Actions would evaluate it inside the script)"],
    ],
    [
      "that is blank",
      ["--cli", " ", "--install", ""],
      ["cli: must not be blank", "install: must not be blank"],
    ],
    [
      "that holds a line break",
      ["--cli", "npx aletha\nid"],
      ["cli: must hold printable ASCII only, found \\u000a"],
    ],
    ["that leaves lifecycle scripts on", ["--cli", CLI, "--install", "npm ci"], [SCRIPTS_ON]],
  ])("%s, on stderr with nothing on stdout", (_name, args, issues) => {
    expect(workflow(...args)).toEqual({
      code: 1,
      stdout: "",
      stderr: issues.map((issue) => `metrics workflow: ${issue}\n`).join(""),
    });
  });

  it("that is missing: --cli has no default", () => {
    const { code, stdout, stderr } = workflow();
    expect([code, stdout]).toEqual([1, ""]);
    expect(stderr).toContain("required option '--cli <command line>' not specified");
  });
});
