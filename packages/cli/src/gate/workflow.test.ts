import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { GATE_GROUPS, gateGroupName, renderGateWorkflow } from "@aletha/core";
import { describe, expect, it } from "vitest";
import {
  JOBS,
  NAME_BRANCH,
  READERS,
  WRITERS,
  initScratchGit,
  runCli,
  usesLines,
  workflowReader,
} from "../testing/index.ts";
import type { JobId, Step } from "../testing/index.ts";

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
const { parse, job } = workflowReader(parseWorkflowYaml);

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
  it("runs on pull_request only, as the jobs judge and publish and the two of the evidence", () => {
    for (const text of BOTH) {
      const workflow = parse(text);
      expect(Object.keys(workflow)).toEqual(["name", "on", "permissions", "jobs"]);
      expect(workflow.name).toBe("aletha");
      expect(workflow.on).toEqual({ pull_request: null });
      expect(text).not.toContain("pull_request_target");
      expect(Object.keys(workflow.jobs)).toEqual(JOBS);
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

  it("writes minimal permissions at job level: read everywhere, one write in each job that reports", () => {
    for (const text of BOTH) {
      const workflow = parse(text);
      expect(workflow.permissions).toEqual({ contents: "read" });
      const writers = Object.entries(workflow.jobs).filter(([, { permissions }]) =>
        Object.values(permissions).some((level) => level !== "read"),
      );
      expect(writers.map(([id]) => id)).toEqual(WRITERS);
      expect(text.match(/^ *[a-z-]+: write$/gm)).toEqual([
        "      checks: write",
        "      pull-requests: write",
      ]);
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
      "step 1: Name the head branch in pr/",
      "step 5: Install pr/",
      "step 6: Gate, static phase",
    ]);
  });

  it("judges from base/ against ../pr with the pull request as data, and hands the results over", () => {
    const { steps } = job(WITHOUT_INSTALL, "judge");
    expect(steps).toHaveLength(6);
    const [pr, , base, node, gate, upload] = steps;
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
    expect(job(WITH_INSTALL, "judge").steps).toHaveLength(8);
    expect(job(WITH_INSTALL, "publish").steps).toHaveLength(5);
    expect(installs(job(WITH_INSTALL, "evidence").steps)).toEqual(["pr"]);
    expect(installs(job(WITH_INSTALL, "evidence-link").steps)).toEqual(["base"]);
    expect(job(WITH_INSTALL, "judge").steps[6]?.name).toBe("Gate, static phase");
    expect(WITHOUT_INSTALL).not.toContain("Install");
  });

  it("gives the token to the publishing and the linking step only, and no step a secret or an inline expression", () => {
    for (const text of BOTH) {
      const all = JOBS.flatMap((id) => job(text, id).steps);
      const holders = all.filter((step) =>
        Object.values(step.env ?? {})
          .join()
          .includes("token"),
      );
      expect(holders).toEqual(WRITERS.map((id) => job(text, id).steps.at(-1)));
      expect(holders[0]?.run).toContain(" gate publish ");
      expect(holders[1]?.run).toContain(" evidence comment ");
      for (const step of all) {
        expect(Object.keys(step.with ?? {})).not.toContain("token");
        expect(Object.keys(step.with ?? {})).not.toContain("github-token");
      }
      expect(text.split("github.token")).toHaveLength(3);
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
        "actions/checkout",
        "actions/setup-node",
        "actions/upload-artifact",
        "actions/checkout",
        "actions/setup-node",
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
      expect(Object.keys(parse(text).jobs)).toEqual(JOBS);
      const scripts = (id: JobId) =>
        job(text, id).steps.flatMap((step) => (step.run === undefined ? [] : [step.run]));
      expect(scripts("judge")).toEqual([
        NAME_BRANCH,
        command,
        command,
        `${command} gate run --phase static --root ../pr --results ${RESULTS}`,
      ]);
      expect(scripts("publish")).toEqual([
        command,
        `${command} gate publish --results ${RECEIVED} --sha "$HEAD_SHA"`,
      ]);
      expect(scripts("evidence-link")).toEqual([
        command,
        `${command} evidence comment --page-url "$PAGE_URL" --sha "$HEAD_SHA" --pr "$PR_NUMBER"`,
      ]);
      expect(scripts("evidence")).toHaveLength(4);
      expect(scripts("evidence")[2]).toContain(
        `\n${command.trim()} evidence rerun --check 2>&1 | `,
      );
      expect(scripts("evidence")[3]).toContain(`\n${command.trim()} evidence page > `);
      expect(job(text, "judge").steps).toHaveLength(8);
      expect(job(text, "publish").steps).toHaveLength(5);
    }
  });
});

