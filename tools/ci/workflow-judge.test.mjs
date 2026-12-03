// The judging job `gate` of .github/workflows/gate.yml (#387): both gate steps run the default
// branch's launcher (base/tools/gate/launch.mjs), which runs base/'s vendored bundle over base/'s
// .aletha/gate.json, so neither the PR's rows nor its launcher, bundle or Stage 0 scripts judge
// it; no bootstrap step lets the PR's own tools/ judge (#77); and each gate step fails closed on
// its last line. Read as data (workflow-yaml.mjs), and each step's script run by bash against a
// stub launcher; every check below also runs against a mutated copy, the mistake it exists to catch.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "../lib/sh.mjs";
import { interpolate } from "./workflow-expr.mjs";
import { githubContext } from "./workflow-sim.mjs";
import { parseWorkflowYaml } from "./workflow-yaml.mjs";

const SOURCE = readFileSync(join(ROOT, ".github", "workflows", "gate.yml"), "utf8");
const LAUNCHER = "base/tools/gate/launch.mjs";
const REPO_FILES = "Repo files, before install";
const STATIC = "Gate, static phase";
const COVERAGE = "Proof criteria coverage";
/** What each gate step runs, and where its output goes for the last-line check. */
const GATE_STEPS = {
  [REPO_FILES]: `node ${LAUNCHER} --phase static --only repo-files --root pr 2>&1 | tee "$RUNNER_TEMP/repo-files.txt"`,
  [STATIC]: `node ${LAUNCHER} --phase static --root pr 2>&1 | tee "$RUNNER_TEMP/gate.txt"`,
  [COVERAGE]:
    'node base/tools/ticket.mjs coverage --root pr 2>&1 | tee "$RUNNER_TEMP/coverage.txt"',
};
/** What base/ must hold: launcher and Stage 0 scripts, bundle (both under tools/), config, policy. */
const SPARSE = ["/tools/", "/.nvmrc", "/.aletha/policy.json", "/.aletha/gate.json"];
const BOOTSTRAP = /\bJUDGE\b|steps\.judge\b|Choose the judging gate/;
/** A command that runs code from the judged tree's tools/ or bundle. */
const PR_TOOLS = /node\s+"?(?:\.\/)?pr\/(?:tools|packages)\//;

const PR = githubContext({ event: "pull_request" });
const PUSH = githubContext({ event: "push" });

const stepNamed = (job, name) => job.steps.find((step) => step.name === name);

/** Text of every step of `job`, with its name: what a step runs, sets or checks out. */
const stepTexts = (job) => job.steps.map((step) => [step.name ?? step.uses, JSON.stringify(step)]);

/** Where base/ comes from and what it holds. */
function baseProblems(job) {
  const checkout = job.steps.find((step) => step.with?.path === "base");
  if (checkout === undefined) return ["gate checks out no base/"];
  const problems = [];
  const sparse = String(checkout.with["sparse-checkout"] ?? "").split("\n");
  for (const path of SPARSE.filter((p) => !sparse.includes(p))) {
    problems.push(`base/ is checked out without ${path}`);
  }
  const ref = (github) => interpolate(String(checkout.with.ref), { github });
  if (ref(PR) !== "main") problems.push(`base/ on a pull request is ${ref(PR)}`);
  if (ref(PUSH) !== PUSH.sha) problems.push(`base/ on a push is ${ref(PUSH)}`);
  return problems;
}

/** Both gate steps and coverage run base/'s code, repo-files before the install. */
function commandProblems(job) {
  const problems = [];
  for (const [name, command] of Object.entries(GATE_STEPS)) {
    const step = stepNamed(job, name);
    if (step === undefined) problems.push(`gate has no step ${name}`);
    else if (!String(step.run).split("\n").includes(command))
      problems.push(`${name} does not run ${command}`);
  }
  const index = (name) => job.steps.findIndex((step) => step.name === name);
  const install = job.steps.findIndex((step) => step.id === "install");
  if (index(REPO_FILES) > install) problems.push(`${REPO_FILES} runs after the install`);
  return problems;
}

