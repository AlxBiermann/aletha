import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { renderGateWorkflow } from "@aletha/core";
import { describe, expect, it } from "vitest";
import { JOBS, NAME_BRANCH, WRITERS, usesLines, workflowReader } from "../testing/index.ts";
import type { Step } from "../testing/index.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const CLI = "node tools/vendor/aletha.mjs";
const INSTALL = "corepack enable && pnpm install --frozen-lockfile --ignore-scripts";
// Stage 0's workflow readers, loaded by URL as `run-builtin.test.ts` loads Stage 0's gate: the
// product proves its file with the readers this repository proves its own workflows with.
const stage0 = (path: string): Promise<unknown> =>
  import(pathToFileURL(join(REPO_ROOT, path)).href);
const { parseWorkflowYaml } = (await stage0("tools/ci/workflow-yaml.mjs")) as {
  parseWorkflowYaml: (text: string) => unknown;
};
const { workflowProblems } = (await stage0("tools/gate/checks/actions-pinned.mjs")) as {
  workflowProblems: (path: string, text: string) => string[];
};
const { parse, job } = workflowReader(parseWorkflowYaml);

const WITH_INSTALL = renderGateWorkflow({ cli: CLI, install: INSTALL });
const BOTH = [WITH_INSTALL, renderGateWorkflow({ cli: CLI })];

