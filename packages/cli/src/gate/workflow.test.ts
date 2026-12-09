import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { renderGateWorkflow } from "@aletha/core";
import { describe, expect, it } from "vitest";
import { runCli } from "../testing/index.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const CLI = "node tools/vendor/aletha.mjs";
const INSTALL = "corepack enable && pnpm install --frozen-lockfile --ignore-scripts";
const RESULTS = '"$RUNNER_TEMP/aletha-gate.json"';
const RECEIVED = '"$RUNNER_TEMP/aletha-gate-results/aletha-gate.json"';
// Per attempt, so a re-run never takes the file an earlier attempt judged.
const ARTIFACT = "aletha-gate-results-${{ github.run_attempt }}";
const HEAD = "${{ github.event.pull_request.head.sha }}";
const BASE_CHECKOUT = {
  ref: "${{ github.event.repository.default_branch }}",
  path: "base",
  "persist-credentials": "false",
};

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
interface Job {
  name: string;
  needs?: string;
  if?: string;
  permissions: Record<string, string>;
  steps: Step[];
  [key: string]: unknown;
}
interface Workflow {
  name: string;
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: Record<string, Job>;
}

const parse = (text: string): Workflow => parseWorkflowYaml(text) as Workflow;

/** The job `id` of the rendering `text`; a rendering without it fails the test here. */
function job(text: string, id: "judge" | "publish"): Job {
  const found = parse(text).jobs[id];
  if (found === undefined) throw new Error(`the rendering has no job ${id}`);
  return found;
}

const WITH_INSTALL = renderGateWorkflow({ cli: CLI, install: INSTALL });
const WITHOUT_INSTALL = renderGateWorkflow({ cli: CLI });
const BOTH = [WITH_INSTALL, WITHOUT_INSTALL];