/** Step keys that would run a step elsewhere (in pr/), let it fail without failing, or skip it. */
const ALWAYS = ["working-directory", "continue-on-error", "if"];
const FORBIDDEN_KEYS = {
  [REPO_FILES]: ALWAYS,
  [STATIC]: ALWAYS,
  [COVERAGE]: ["working-directory", "continue-on-error"],
};

/** The gate steps run in the workspace, under bash, every time, and fail the job when red. */
function stepKeyProblems(workflow) {
  const job = workflow.jobs.gate;
  const problems = [];
  for (const [name, keys] of Object.entries(FORBIDDEN_KEYS)) {
    const step = stepNamed(job, name) ?? {};
    for (const key of keys.filter((k) => step[k] !== undefined)) {
      problems.push(`${name} sets ${key}`);
    }
    if (step.shell !== "bash") problems.push(`${name} runs under ${String(step.shell)}, not bash`);
  }
  for (const [where, value] of [
    ["the workflow defaults", workflow.defaults],
    ["job gate defaults", job.defaults],
    ["job gate continue-on-error", job["continue-on-error"]],
    ["the workflow env", workflow.env],
    ["job gate env", job.env],
  ]) {
    if (value !== undefined) problems.push(`${where} sets ${JSON.stringify(value)}`);
  }
  return [...problems, ...envProblems(job)];
}

/** The only variable a gate step may set: none (NODE_OPTIONS and kin would load PR code). */
const ALLOWED_ENV = { [REPO_FILES]: [], [STATIC]: [], [COVERAGE]: ["GH_TOKEN"] };

/** Step `env` keys beyond `ALLOWED_ENV`. */
function envProblems(job) {
  return Object.entries(ALLOWED_ENV).flatMap(([name, allowed]) =>
    Object.keys(stepNamed(job, name)?.env ?? {})
      .filter((key) => !allowed.includes(key))
      .map((key) => `${name} sets env ${key}`),
  );
}

/** No bootstrap and no step that runs the judged tree's tools. */
function judgeProblems(job) {
  const problems = [];
  for (const [name, text] of stepTexts(job)) {
    if (BOOTSTRAP.test(text)) problems.push(`step ${name} is the bootstrap or reads its output`);
    if (PR_TOOLS.test(text)) problems.push(`step ${name} runs the judged tree's tools`);
  }
  return problems;
}

/** Everything the judging job's shape must hold; `[]` when it does. */
function shapeProblems(source) {
  const workflow = parseWorkflowYaml(source);
  const job = workflow.jobs.gate;
  return [
    ...baseProblems(job),
    ...commandProblems(job),
    ...stepKeyProblems(workflow),
    ...judgeProblems(job),
  ];
}

/**
 * Runs the step `name` of `source`'s job `gate` as Actions runs a `shell: bash` step
 * (`bash -e`, pipefail) in a workspace whose base/tools/gate/launch.mjs prints `out` and exits
 * `code`; without `out` there is no launcher. Returns `{ code, out }`.
 */
