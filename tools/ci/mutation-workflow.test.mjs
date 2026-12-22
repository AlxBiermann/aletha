// The properties of .github/workflows/mutation.yml and stryker.config.json that make the weekly run
// safe unattended (docs/architecture/metrics-mutation.md). The workflow runs only after merge, so
// this test is how a change to it is judged before.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { workflowProblems } from "../gate/checks/actions-pinned.mjs";
import { ROOT, run } from "../lib/sh.mjs";
import { githubContext, simulate } from "./workflow-sim.mjs";
import { parseWorkflowYaml } from "./workflow-yaml.mjs";

const PATH = ".github/workflows/mutation.yml";
const TEXT = readFileSync(join(ROOT, PATH), "utf8");
const WORKFLOW = parseWorkflowYaml(TEXT);
const JOB = WORKFLOW.jobs.mutation;
const STRYKER = JSON.parse(readFileSync(join(ROOT, "stryker.config.json"), "utf8"));
const REPORT = ".aletha/.cache/mutation/report.json";
const stepNamed = (name) => JOB.steps.find((step) => step.name === name);

describe(PATH, () => {
  it("runs once a week and by hand only", () => {
    expect(Object.keys(WORKFLOW.on)).toEqual(["schedule", "workflow_dispatch"]);
    expect(WORKFLOW.on.schedule).toHaveLength(1);
    expect(WORKFLOW.on.schedule[0].cron).toMatch(/^\d+ \d+ \* \* [0-6]$/);
  });

  it("runs on main alone, checks main out and keeps no credentials", () => {
    const jobsOn = (ref) => simulate(WORKFLOW, githubContext({ event: "workflow_dispatch", ref }));
    expect(jobsOn("refs/heads/main")).toEqual({ mutation: "success" });
    expect(jobsOn("refs/heads/topic-7")).toEqual({ mutation: "skipped" });
    expect(JOB.if).toBe("github.ref == 'refs/heads/main'");
    const [checkout] = JOB.steps;
    expect(checkout.uses).toMatch(/^actions\/checkout@/);
    expect(checkout.with).toMatchObject({ ref: "main" });
    expect(String(checkout.with["persist-credentials"])).toBe("false");
  });

  it("may read the contents and nothing else, and names no token or secret", () => {
    expect(Object.keys(WORKFLOW.jobs)).toEqual(["mutation"]);
    expect(WORKFLOW.permissions).toEqual({ contents: "read" });
    expect(JOB.permissions).toEqual({ contents: "read" });
    expect(TEXT).not.toMatch(/secrets\.|github\.token|GITHUB_TOKEN/);
  });

  it("pins every action, installs without scripts and has a time limit", () => {
    expect(workflowProblems(PATH, TEXT)).toEqual([]);
    const uses = JOB.steps.map((step) => step.uses).filter((name) => name !== undefined);
    expect(uses.filter((name) => !/@[0-9a-f]{40}$/.test(name))).toEqual([]);
    expect(stepNamed("Install").run).toBe("pnpm install --frozen-lockfile --ignore-scripts");
    expect(Number(JOB["timeout-minutes"])).toBeGreaterThan(0);
    expect(Number(JOB["timeout-minutes"])).toBeLessThanOrEqual(360);
  });

  it("uploads the report the summary step copied", () => {
    const upload = stepNamed("Upload the report");
    expect(upload.uses).toMatch(/^actions\/upload-artifact@/);
    expect(upload.with).toMatchObject({
      path: "${{ runner.temp }}/mutation-report.json",
      "if-no-files-found": "error",
    });
    expect(upload.if).toBeUndefined();
  });
});

describe("the summary step's script", () => {
  const dirs = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** Runs the script in a copy of the job's folder whose report holds `text`. */
  function summarise(text) {
    const cwd = mkdtempSync(join(tmpdir(), "aletha-mutation-job-"));
    dirs.push(cwd);
    const write = (path, content) => {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), content);
    };
    write(REPORT, text);
    const script = "tools/ci/mutation-score.mjs";
    write(script, readFileSync(join(ROOT, script), "utf8"));
    write("bin/git", "#!/bin/sh\necho abc1234\n");
    run("chmod", ["+x", join(cwd, "bin/git")]);
    const summary = join(cwd, "summary.md");
    const env = {
      GITHUB_STEP_SUMMARY: summary,
      RUNNER_TEMP: cwd,
      PATH: `${join(cwd, "bin")}:${process.env.PATH}`,
    };
    const result = run("bash", ["-e", "-c", stepNamed("Job summary").run], { cwd, env });
    return { ...result, copy: join(cwd, "mutation-report.json"), summary };
  }

  it("writes the score and hands the report on", () => {
    const text = JSON.stringify({
      schemaVersion: "1.0",
      files: { "a.ts": { mutants: [{ status: "Killed" }] } },
    });
    const { code, copy, summary } = summarise(text);
    expect(code).toBe(0);
    expect(readFileSync(summary, "utf8")).toContain(
      "at abc1234\n\nmutation score 100.0 %: 1 of 1 mutants in 1 files detected",
    );
    expect(readFileSync(copy, "utf8")).toBe(text);
  });

  it("fails on a report that is no measurement", () => {
    expect(summarise('{"schemaVersion":"1.0","files":{}}').code).toBe(1);
  });
});

describe("stryker.config.json", () => {
  it("mutates the sources of packages/core, not its tests, and gates nothing", () => {
    expect(STRYKER.mutate).toEqual([
      "packages/core/src/**/*.ts",
      "!packages/core/src/**/*.test.ts",
    ]);
    expect(STRYKER.thresholds?.break ?? null).toBeNull();
    expect(STRYKER.jsonReporter.fileName).toBe(REPORT);
    expect(STRYKER.reporters).toContain("json");
  });

  it("sends nothing anywhere: no dashboard reporter", () => {
    expect(STRYKER.reporters).not.toContain("dashboard");
  });
});
