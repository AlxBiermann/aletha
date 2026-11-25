import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { renderGateWorkflow } from "@aletha/core";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = resolve(import.meta.dirname, "../bin.ts");
const CLI = "node tools/vendor/aletha.mjs";
const INSTALL = "corepack enable && pnpm install --frozen-lockfile --ignore-scripts";
const RESULTS = '"$RUNNER_TEMP/aletha-gate.json"';
const HEAD = "${{ github.event.pull_request.head.sha }}";

// Stage 0's workflow readers, loaded by URL as `run-builtin.test.ts` loads Stage 0's gate: the
// product proves its file with the readers this repository proves its own workflows with.
const stage0 = (path: string): Promise<unknown> =>
  import(pathToFileURL(join(REPO_ROOT, path)).href);
const { parseWorkflowYaml } = (await stage0("tools/ci/workflow-yaml.mjs")) as {
  parseWorkflowYaml: (text: string) => unknown;
};
const { evaluate, truthy, unwrap } = (await stage0("tools/ci/workflow-expr.mjs")) as {
  evaluate: (source: string, context: object, functions: Record<string, () => boolean>) => unknown;
  truthy: (value: unknown) => boolean;
  unwrap: (value: string) => string;
};
const { workflowProblems } = (await stage0("tools/gate/checks/actions-pinned.mjs")) as {
  workflowProblems: (path: string, text: string) => string[];
};

interface Step {
  name?: string;
  uses?: string;
  with?: Record<string, string>;
  if?: string;
  "working-directory"?: string;
  env?: Record<string, string>;
  run?: string;
}
interface Workflow {
  name: string;
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: Record<string, Record<string, unknown> & { steps: Step[] }>;
}

const parse = (text: string): Workflow => parseWorkflowYaml(text) as Workflow;
const stepsOf = (workflow: Workflow): Step[] => workflow.jobs["aletha-gate"]?.steps ?? [];
const WITH_INSTALL = renderGateWorkflow({ cli: CLI, install: INSTALL });
const WITHOUT_INSTALL = renderGateWorkflow({ cli: CLI });
const BOTH = [WITH_INSTALL, WITHOUT_INSTALL];

/** Whether a step with this `if` runs, as GitHub decides: without a status function, on success only. */
function stepRuns(condition: string | undefined, status: "failure" | "cancelled"): boolean {
  const source = condition === undefined ? "success()" : unwrap(condition);
  return truthy(
    evaluate(
      source,
      {},
      {
        success: () => false,
        failure: () => status === "failure",
        cancelled: () => status === "cancelled",
        always: () => true,
      },
    ),
  );
}

/** The `uses:` values of `text` with their trailing tag comment, as written. */
const usesLines = (text: string): string[] =>
  text.split("\n").flatMap((line) => {
    const match = /^\s*(?:- )?uses: (.+)$/.exec(line);
    return match?.[1] === undefined ? [] : [match[1]];
  });