/** Whether a job or step with this `if` runs, as GitHub decides: without a status function, on success only. */
function runs(condition: string | undefined, status: "failure" | "cancelled"): boolean {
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

/** What in `steps` reaches the pull request's tree: its checkout, a step in `pr/`, a path into it. */
function pullRequestReaches(steps: Step[]): string[] {
  return steps.flatMap((step, index) => {
    const reaches =
      step.with?.ref?.includes("pull_request") === true ||
      step.with?.path === "pr" ||
      step["working-directory"] === "pr" ||
      /(?:^|[\s/"'=])pr(?:\/|\s|$)/.test(step.run ?? "");
    return reaches ? [`step ${String(index)}: ${step.name ?? step.uses ?? ""}`] : [];
  });
}

/** Runs `aletha gate workflow <args>` from sources; stdout and stderr apart. */
function workflowCommand(...args: string[]) {
  const result = runCli(["gate", "workflow", ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("the rendered workflow as data", () => {
  it("runs on pull_request only, as the two jobs judge and publish", () => {
    for (const text of BOTH) {
      const workflow = parse(text);
      expect(Object.keys(workflow)).toEqual(["name", "on", "permissions", "jobs"]);
      expect(workflow.name).toBe("aletha");
      expect(workflow.on).toEqual({ pull_request: null });
      expect(text).not.toContain("pull_request_target");
      expect(Object.keys(workflow.jobs)).toEqual(["judge", "publish"]);
      const { steps: judgeSteps, ...judge } = job(text, "judge");
      const { steps: publishSteps, ...publish } = job(text, "publish");
      expect(judgeSteps.length).toBeGreaterThan(0);
      expect(publishSteps.length).toBeGreaterThan(0);
      expect(judge).toEqual({
        name: "aletha/judge",
        "runs-on": "ubuntu-latest",
        "timeout-minutes": "10",
        permissions: { contents: "read" },
      });
      expect(publish).toEqual({
        name: "aletha/publish",
        needs: "judge",
        if: "${{ !cancelled() }}",
        "runs-on": "ubuntu-latest",
        "timeout-minutes": "10",
        permissions: { contents: "read", checks: "write" },
      });
    }
  });

  it("writes minimal permissions at job level: read everywhere, checks: write in publish only", () => {
    for (const text of BOTH) {
      const workflow = parse(text);
      expect(workflow.permissions).toEqual({ contents: "read" });
      const writers = Object.entries(workflow.jobs).filter(([, { permissions }]) =>
        Object.values(permissions).some((level) => level !== "read"),
      );
      expect(writers.map(([id]) => id)).toEqual(["publish"]);
      expect(text.match(/^ *[a-z-]+: write$/gm)).toEqual(["      checks: write"]);
    }
  });

  it("gives no job both a write permission and a checkout, install or path of the pull request", () => {
    for (const text of BOTH) {
      for (const { permissions, steps } of Object.values(parse(text).jobs)) {
        const writes = Object.values(permissions).some((level) => level !== "read");
        if (writes) expect(pullRequestReaches(steps)).toEqual([]);
      }
      expect(pullRequestReaches(job(text, "publish").steps)).toEqual([]);
      // The reader of this test does find the judge's reaches: it is no empty measure.
      expect(pullRequestReaches(job(text, "judge").steps).length).toBeGreaterThanOrEqual(2);
    }
    expect(pullRequestReaches(job(WITH_INSTALL, "judge").steps)).toEqual([
      "step 0: Check out the pull request into pr/",
      "step 4: Install pr/",
      "step 5: Gate, static phase",
    ]);
  });

  it("judges from base/ against ../pr with the pull request as data, and hands the results over", () => {
    const { steps } = job(WITHOUT_INSTALL, "judge");
    expect(steps).toHaveLength(5);
    const [pr, base, node, gate, upload] = steps;
    expect(pr?.with).toEqual({
      ref: HEAD,
      path: "pr",
      "fetch-depth": "0",
      "persist-credentials": "false",
    });
    expect(base?.with).toEqual(BASE_CHECKOUT);
    expect(node?.with).toEqual({ "node-version": "24" });
    expect(gate).toEqual({
      name: "Gate, static phase",
      "working-directory": "base",
      run: `${CLI} gate run --phase static --root ../pr --results ${RESULTS}`,
    });
    expect({ ...upload, uses: upload?.uses?.replace(/@.*$/, "") }).toEqual({
      name: "Hand the results to the publishing job",
      if: "${{ !cancelled() }}",
      uses: "actions/upload-artifact",
      with: {
        name: ARTIFACT,
        path: "${{ runner.temp }}/aletha-gate.json",
        overwrite: "true",
        "retention-days": "1",
      },
    });
  });

  it("publishes from the default branch's checkout and the downloaded results only", () => {
    const { steps } = job(WITHOUT_INSTALL, "publish");
    expect(steps).toHaveLength(4);
    const [base, node, download, publish] = steps;
    expect(base?.with).toEqual(BASE_CHECKOUT);
    expect(node?.with).toEqual({ "node-version": "24" });
    // A directory of its own: a forged artifact with more files cannot write beside the runner's
    // files in the temp directory of the job that holds the token.
    expect({ ...download, uses: download?.uses?.replace(/@.*$/, "") }).toEqual({
      name: "Take the results from the judging job",
      uses: "actions/download-artifact",
      with: { name: ARTIFACT, path: "${{ runner.temp }}/aletha-gate-results" },
    });
    expect(publish).toEqual({
      name: "Publish the check runs",
      "working-directory": "base",
      env: { GITHUB_TOKEN: "${{ github.token }}", HEAD_SHA: HEAD },
      run: `${CLI} gate publish --results ${RECEIVED} --sha "$HEAD_SHA"`,
    });
  });

  it("installs base/ and pr/ in judge and base/ alone in publish with install, nothing without", () => {
    const installs = (steps: Step[]) =>
      steps.flatMap((step) => (step.run === INSTALL ? [step["working-directory"]] : []));
    expect(installs(job(WITH_INSTALL, "judge").steps)).toEqual(["base", "pr"]);
    expect(installs(job(WITH_INSTALL, "publish").steps)).toEqual(["base"]);
    expect(job(WITH_INSTALL, "judge").steps).toHaveLength(7);
    expect(job(WITH_INSTALL, "publish").steps).toHaveLength(5);
    expect(job(WITH_INSTALL, "judge").steps[5]?.name).toBe("Gate, static phase");
    expect(WITHOUT_INSTALL).not.toContain("Install");
  });

  it("gives the token to the publishing step only, and no step a secret or an inline expression", () => {
    for (const text of BOTH) {
      const all = [...job(text, "judge").steps, ...job(text, "publish").steps];
      const last = all.at(-1);
      expect(last?.run).toContain(" gate publish ");
      for (const step of all.slice(0, -1)) {
        expect(step.env).toBeUndefined();
        expect(Object.keys(step.with ?? {})).not.toContain("token");
        expect(Object.keys(step.with ?? {})).not.toContain("github-token");
      }
      expect(text.split("github.token")).toHaveLength(2);
      expect(text).not.toContain("secrets");
      for (const step of all) expect(step.run ?? "").not.toContain("${{");
    }
  });

  it("hands over and publishes after a red gate and not after a cancel; the other steps only on success", () => {
    for (const text of BOTH) {
      const judge = job(text, "judge");
      const publish = job(text, "publish");
      expect(judge.if).toBeUndefined();
      expect(runs(publish.if, "failure")).toBe(true);
      expect(runs(publish.if, "cancelled")).toBe(false);
      const upload = judge.steps.at(-1);
      expect(runs(upload?.if, "failure")).toBe(true);
      expect(runs(upload?.if, "cancelled")).toBe(false);
      // A failed download (no results file: the gate was refused) must stop the publishing.
      for (const step of [...judge.steps.slice(0, -1), ...publish.steps]) {
        expect(step.if).toBeUndefined();
        expect(runs(step.if, "failure")).toBe(false);
      }
    }
  });

  it("passes the actions-pinned grammar with pins this repository's workflows use", () => {
    const directory = join(REPO_ROOT, ".github/workflows");
    const own = new Set(
      readdirSync(directory).flatMap((file) =>
        usesLines(readFileSync(join(directory, file), "utf8")),
      ),
    );
    for (const text of BOTH) {
      expect(workflowProblems("aletha.yml", text)).toEqual([]);
      const uses = usesLines(text);
      expect(uses.map((line) => line.replace(/@.*$/, ""))).toEqual([
        "actions/checkout",
        "actions/checkout",
        "actions/setup-node",
        "actions/upload-artifact",
        "actions/checkout",
        "actions/setup-node",
        "actions/download-artifact",
      ]);
      for (const line of uses) {
        expect(line).toMatch(/^[a-z-]+\/[a-z-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
        // No workflow of this repository downloads an artifact; its pin is checked by form only.
        if (!line.startsWith("actions/download-artifact@")) expect(own.has(line)).toBe(true);
      }
    }
    for (const action of ["setup-node", "upload-artifact", "download-artifact"]) {
      const moved = WITHOUT_INSTALL.replace(
        new RegExp(`actions/${action}@[0-9a-f]{40}`),
        `actions/${action}@v7`,
      );
      expect(workflowProblems("aletha.yml", moved)).toHaveLength(1);
    }
  });

  it("stays valid and unchanged in meaning for commands YAML would read differently", () => {
    const starts = ["-", "[", "{", "&", "*", "!", "|", ">", "%", "@", "`", "'", '"', "#", "?", "2"];
    const commands = [
      ...starts.map((start) => `${start}x it's "a" b --ignore-scripts`),
      "echo a: b --ignore-scripts # c",
      "echo a: b --ignore-scripts",
      "npm ci --ignore-scripts # c",
      "npm ci --ignore-scripts x:",
      "--ignore-scripts make install:",
      "npm ci --ignore-scripts ",
      " npm ci --ignore-scripts",
      "--ignore-scripts",
    ];
    for (const command of commands) {
      const text = renderGateWorkflow({ cli: command, install: command });
      expect(workflowProblems("aletha.yml", text)).toEqual([]);
      expect(Object.keys(parse(text))).toEqual(["name", "on", "permissions", "jobs"]);
      expect(Object.keys(parse(text).jobs)).toEqual(["judge", "publish"]);
      const scripts = (id: "judge" | "publish") =>
        job(text, id).steps.flatMap((step) => (step.run === undefined ? [] : [step.run]));
      expect(scripts("judge")).toEqual([
        command,
        command,
        `${command} gate run --phase static --root ../pr --results ${RESULTS}`,
      ]);
      expect(scripts("publish")).toEqual([
        command,
        `${command} gate publish --results ${RECEIVED} --sha "$HEAD_SHA"`,
      ]);
      expect(job(text, "judge").steps).toHaveLength(7);
      expect(job(text, "publish").steps).toHaveLength(5);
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
    expect(workflowCommand("--cli", CLI, "--install", "pnpm install --frozen-lockfile")).toEqual({
      code: 1,
      stdout: "",
      stderr:
        "gate workflow: install: must switch lifecycle scripts off (--ignore-scripts, or --mode=skip-build for Yarn 2+): the judging job runs it in the pull request's tree\n",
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

  it("--root takes the build tools and names of a directory: a Go root gets its toolchain", () => {
    expect(workflowCommand("--cli", CLI, "--root", "fixtures/gate-workflow/go")).toEqual({
      code: 0,
      stdout: renderGateWorkflow({ cli: CLI, buildTools: ["go"], rootEntries: ["go.mod"] }),
      stderr: "",
    });
    // Maven (beside npm) and Gradle get the JDK, from `.java-version` when the root has one;
    // Cargo gets its toolchain, and a locked fetch only with `Cargo.lock`; uv gets uv and a locked
    // sync; pip gets Python from `.python-version` and installs `requirements.txt`; Composer gets
    // PHP, from `.php-version`, and its install with `composer.lock`.
    const tooled: [string, string, string[]][] = [
      ["init/detect/mixed", "maven", ["pom.xml"]],
      ["gate-workflow/gradle", "gradle", [".java-version", "build.gradle.kts"]],
      ["init/detect/cargo", "cargo", ["Cargo.toml"]],
      ["gate-workflow/cargo", "cargo", ["Cargo.lock", "Cargo.toml", "rust-toolchain.toml"]],
      ["gate-workflow/uv", "uv", [".python-version", "pyproject.toml", "uv.lock"]],
      ["gate-workflow/pip", "pip", [".python-version", "requirements.txt"]],
      ["gate-workflow/composer", "composer", [".php-version", "composer.json", "composer.lock"]],
    ];
    for (const [root, tool, rootEntries] of tooled) {
      expect(workflowCommand("--cli", CLI, "--root", `fixtures/${root}`)).toEqual({
        code: 0,
        stdout: renderGateWorkflow({ cli: CLI, buildTools: [tool], rootEntries }),
        stderr: "",
      });
    }
    // No build tool: the file of no build tools.
    for (const root of ["harnesses", "no-manifest"]) {
      const result = workflowCommand("--cli", CLI, "--root", `fixtures/init/detect/${root}`);
      expect(result).toEqual({ code: 0, stdout: WITHOUT_INSTALL, stderr: "" });
    }
  });

  it("--root with package.json lists rival Python lockfiles as the detection does: neither gets a toolchain, Go still does", () => {
    const root = mkdtempSync(join(tmpdir(), "aletha-gate-workflow-"));
    try {
      for (const name of ["package.json", "pyproject.toml", "uv.lock", "poetry.lock", "go.mod"]) {
        writeFileSync(join(root, name), "");
      }
      // The stale lockfile's install would fail the judge before the gate, as `init` leaves both
      // gate rows out.
      expect(workflowCommand("--cli", CLI, "--root", root)).toEqual({
        code: 0,
        stdout: renderGateWorkflow({ cli: CLI, buildTools: ["go"], rootEntries: ["go.mod"] }),
        stderr: "",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("--root refuses what is not a directory and the build tools the detection refuses", () => {
    for (const root of ["fixtures/gate-workflow/missing", "fixtures/gate-workflow/go/go.mod"]) {
      expect(workflowCommand("--cli", CLI, "--root", root)).toEqual({
        code: 1,
        stdout: "",
        stderr: `gate workflow: --root: ${root} is not a directory\n`,
      });
    }
    expect(
      workflowCommand("--cli", CLI, "--root", "fixtures/init/detect/two-python-locks"),
    ).toEqual({
      code: 1,
      stdout: "",
      stderr:
        "gate workflow: uv.lock (uv) and poetry.lock (poetry) are lockfiles of 2 package managers next to pyproject.toml: delete the stale one\n",
    });
  });
});

describe("the rendered workflow with every toolchain row", () => {
  const EVERY = ["maven", "gradle", "cargo", "uv", "poetry", "pip", "composer", "go"];
  const rootEntries = ["go.mod", "Cargo.lock", "requirements.txt", "composer.lock"];
  const TOOLED = [INSTALL, undefined].map((install) =>
    renderGateWorkflow({ cli: CLI, install, buildTools: EVERY, rootEntries }),
  );
  // The parser drops the tag comment: the comments are read from the lines (`usesLines`).
  const NODE_ONLY = new Set(
    (["judge", "publish"] as const).flatMap((id) =>
      job(WITH_INSTALL, id).steps.flatMap((step) => step.uses ?? []),
    ),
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
      const pins = usesLines(text).filter((line) => !plain.has(line));
      expect(pins).toHaveLength(setups.length);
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
      expect(job(text, "publish")).toEqual(job(BOTH[index] ?? "", "publish"));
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
      for (const step of steps.filter((each) => !php.includes(each) && !gate.includes(each))) {
        expect(step.env).toBeUndefined();
        expect(Object.keys(step.with ?? {})).not.toContain("token");
        expect(Object.keys(step.with ?? {})).not.toContain("github-token");
      }
      expect(text.split("github.token")).toHaveLength(2);
      expect(text).not.toContain("COMPOSER_TOKEN");
      expect(text).not.toContain("secrets");
    }
  });
});