function runStep(source, name, out, code = 0) {
  const script = stepNamed(parseWorkflowYaml(source).jobs.gate, name).run;
  const workspace = mkdtempSync(join(tmpdir(), "aletha-judge-step-"));
  try {
    mkdirSync(join(workspace, "base", "tools", "gate"), { recursive: true });
    mkdirSync(join(workspace, "pr"));
    if (out !== undefined) {
      writeFileSync(join(workspace, "out.txt"), out);
      writeFileSync(
        join(workspace, LAUNCHER),
        'import { readFileSync } from "node:fs";\n' +
          'process.stdout.write(readFileSync(new URL("../../../out.txt", import.meta.url)));\n' +
          `process.exitCode = ${code};\n`,
      );
    }
    const env = {
      PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`,
      RUNNER_TEMP: workspace,
    };
    const result = spawnSync("bash", ["-eo", "pipefail", "-c", script], {
      cwd: workspace,
      env,
      encoding: "utf8",
    });
    return { code: result.status, out: `${result.stdout}${result.stderr}` };
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

/** The gate steps of `source` that do not fail closed; `[]` when both do. */
function failOpen(source) {
  const problems = [];
  const red = [
    ["no verdict", "✔ repo-files\n", 0],
    ["a verdict that is not the last line", "gate: GREEN\nsomething else\n", 0],
    ["a red verdict", "✖ lint\n\ngate: RED (lint)\n", 1],
    ["a launcher that found no verdict", "gate: GREEN\ngate: `node …` failed (exit 3)\n", 1],
    ["an exit 1 after `gate: GREEN`", "gate: GREEN\n", 1],
    ["no launcher (a base/ before #385)", undefined, 0],
  ];
  for (const name of [REPO_FILES, STATIC]) {
    if (runStep(source, name, "✔ repo-files\n\ngate: GREEN\n").code !== 0) {
      problems.push(`${name} is red on a green verdict`);
    }
    for (const [what, out, code] of red) {
      if (runStep(source, name, out, code).code === 0) problems.push(`${name} is green on ${what}`);
    }
  }
  return problems;
}

/** `source` with `from` replaced by `to`; throws when `from` is not in it. */
function mutate(source, from, to) {
  if (!source.includes(from)) throw new Error(`mutation: ${JSON.stringify(from)} not found`);
  return source.replace(from, to);
}

const STATIC_RUN = `          node ${LAUNCHER} --phase static --root pr 2>&1 | tee "$RUNNER_TEMP/gate.txt"\n`;
const STATIC_CHECK = `          last=$(tail -n 1 "$RUNNER_TEMP/gate.txt")\n`;
const STATIC_HEAD = `      - name: ${STATIC}\n        shell: bash\n`;
const REPO_HEAD = `      - name: ${REPO_FILES}\n        shell: bash\n`;

describe("the judging job of .github/workflows/gate.yml", () => {
  it("judging job: base/ is the default branch's tip with launcher, bundle, config and policy, and both gate steps run its launcher", () => {
    expect(shapeProblems(SOURCE)).toEqual([]);
  });

  it("judging job: each gate step is green only on the launcher's exit 0 with `gate: GREEN` last", () => {
    expect(failOpen(SOURCE)).toEqual([]);
    expect(runStep(SOURCE, STATIC, "✔ lint\n", 0).out).toContain(
      "::error::the static gate exited 0 but its last line is not 'gate: GREEN' (got: '✔ lint')",
    );
  });

  it.each([
    [
      "the bootstrap step back",
      [
        "      - name: Repo files, before install\n        shell: bash\n",
        '      - name: Choose the judging gate\n        id: judge\n        run: echo dir=base >> "$GITHUB_OUTPUT"\n      - name: Repo files, before install\n        shell: bash\n',
      ],
      "step Choose the judging gate is the bootstrap or reads its output",
    ],
    [
      "another runner judging",
      [STATIC_RUN, STATIC_RUN.replace(LAUNCHER, "base/tools/gate/runner.mjs")],
      `${STATIC} does not run ${GATE_STEPS[STATIC]}`,
    ],
    [
      "the judged tree's launcher",
      [STATIC_RUN, STATIC_RUN.replace(LAUNCHER, "pr/tools/gate/launch.mjs")],
      `step ${STATIC} runs the judged tree's tools`,
    ],
    [
      "the judged tree's bundle",
      [
        STATIC_RUN,
        `${STATIC_RUN}          node pr/tools/vendor/aletha.mjs gate run --phase static\n`,
      ],
      `step ${STATIC} runs the judged tree's tools`,
    ],
    [
      "a base/ without the gate config",
      ["            /.aletha/gate.json\n", ""],
      "base/ is checked out without /.aletha/gate.json",
    ],
    [
      "a base/ at the PR's base commit",
      [
        "ref: ${{ github.event_name == 'pull_request' && github.event.repository.default_branch || github.sha }}",
        "ref: ${{ github.event.pull_request.base.sha || github.sha }}",
      ],
      `base/ on a pull request is ${PR.event.pull_request.base.sha}`,
    ],
    [
      "coverage from the judged tree",
      ["node base/tools/ticket.mjs coverage", "node pr/tools/ticket.mjs coverage"],
      `step ${COVERAGE} runs the judged tree's tools`,
    ],
    [
      "a static step in pr/ (it would run pr/base/tools/gate/launch.mjs)",
      [STATIC_HEAD, `${STATIC_HEAD}        working-directory: pr\n`],
      `${STATIC} sets working-directory`,
    ],
    [
      "a static step that cannot fail the job",
      [STATIC_HEAD, `${STATIC_HEAD}        continue-on-error: true\n`],
      `${STATIC} sets continue-on-error`,
    ],
    [
      "a static step skipped on pull requests",
      [STATIC_HEAD, `${STATIC_HEAD}        if: github.event_name == 'push'\n`],
      `${STATIC} sets if`,
    ],
    [
      "a static step under sh",
      [STATIC_HEAD, STATIC_HEAD.replace("shell: bash", "shell: sh")],
      `${STATIC} runs under sh, not bash`,
    ],
    [
      "a repo-files step skipped",
      [REPO_HEAD, `${REPO_HEAD}        if: false\n`],
      `${REPO_FILES} sets if`,
    ],
    [
      "a coverage step that cannot fail the job",
      [
        "      - name: Proof criteria coverage\n",
        "      - name: Proof criteria coverage\n        continue-on-error: true\n",
      ],
      `${COVERAGE} sets continue-on-error`,
    ],
    [
      "every run step of the job in pr/",
      [
        "  gate:\n    runs-on: ubuntu-latest\n",
        "  gate:\n    runs-on: ubuntu-latest\n    defaults:\n      run:\n        working-directory: pr\n",
      ],
      'job gate defaults sets {"run":{"working-directory":"pr"}}',
    ],
    [
      "a static step that loads PR code through NODE_OPTIONS",
      [
        STATIC_HEAD,
        `${STATIC_HEAD}        env:\n          NODE_OPTIONS: --import ./pr/tools/x.mjs\n`,
      ],
      `${STATIC} sets env NODE_OPTIONS`,
    ],
    [
      "a repo-files step with an environment",
      [REPO_HEAD, `${REPO_HEAD}        env:\n          NODE_PATH: pr/node_modules\n`],
      `${REPO_FILES} sets env NODE_PATH`,
    ],
    [
      "a coverage step with more than its token",
      [
        "          GH_TOKEN: ${{ github.token }}\n        run: |\n          set -o pipefail\n          node base/tools/ticket.mjs",
        "          GH_TOKEN: ${{ github.token }}\n          NODE_OPTIONS: --require ./pr/x.cjs\n        run: |\n          set -o pipefail\n          node base/tools/ticket.mjs",
      ],
      `${COVERAGE} sets env NODE_OPTIONS`,
    ],
    [
      "an environment for the whole job",
      [
        "  gate:\n    runs-on: ubuntu-latest\n",
        "  gate:\n    runs-on: ubuntu-latest\n    env:\n      NODE_OPTIONS: --import ./pr/x.mjs\n",
      ],
      'job gate env sets {"NODE_OPTIONS":"--import ./pr/x.mjs"}',
    ],
    [
      "an environment for the whole workflow",
      [
        "permissions:\n  contents: read\n  issues: read\n",
        "env:\n  NODE_OPTIONS: --import ./pr/x.mjs\npermissions:\n  contents: read\n  issues: read\n",
      ],
      'the workflow env sets {"NODE_OPTIONS":"--import ./pr/x.mjs"}',
    ],
  ])("judging job: catches %s", (_, [from, to], problem) => {
    expect(shapeProblems(mutate(SOURCE, from, to))).toContain(problem);
  });

  it.each([
    [
      "a static step without its last-line check",
      [STATIC_CHECK, "          last='gate: GREEN'\n"],
      `${STATIC} is green on no verdict`,
    ],
    [
      "a static step without pipefail",
      [`          set -o pipefail\n${STATIC_RUN}`, `          set +o pipefail\n${STATIC_RUN}`],
      `${STATIC} is green on an exit 1 after \`gate: GREEN\``,
    ],
  ])("judging job: catches %s", (_, [from, to], problem) => {
    expect(failOpen(mutate(SOURCE, from, to))).toContain(problem);
  });
});