/** Runs `aletha gate workflow <args>` from sources; stdout and stderr apart. */
function workflowCommand(...args: string[]) {
  const result = spawnSync(process.execPath, [BIN, "gate", "workflow", ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
    encoding: "utf8",
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("the rendered workflow as data", () => {
  it("runs on pull_request only, as one job with read contents and write checks", () => {
    for (const text of BOTH) {
      const workflow = parse(text);
      expect(Object.keys(workflow)).toEqual(["name", "on", "permissions", "jobs"]);
      expect(workflow.name).toBe("aletha");
      expect(workflow.on).toEqual({ pull_request: null });
      expect(text).not.toContain("pull_request_target");
      expect(workflow.permissions).toEqual({ contents: "read" });
      expect(Object.keys(workflow.jobs)).toEqual(["aletha-gate"]);
      const { steps, ...job } = workflow.jobs["aletha-gate"] ?? { steps: [] };
      expect(steps.length).toBeGreaterThan(0);
      expect(job).toEqual({
        name: "aletha/gate",
        "runs-on": "ubuntu-latest",
        "timeout-minutes": "10",
        permissions: { contents: "read", checks: "write" },
      });
    }
  });

  it("checks out the pull request as data and the default branch as judge, without credentials", () => {
    for (const text of BOTH) {
      const [pr, base, node] = stepsOf(parse(text));
      expect(pr?.with).toEqual({
        ref: HEAD,
        path: "pr",
        "fetch-depth": "0",
        "persist-credentials": "false",
      });
      expect(base?.with).toEqual({
        ref: "${{ github.event.repository.default_branch }}",
        path: "base",
        "persist-credentials": "false",
      });
      expect(node?.with).toEqual({ "node-version": "24" });
    }
  });

  it("judges from base/ against ../pr and publishes from base/, in separate steps", () => {
    const steps = stepsOf(parse(WITHOUT_INSTALL));
    expect(steps).toHaveLength(5);
    expect(steps[3]).toEqual({
      name: "Gate, static phase",
      "working-directory": "base",
      run: `${CLI} gate run --phase static --root ../pr --results ${RESULTS}`,
    });
    expect(steps[4]).toEqual({
      name: "Publish the check runs",
      if: "${{ !cancelled() }}",
      "working-directory": "base",
      env: { GITHUB_TOKEN: "${{ github.token }}", HEAD_SHA: HEAD },
      run: `${CLI} gate publish --results ${RESULTS} --sha "$HEAD_SHA"`,
    });
  });

  it("installs base/ then pr/ before the gate with install, and nothing without it", () => {
    const steps = stepsOf(parse(WITH_INSTALL));
    expect(steps).toHaveLength(7);
    expect(steps.slice(3, 5)).toEqual([
      { name: "Install base/", "working-directory": "base", run: INSTALL },
      { name: "Install pr/", "working-directory": "pr", run: INSTALL },
    ]);
    expect(steps[5]?.name).toBe("Gate, static phase");
    expect(stepsOf(parse(WITHOUT_INSTALL)).some((step) => step.run === INSTALL)).toBe(false);
  });

  it("gives the token to the publishing step only, and no step a secret or an inline expression", () => {
    for (const text of BOTH) {
      const steps = stepsOf(parse(text));
      const last = steps.at(-1);
      expect(last?.run).toContain(" gate publish ");
      for (const step of steps.slice(0, -1)) {
        expect(step.env).toBeUndefined();
        expect(Object.keys(step.with ?? {})).not.toContain("token");
        expect(step["working-directory"] === "pr" && step.run !== INSTALL).toBe(false);
      }
      expect(text.split("github.token")).toHaveLength(2);
      expect(text).not.toContain("secrets");
      for (const step of steps) expect(step.run ?? "").not.toContain("${{");
    }
  });

  it("runs the publishing step after a failed step and not after a cancel; the others only on success", () => {
    for (const text of BOTH) {
      const steps = stepsOf(parse(text));
      const last = steps.at(-1);
      expect(stepRuns(last?.if, "failure")).toBe(true);
      expect(stepRuns(last?.if, "cancelled")).toBe(false);
      for (const step of steps.slice(0, -1)) {
        expect(step.if).toBeUndefined();
        expect(stepRuns(step.if, "failure")).toBe(false);
      }
    }
  });

  it("passes the actions-pinned grammar with the pins of this repository's gate.yml", () => {
    const own = new Set(
      usesLines(readFileSync(join(REPO_ROOT, ".github/workflows/gate.yml"), "utf8")),
    );
    for (const text of BOTH) {
      expect(workflowProblems("aletha.yml", text)).toEqual([]);
      const uses = usesLines(text);
      expect(uses.map((line) => line.replace(/@.*$/, ""))).toEqual([
        "actions/checkout",
        "actions/checkout",
        "actions/setup-node",
      ]);
      for (const line of uses) {
        expect(line).toMatch(/^[a-z-]+\/[a-z-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
        expect(own.has(line)).toBe(true);
      }
    }
    const moved = WITHOUT_INSTALL.replace(
      /actions\/setup-node@[0-9a-f]{40}/,
      "actions/setup-node@v7",
    );
    expect(workflowProblems("aletha.yml", moved)).toHaveLength(1);
  });

  it("stays valid and unchanged in meaning for commands YAML would read differently", () => {
    const starts = ["-", "[", "{", "&", "*", "!", "|", ">", "%", "@", "`", "'", '"', "#", "?", "2"];
    const commands = [
      ...starts.map((start) => `${start}x it's "a" b`),
      "echo a: b # c",
      "make install:",
      "npm ci ",
      " npm ci",
      "null",
      "~",
    ];
    for (const command of commands) {
      const text = renderGateWorkflow({ cli: command, install: command });
      expect(workflowProblems("aletha.yml", text)).toEqual([]);
      const workflow = parse(text);
      expect(Object.keys(workflow)).toEqual(["name", "on", "permissions", "jobs"]);
      const steps = stepsOf(workflow);
      expect(steps).toHaveLength(7);
      expect(steps.map((step) => step.run).filter((run) => run !== undefined)).toEqual([
        command,
        command,
        `${command} gate run --phase static --root ../pr --results ${RESULTS}`,
        `${command} gate publish --results ${RESULTS} --sha "$HEAD_SHA"`,
      ]);
      for (const step of steps) expect(step.run ?? "").not.toContain("${{");
    }
  });
});

describe("aletha gate workflow", () => {
  it("prints exactly the rendering on stdout", () => {
    expect(workflowCommand("--cli", CLI, "--install", INSTALL)).toEqual({
      code: 0,
      stdout: WITH_INSTALL,
      stderr: "",
    });
    expect(workflowCommand("--cli", CLI).stdout).toBe(WITHOUT_INSTALL);
  });

  it("refuses an input the renderer refuses, on stderr with nothing on stdout", () => {
    expect(workflowCommand("--cli", "node x.mjs ${{ github.token }}", "--install", " ")).toEqual({
      code: 1,
      stdout: "",
      stderr:
        "gate workflow: cli: must not contain ${{ (Actions would evaluate it inside the script)\n" +
        "gate workflow: install: must not be blank\n",
    });
    expect(workflowCommand("--cli", "")).toEqual({
      code: 1,
      stdout: "",
      stderr: "gate workflow: cli: must not be blank\n",
    });
  });

  it("has no default for --cli and knows no other option", () => {
    const missing = workflowCommand("--install", INSTALL);
    expect(missing.code).toBe(1);
    expect(missing.stdout).toBe("");
    expect(missing.stderr).toContain("required option '--cli <command line>' not specified");
    const unknown = workflowCommand("--cli", CLI, "--runner", "macos-latest");
    expect(unknown.code).toBe(1);
    expect(unknown.stdout).toBe("");
    expect(unknown.stderr).toContain("unknown option '--runner'");
  });
});