/** Runs a step's script as the runner's `bash` does; the exit code and the output. */
function bash(script: string | undefined, cwd: string, env: Record<string, string>) {
  const args = ["--noprofile", "--norc", "-eo", "pipefail", "-c", script ?? "exit 99"];
  const { status, stdout, stderr } = spawnSync("bash", args, {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", ...env },
  });
  return { code: status, out: stdout + stderr };
}

/** Runs `action` with a fresh folder and removes it. */
function inFolder(action: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "aletha-gate-workflow-"));
  try {
    action(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("the head commit in pr/", () => {
  const REF = "${{ github.event.pull_request.head.ref }}";
  const ID = ["-c", "user.name=p", "-c", "user.email=p@example.invalid"];

  it("names the head branch before anything else runs, its name in env only", () => {
    for (const text of BOTH) {
      for (const id of READERS) {
        const [checkout, name] = job(text, id).steps;
        expect(checkout?.with).toMatchObject({ ref: HEAD, path: "pr", "fetch-depth": "0" });
        expect(name).toEqual({
          name: "Name the head branch in pr/",
          "working-directory": "pr",
          env: { HEAD_REF: REF, HEAD_SHA: HEAD },
          run: NAME_BRANCH,
        });
      }
      expect(text.split("head.ref }}")).toHaveLength(READERS.length + 1);
    }
  });

  it("names the head branch in git, whatever the name holds, and refuses a moved head", () => {
    inFolder((dir) => {
      const env = { PATH: process.env.PATH ?? "", GIT_CONFIG_GLOBAL: "/dev/null" };
      initScratchGit({ cwd: dir, env, quiet: true, branch: "main" });
      const git = (...args: string[]) =>
        spawnSync("git", [...ID, ...args], { cwd: dir, env, encoding: "utf8" }).stdout.trim();
      git("commit", "-q", "--allow-empty", "-m", "one");
      const one = git("rev-parse", "HEAD");
      git("commit", "-q", "--allow-empty", "-m", "two");
      git("checkout", "-q", "--detach");
      const sha = git("rev-parse", "HEAD");
      for (const ref of ["agent/7-count", "$(touch${IFS}pwned)", "a;touch${IFS}pwned", "main"]) {
        expect(bash(NAME_BRANCH, dir, { HEAD_REF: ref, HEAD_SHA: sha }).code).toBe(0);
        expect(git("symbolic-ref", "HEAD")).toBe(`refs/heads/${ref}`);
        expect(git("rev-parse", "HEAD")).toBe(sha);
      }
      expect(existsSync(join(dir, "pwned"))).toBe(false);
      expect(bash(NAME_BRANCH, dir, { HEAD_REF: "agent/8-x", HEAD_SHA: one }).code).not.toBe(0);
      expect(git("symbolic-ref", "HEAD")).toBe("refs/heads/main");
    });
  });
});

describe("the evidence jobs", () => {
  const steps = job(WITH_INSTALL, "evidence").steps;
  const named = (name: string) => steps.find((step) => step.name === name)?.run;

  /** The step `name` with a CLI that prints `line` and exits `exit`: its code, output and outputs. */
  function step(name: string, line: string, exit = 0, page = false) {
    let result = { code: null as number | null, out: "", outputs: "", files: [] as string[] };
    inFolder((dir) => {
      const cli = join(dir, "cli.sh");
      writeFileSync(cli, `echo first\necho '${line}'\nexit ${String(exit)}\n`);
      if (page) {
        mkdirSync(join(dir, ".aletha/.cache/evidence/7"), { recursive: true });
        writeFileSync(join(dir, ".aletha/.cache/evidence/7/evidence-7.html"), "<html>");
      }
      const temp = join(dir, "temp");
      mkdirSync(temp);
      const output = join(dir, "output");
      writeFileSync(output, "");
      const env = { RUNNER_TEMP: temp, GITHUB_OUTPUT: output, GITHUB_RUN_ATTEMPT: "2" };
      const ran = bash(named(name)?.replace(CLI, `bash ${cli}`), dir, env);
      const files = readdirSync(temp).filter((file) => file.endsWith(".html"));
      result = { ...ran, outputs: readFileSync(output, "utf8"), files };
    });
    return result;
  }

  it("the evidence jobs hold the token only where nothing of the pull request is", () => {
    for (const text of BOTH) {
      const evidence = job(text, "evidence");
      expect({ ...evidence, steps: [] }).toEqual({
        steps: [],
        name: "aletha/proofs",
        "runs-on": "ubuntu-latest",
        "timeout-minutes": "20",
        permissions: { contents: "read" },
        outputs: { "page-url": "${{ steps.upload.outputs.artifact-url }}" },
      });
      const link = job(text, "evidence-link");
      expect(link.permissions).toEqual({ contents: "read", "pull-requests": "write" });
      expect(link.needs).toBe("evidence");
      expect(pullRequestReaches(link.steps)).toEqual([]);
      expect(link.steps.at(-1)?.env).toEqual({
        GITHUB_TOKEN: "${{ github.token }}",
        HEAD_SHA: HEAD,
        PAGE_URL: "${{ needs.evidence.outputs.page-url }}",
        PR_NUMBER: "${{ github.event.pull_request.number }}",
      });
      expect(JSON.stringify(job(text, "evidence"))).not.toContain("token");
      for (const line of usesLines(text)) expect(line).toMatch(/@[0-9a-f]{40} # v/);
      // A job named like a published check run would report on it beside `gate publish`.
      const names = Object.values(parse(text).jobs).map(({ name }) => name);
      expect(names.filter((name) => GATE_GROUPS.map(gateGroupName).includes(name))).toEqual([]);
    }
  });

  it("the evidence jobs comment after red proofs, never on a fork's pull request or a cancel", () => {
    const condition = unwrap(job(WITH_INSTALL, "evidence-link").if ?? "");
    const link = (repo: string, cancelled: boolean) =>
      truthy(
        evaluate(
          condition,
          {
            github: {
              repository: "acme/x",
              event: { pull_request: { head: { repo: { full_name: repo } } } },
            },
          },
          { cancelled: () => cancelled },
        ),
      );
    expect([link("acme/x", false), link("fork/x", false), link("acme/x", true)]).toEqual([
      true,
      false,
      false,
    ]);
  });

  it("the evidence jobs are red unless every proof passed or there is no ticket", () => {
    const rerun = (line: string, exit = 0) => step("Run the proofs again", line, exit).code;
    expect(rerun("evidence: 3 proofs pass, 0 fail")).toBe(0);
    expect(rerun("evidence: not on a ticket branch (agent/<N>-…), nothing to re-run")).toBe(0);
    for (const line of ["evidence: 0 proofs pass, 0 fail", "evidence: 2 proofs pass, 1 fail", ""]) {
      expect(rerun(line)).not.toBe(0);
    }
    expect(rerun("evidence: 3 proofs pass, 0 fail", 1)).not.toBe(0);
  });

  it("the evidence jobs upload one page per attempt, and nothing without media", () => {
    const page = (line: string, exit = 0, there = false) =>
      step("Build the evidence page", line, exit, there);
    expect(page("page: .aletha/.cache/evidence/7/evidence-7.html", 0, true)).toMatchObject({
      code: 0,
      outputs: "name=evidence-7-2.html\n",
      files: ["evidence-7-2.html"],
    });
    const none = { code: 0, outputs: "", files: [] };
    expect(page("page: none (no run registered artifacts)")).toMatchObject(none);
    expect(page("evidence page: not on a ticket branch (agent/<N>-…); start", 1)).toMatchObject(
      none,
    );
    for (const [line, exit] of [
      ["page: ../../etc/passwd", 0],
      ["evidence page: too large", 1],
      ["page: none (no run registered artifacts)", 1],
    ] as const) {
      expect(page(line, exit).code).not.toBe(0);
    }
  });

  it("the evidence jobs install a browser in pr/ only with --browsers, which is refused as any input", () => {
    const browsers = "npx playwright install --with-deps --only-shell chromium";
    const shown = workflowCommand("--cli", CLI, "--browsers", browsers);
    expect(shown.stdout).toBe(renderGateWorkflow({ cli: CLI, browsers }));
    const installs = JOBS.flatMap((id) =>
      job(shown.stdout, id)
        .steps.filter((each) => each.run === browsers)
        .map((each) => [id, each]),
    );
    expect(installs).toEqual([
      ["evidence", expect.objectContaining({ "working-directory": "pr" })],
    ]);
    expect(workflowCommand("--cli", CLI, "--browsers", "x ${{ github.token }}")).toMatchObject({
      code: 1,
      stdout: "",
      stderr: expect.stringContaining("gate workflow: browsers: must not contain ${{") as string,
    });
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