describe("the rendered workflow with every toolchain row", () => {
  const EVERY = ["maven", "gradle", "cargo", "uv", "poetry", "pip", "composer", "go"];
  const rootEntries = ["go.mod", "Cargo.lock", "requirements.txt", "composer.lock"];
  const TOOLED = [INSTALL, undefined].map((install) =>
    renderGateWorkflow({ cli: CLI, install, buildTools: EVERY, rootEntries }),
  );
  // The parser drops the tag comment: the comments are read from the lines (`usesLines`).
  const NODE_ONLY = new Set(
    JOBS.flatMap((id) => job(WITH_INSTALL, id).steps.flatMap((step) => step.uses ?? [])),
  );
  /** The toolchain steps of `steps`: a setup action no plain rendering has, an install per tool. */
  const toolchainSteps = (steps: Step[]) =>
    steps.filter(
      (step) =>
        (step.uses !== undefined && !NODE_ONLY.has(step.uses)) ||
        step.name?.startsWith("Install pr/ (") === true,
    );

  // The cache inputs each setup action gets: setup-go and setup-rust-toolchain cache by default
  // (the latter through `Swatinem/rust-cache`, run only when `cache` is `true`), and setup-uv on
  // GitHub-hosted runners (`enable-cache: auto`), so it is turned off; setup-java and setup-python
  // cache only when `cache` names a build tool (`false` would be refused as one); setup-php has
  // no cache input.
  const CACHE_INPUTS: Record<string, Record<string, string>> = {
    "actions/setup-java": {},
    "actions-rust-lang/setup-rust-toolchain": { cache: "false" },
    "astral-sh/setup-uv": { "enable-cache": "false" },
    "actions/setup-python": {},
    "shivammathur/setup-php": {},
    "actions/setup-go": { cache: "false" },
  };

  it("passes the actions-pinned grammar, each toolchain pin with its tag comment, every cache off", () => {
    for (const text of TOOLED) {
      expect(workflowProblems("aletha.yml", text)).toEqual([]);
      const setups = toolchainSteps(job(text, "judge").steps).filter((step) => step.uses);
      const actions = setups.map((step) => step.uses?.replace(/@.*$/, "") ?? "");
      expect(actions).toEqual(Object.keys(CACHE_INPUTS));
      const plain = new Set(usesLines(WITH_INSTALL));
      const pins = new Set(usesLines(text).filter((line) => !plain.has(line)));
      expect(pins.size).toBe(setups.length);
      for (const line of pins) {
        // setup-php tags its releases without `v` (`2.40.0`).
        expect(line).toMatch(/^[a-z-]+\/[a-z-]+@[0-9a-f]{40} # v?\d+\.\d+\.\d+$/);
      }
      for (const [index, { with: inputs = {} }] of setups.entries()) {
        const caches = Object.entries(inputs).filter(([key]) => key.includes("cache"));
        expect(Object.fromEntries(caches)).toEqual(CACHE_INPUTS[actions[index] ?? ""]);
      }
      for (const action of actions) {
        const moved = text.replace(new RegExp(`${action}@[0-9a-f]{40}`), `${action}@v6`);
        expect(workflowProblems("aletha.yml", moved)).toHaveLength(1);
      }
    }
  });

  it("puts no toolchain step in a job with a write permission, and none in publish", () => {
    for (const [index, text] of TOOLED.entries()) {
      for (const { permissions, steps } of Object.values(parse(text).jobs)) {
        const writes = Object.values(permissions).some((level) => level !== "read");
        if (writes) expect(toolchainSteps(steps)).toEqual([]);
      }
      for (const id of WRITERS) expect(job(text, id)).toEqual(job(BOTH[index] ?? "", id));
      expect(toolchainSteps(job(text, "evidence").steps)).toEqual(
        toolchainSteps(job(text, "judge").steps),
      );
      expect(
        toolchainSteps(job(text, "judge").steps).map((step) => step.name ?? step.uses),
      ).toEqual([
        "actions/setup-java@d1374f8ac74474200d16ef8ecee22c7ae7a51880",
        "actions-rust-lang/setup-rust-toolchain@a188e68d0fd2bd36ad51dccb2b07ba6e75105f30",
        "astral-sh/setup-uv@36300bab3f61b84e19f32b6bd26b7897f3c7e951",
        "actions/setup-python@6d4fd22b20465ccc0f7354476588e8df7c9ca0e0",
        "shivammathur/setup-php@eb7c497e18156a6bbabfef1d3a82760b9eda3962",
        "actions/setup-go@d8cbb8045d7f43706b9177cceb36c1f91a6644d5",
        // With their lockfiles cargo, uv, poetry and composer install, pip with requirements.txt;
        // Go never does (it would write go.sum).
        "Install pr/ (cargo)",
        "Install pr/ (uv)",
        "Install pr/ (poetry)",
        "Install pr/ (pip)",
        "Install pr/ (composer)",
      ]);
      for (const step of job(text, "judge").steps) {
        expect(step.run ?? "").not.toContain("${{");
      }
    }
  });

  it("hands no toolchain step a token: setup-php gets an empty github-token and COMPOSER_PROJECT_DIR as its only env, the gate step where uv and Poetry installed", () => {
    for (const text of TOOLED) {
      const steps = job(text, "judge").steps;
      const php = steps.filter((step) => step.uses?.startsWith("shivammathur/setup-php@"));
      expect(php).toHaveLength(1);
      // Its default `github-token` is the job's token, which it writes into
      // `~/.composer/auth.json` for every later step; an empty input keeps the token out.
      expect(php[0]?.with).toEqual({ coverage: "none", "github-token": "" });
      expect(php[0]?.env).toEqual({ COMPOSER_PROJECT_DIR: "pr" });
      // The gate step learns where the uv and Poetry installs put their environments, no more.
      const gate = steps.filter((step) => step.name === "Gate, static phase");
      expect(gate).toHaveLength(1);
      expect(gate[0]?.env).toEqual({
        UV_PROJECT_ENVIRONMENT: "${{ runner.temp }}/aletha-uv-venv",
        POETRY_VIRTUALENVS_CREATE: "true",
        POETRY_VIRTUALENVS_IN_PROJECT: "false",
        POETRY_VIRTUALENVS_PATH: "${{ runner.temp }}/aletha-poetry-venvs",
      });
      const proofs = job(text, "evidence").steps.find(
        ({ name }) => name === "Run the proofs again",
      );
      expect(proofs?.env).toEqual(gate[0]?.env);
      const named = [...php, ...gate, ...steps.filter((step) => step.run === NAME_BRANCH)];
      for (const step of steps.filter((each) => !named.includes(each))) {
        expect(step.env).toBeUndefined();
        expect(Object.keys(step.with ?? {})).not.toContain("token");
        expect(Object.keys(step.with ?? {})).not.toContain("github-token");
      }
      expect(text.split("github.token")).toHaveLength(3);
      expect(text).not.toContain("COMPOSER_TOKEN");
      expect(text).not.toContain("secrets");
    }
  });
});
