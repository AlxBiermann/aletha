import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { FACTORY_WORKFLOWS, renderFactoryWorkflow } from "@aletha/core";
import type { FactoryWorkflow } from "@aletha/core";
import { describe, expect, it } from "vitest";
import { runCli } from "../testing/index.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const CLI = "npx aletha";
const INSTALL = "npm ci --ignore-scripts";
const APP = { appIdVar: "FACTORY_APP_ID", appKeySecret: "FACTORY_APP_KEY" };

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
  readonly uses?: string;
  readonly env?: Record<string, string>;
  readonly with?: Record<string, string>;
  readonly run?: string;
}
interface Workflow {
  readonly on: Record<string, unknown>;
  readonly permissions: Record<string, string>;
  readonly concurrency: Record<string, string>;
  readonly jobs: Record<
    string,
    { readonly steps: Step[]; readonly permissions: Record<string, string>; readonly if: string }
  >;
}
const parse = (text: string) => parseWorkflowYaml(text) as Workflow;
const NAMES = Object.keys(FACTORY_WORKFLOWS) as FactoryWorkflow[];
const ONE_JOB = ["merge", "watch"] as const;

const plain = (name: FactoryWorkflow) =>
  renderFactoryWorkflow(name, { cli: CLI, install: INSTALL });
const withApp = (name: FactoryWorkflow) =>
  renderFactoryWorkflow(name, { cli: CLI, install: INSTALL, ...APP });

/** The one job of `text`. */
function jobOf(text: string) {
  const [job, ...more] = Object.values(parse(text).jobs);
  if (job === undefined || more.length > 0) throw new Error("not one job");
  return job;
}

