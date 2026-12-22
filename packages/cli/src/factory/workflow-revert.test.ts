import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { renderFactoryWorkflow } from "@aletha/core";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const stage0 = (path: string): Promise<unknown> =>
  import(pathToFileURL(join(REPO_ROOT, path)).href);
const { parseWorkflowYaml } = (await stage0("tools/ci/workflow-yaml.mjs")) as {
  parseWorkflowYaml: (text: string) => unknown;
};

interface Job {
  readonly steps: {
    readonly name?: string;
    readonly uses?: string;
    readonly env?: Record<string, string>;
    readonly with?: Record<string, string>;
    readonly run?: string;
  }[];
  readonly permissions: Record<string, string>;
  readonly [key: string]: unknown;
}

const CLI = "npx aletha";
const APP_INSTALL = "npm ci && npx playwright install --with-deps chromium";
const options = { cli: CLI, install: "npm ci --ignore-scripts", appInstall: APP_INSTALL };
const PLAIN = renderFactoryWorkflow("revert", options);
const WITH_APP = renderFactoryWorkflow("revert", {
  ...options,
  appIdVar: "APP_ID",
  appKeySecret: "APP_KEY",
});

function jobs(text: string): { check: Job; act: Job; on: Record<string, unknown> } {
  const { on, jobs: found } = parseWorkflowYaml(text) as {
    on: Record<string, unknown>;
    jobs: Record<string, Job>;
  };
  const { check, act, ...more } = found;
  if (check === undefined || act === undefined) throw new Error("a job is missing");
  expect(more).toEqual({});
  return { check, act, on };
}
/** The text of one job, comments included. */
const textOf = (text: string, name: "check" | "act") =>
  name === "act"
    ? text.slice(text.indexOf("\n  act:\n"))
    : text.slice(0, text.indexOf("\n  act:\n"));
const runs = ({ steps }: Job) => steps.flatMap(({ run }) => run ?? []);

describe("post-merge workflow as data", () => {
  it("runs on a push, and by dispatch from the merge run", () => {
    expect(Object.keys(jobs(PLAIN).on)).toEqual(["push", "workflow_dispatch"]);
  });

  it("the job that runs the app has no write permission, no secret and no token in a step", () => {
    for (const text of [PLAIN, WITH_APP]) {
      const { check } = jobs(text);
      expect(check.permissions).toEqual({ contents: "read" });
      expect(textOf(text, "check")).not.toMatch(/secrets\.|github\.token|app-token|: *write\b/);
      expect(check.steps.every(({ env }) => env === undefined)).toBe(true);
      expect(check.steps[0]?.with).toEqual({
        ref: "${{ github.sha }}",
        "fetch-depth": "0",
        "persist-credentials": "false",
      });
      expect(runs(check)).toEqual([
        APP_INSTALL,
        `${CLI} factory smoke --results "$RUNNER_TEMP/aletha-smoke.json"`,
      ]);
      expect(check["timeout-minutes"]).toBe("6");
    }
  });

  it("the job that writes checks out the default branch only and never installs or runs the app", () => {
    for (const text of [PLAIN, WITH_APP]) {
      const { act } = jobs(text);
      const checkouts = act.steps.filter(({ uses }) => uses?.startsWith("actions/checkout@"));
      expect(checkouts.map((step) => step.with?.ref)).toEqual([
        "${{ github.event.repository.default_branch }}",
      ]);
      expect(runs(act).slice(0, -1)).toEqual([options.install]);
      expect(runs(act).at(-1)).toMatch(
        /^npx aletha factory revert --commit "\$GITHUB_SHA" --results "\$RUNNER_TEMP\/aletha-smoke\/aletha-smoke\.json"/,
      );
      expect(act.steps.filter(({ env }) => env !== undefined)).toEqual([act.steps.at(-1)]);
    }
  });

  it("acts one after the other, drops no waiting run, and also when there is no file", () => {
    const { act } = jobs(PLAIN);
    expect(act.concurrency).toEqual({
      group: "aletha-factory-revert",
      "cancel-in-progress": "false",
      queue: "max",
    });
    expect([act.needs, act.if]).toEqual([
      "check",
      "${{ !cancelled() && needs.check.result != 'skipped' }}",
    ]);
    const take = act.steps.find(({ name }) => name === "Take the results");
    expect(take).toMatchObject({ "continue-on-error": "true" });
  });

  it("with GITHUB_TOKEN the command knows that its pull request starts no checks", () => {
    expect(runs(jobs(PLAIN).act).at(-1)).toMatch(/ --workflow-token$/);
    expect(runs(jobs(WITH_APP).act).at(-1)).not.toContain("--workflow-token");
    expect(jobs(WITH_APP).act.permissions).toEqual({ contents: "read" });
    expect(jobs(PLAIN).act.permissions).toEqual({
      contents: "write",
      "pull-requests": "write",
      checks: "read",
      statuses: "write",
      issues: "write",
    });
  });
});