function workflow(...args: string[]) {
  const result = runCli(["factory", "workflow", ...args], { cwd: REPO_ROOT });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("merge workflow as data", () => {
  it("runs when the gate starts and when it ends, as a sweep and by hand, one at a time", () => {
    const { on, concurrency } = parse(plain("merge"));
    expect(Object.keys(on)).toEqual(["workflow_run", "schedule", "workflow_dispatch"]);
    expect(on.workflow_run).toEqual({ workflows: ["aletha"], types: ["requested", "completed"] });
    expect(readFileSync(join(REPO_ROOT, "packages/core/src/gate-workflow.ts"), "utf8")).toContain(
      '"name: aletha"',
    );
    // One group with the watch: no merge run goes on while the watch switches off.
    const group = { group: "aletha-factory", "cancel-in-progress": "false", queue: "max" };
    expect(concurrency).toEqual(group);
    expect(parse(plain("watch")).concurrency).toEqual(group);
    expect(jobOf(plain("watch")).if).toContain("github.event.workflow_run.conclusion != 'skipped'");
  });

  it("holds each permission once, under a comment that says why", () => {
    const text = plain("merge");
    expect(jobOf(text).permissions).toEqual({
      contents: "write",
      "pull-requests": "write",
      checks: "read",
      statuses: "read",
      issues: "write",
      actions: "write",
    });
    const lines = text.slice(text.indexOf("    permissions:\n")).split("\n").slice(1, 13);
    for (const [index, line] of lines.entries()) {
      expect(line).toMatch(index % 2 === 0 ? /^ {6}# \w/ : /^ {6}[a-z-]+: (?:read|write)$/);
    }
  });

  it("gives the token to the one step that merges, and tells it what that token does not start", () => {
    const { steps } = jobOf(plain("merge"));
    const last = steps.at(-1);
    expect(last?.env).toEqual({ GITHUB_TOKEN: "${{ github.token }}" });
    expect(last?.run).toBe(
      `${CLI} factory merge --github "$RUNNER_TEMP/aletha-metrics/github.json" --workflow-token`,
    );
    for (const step of steps.slice(0, -1)) expect(step.env).toBeUndefined();
  });

  it("with the team's App only the App's token can write, and only what is needed", () => {
    const job = jobOf(withApp("merge"));
    expect(job.permissions).toEqual({ contents: "read" });
    const token = job.steps.find(({ uses }) => uses?.includes("create-github-app-token"));
    expect(token?.with).toEqual({
      "client-id": "${{ vars.FACTORY_APP_ID }}",
      "private-key": "${{ secrets.FACTORY_APP_KEY }}",
      "permission-contents": "write",
      "permission-pull-requests": "write",
      "permission-checks": "read",
      "permission-statuses": "read",
      "permission-issues": "write",
    });
    const last = job.steps.at(-1);
    expect(last?.env).toEqual({ GITHUB_TOKEN: "${{ steps.app-token.outputs.token }}" });
    expect(last?.run).not.toContain("--workflow-token");
    expect(withApp("merge")).not.toContain("github.token");
  });
});

describe("every factory workflow as data", () => {
  it.each(ONE_JOB)("%s checks out the default branch and no pull request", (name) => {
    for (const text of [plain(name), withApp(name)]) {
      const { steps, if: condition } = jobOf(text);
      const checkouts = steps.filter(({ uses }) => uses?.startsWith("actions/checkout@"));
      expect(checkouts.map((step) => step.with)).toEqual([
        {
          ref: "${{ github.event.repository.default_branch }}",
          "fetch-depth": "0",
          "persist-credentials": "false",
        },
      ]);
      expect(text).not.toMatch(/pull_request|head_sha|head\.sha|gh pr|git (?:fetch|checkout)/);
      expect(condition).toContain("github.event.repository.default_branch");
    }
  });

  it.each(NAMES)("%s pins every action and holds scripts bash can read", (name) => {
    for (const text of [plain(name), withApp(name)]) {
      expect(workflowProblems(FACTORY_WORKFLOWS[name].path, text)).toEqual([]);
      const uses = text.split("\n").filter((line) => line.includes(" uses:"));
      expect(uses.every((line) => /@[0-9a-f]{40} # v\d+\.\d+\.\d+$/.test(line))).toBe(true);
      expect(parse(text).permissions).toEqual({ contents: "read" });
      for (const { run } of Object.values(parse(text).jobs).flatMap(({ steps }) => steps)) {
        if (run === undefined) continue;
        expect(run).not.toContain("${{");
        const { status, stderr } = spawnSync("bash", ["-n"], { input: run, encoding: "utf8" });
        expect([status, stderr]).toEqual([0, ""]);
      }
    }
  });

  it("watch runs after the metrics and after the post-merge run, and may write issues", () => {
    const { on } = parse(plain("watch"));
    expect(on.workflow_run).toEqual({
      workflows: ["aletha-metrics", "aletha-factory-revert"],
      types: ["completed"],
    });
    expect(jobOf(plain("watch")).permissions).toEqual({
      contents: "write",
      "pull-requests": "write",
      issues: "write",
    });
  });

  it("restores the snapshot from where the daily metrics run saved it", () => {
    const metrics = runCli(["metrics", "workflow", "--cli", CLI]).stdout;
    const restore = (text: string) =>
      /uses: actions\/cache\/restore@[\s\S]*?restore-keys: .*/.exec(text)?.[0];
    for (const name of ONE_JOB) expect(restore(plain(name))).toBe(restore(metrics));
  });

  it("is what the command prints", () => {
    const args = ["--cli", CLI, "--install", INSTALL];
    expect(workflow("merge", ...args)).toEqual({ code: 0, stdout: plain("merge"), stderr: "" });
    const app = ["--app-id-var", APP.appIdVar, "--app-key-secret", APP.appKeySecret];
    expect(workflow("revert", ...args, ...app).stdout).toBe(withApp("revert"));
  });
});

describe("refuses", () => {
  it.each<[string, string[], string]>([
    ["an unknown name", ["maps", "--cli", CLI], "one of merge, watch, revert"],
    ["an expression", ["merge", "--cli", "x ${{ github.token }}"], "cli: must not contain ${{"],
    ["a blank command", ["merge", "--cli", " "], "cli: must not be blank"],
    [
      "an install with lifecycle scripts on",
      ["merge", "--cli", CLI, "--install", "npm ci"],
      "install: must switch lifecycle scripts off",
    ],
    [
      "an app install outside of revert",
      ["watch", "--cli", CLI, "--app-install", "npm ci"],
      "app-install: only the workflow revert runs the app",
    ],
    ["half an App", ["merge", "--cli", CLI, "--app-id-var", "ID"], "app: needs both"],
    [
      "an App's name with an expression",
      ["merge", "--cli", CLI, "--app-id-var", "A }} x", "--app-key-secret", "KEY"],
      'app: "A }} x" is not the name of a variable or secret',
    ],
  ])("%s, with nothing on stdout", (_name, args, message) => {
    const { code, stdout, stderr } = workflow(...args);
    expect([code, stdout]).toEqual([1, ""]);
    expect(stderr).toContain(message);
  });
});
