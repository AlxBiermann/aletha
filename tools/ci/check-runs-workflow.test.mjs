// The check runs aletha/guardrails, aletha/evidence and aletha/feature-map of this repository
// (#470): .github/workflows/gate.yml in the two-job shape of the workflow a repository installs
// (`aletha gate workflow`, #466). The job `gate` reads the pull request with the workflow's
// read-only token and writes the results file; the job `publish` alone holds `checks: write`,
// never checks out or installs the pull request, and runs the default branch's bundle on that
// file. Read as data (workflow-yaml.mjs, workflow-sim.mjs); every check below also runs against a
// mutated copy, the mistake it exists to catch.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "../lib/sh.mjs";
import { evaluate, truthy, unwrap } from "./workflow-expr.mjs";
import { githubContext, simulate, strings } from "./workflow-sim.mjs";
import { parseWorkflowYaml } from "./workflow-yaml.mjs";

const SOURCE = readFileSync(join(ROOT, ".github", "workflows", "gate.yml"), "utf8");
const CONFIG = JSON.parse(readFileSync(join(ROOT, ".aletha", "gate.json"), "utf8"));
const BUNDLE = "tools/vendor/aletha.mjs";
const RESULTS_STEP = "Check-run results";
const UPLOAD_STEP = "Hand the results to the publishing job";
const DOWNLOAD_STEP = "Take the results from the judging job";
const PUBLISH_STEP = "Publish the check runs";
const RESULTS_FILE = "${{ runner.temp }}/aletha-gate.json";
const DEFAULT_BRANCH = "${{ github.event.repository.default_branch }}";
const TOKEN = /\bgithub\.token\b|\bsecrets\./;
const STATUS = /\b(?:success|failure|always|cancelled)\s*\(/;

/** The ids of this repo's gate rows that carry a `group`, in file order. */
const GROUPED = CONFIG.checks.filter((row) => row.group !== undefined).map((row) => row.id);
const RESULTS_RUN = `node base/tools/gate/launch.mjs --phase static --only ${GROUPED.join(",")} --root pr --results "$RUNNER_TEMP/aletha-gate.json"`;

/** The workflow the vendored bundle's `gate workflow` prints, parsed: what `publish` must equal. */
function template() {
  const result = spawnSync(
    process.execPath,
    [join(ROOT, BUNDLE), "gate", "workflow", "--cli", `node ${BUNDLE}`],
    { cwd: ROOT, encoding: "utf8" },
  );
  if (result.status !== 0) throw new Error(`gate workflow exited ${String(result.status)}`);
  return parseWorkflowYaml(result.stdout);
}
const TEMPLATE = template();

const PULL_REQUEST_TYPES = ["opened", "synchronize", "reopened", "edited"];
const pullRequest = (fork, action = "synchronize") =>
  githubContext({ event: "pull_request", pr: { fork, action } });
const OTHER_EVENTS = {
  "a push to main": githubContext({ event: "push" }),
  "a dispatch on main": githubContext({ event: "workflow_dispatch" }),
  "a dispatch on another branch": githubContext({
    event: "workflow_dispatch",
    ref: "refs/heads/topic-7",
  }),
  "a fork pull request": pullRequest(true),
};

const stepNamed = (job, name) => (job?.steps ?? []).find((step) => step.name === name);

/**
 * Whether `step` runs for `github` when the install step ended `install` and an earlier step of
 * the job failed (`failed`), as GitHub evaluates a step's `if`.
 */
function stepRuns(step, github, { install = "success", failed = false } = {}) {
  const raw = step.if === undefined || step.if === null ? "success()" : unwrap(String(step.if));
  const source = STATUS.test(raw) ? raw : `success() && (${raw})`;
  const functions = {
    success: () => !failed,
    failure: () => failed,
    always: () => true,
    cancelled: () => false,
  };
  const context = { github, steps: { install: { outcome: install } }, needs: {}, env: {} };
  return truthy(evaluate(source, context, functions));
}

/** Who may write what: only `publish`, and only checks. */
function permissionProblems(workflow) {
  const problems = [];
  for (const [key, value] of Object.entries(workflow.permissions ?? {})) {
    if (value !== "read") problems.push(`the workflow's permissions grant ${key}: ${value}`);
  }
  for (const [id, job] of Object.entries(workflow.jobs)) {
    const granted = job.permissions ?? workflow.permissions ?? {};
    if (id !== "publish" && granted.checks !== undefined) {
      problems.push(`job ${id} has checks: ${granted.checks}`);
    }
  }
  const gate = workflow.jobs.gate.permissions ?? workflow.permissions ?? {};
  for (const [key, value] of Object.entries(gate)) {
    if (value !== "read")
      problems.push(`job gate, which reads the pull request, has ${key}: ${value}`);
  }
  const publish = JSON.stringify(workflow.jobs.publish?.permissions);
  if (publish !== JSON.stringify({ contents: "read", checks: "write" })) {
    problems.push(`job publish has permissions ${String(publish)}`);
  }
  return problems;
}

/** `publish` never meets the pull request's code, and only its publishing step gets the token. */
function isolationProblems(job) {
  const problems = [];
  for (const step of job.steps ?? []) {
    const action = String(step.uses ?? "");
    if (action.startsWith("actions/checkout@") && step.with?.ref !== DEFAULT_BRANCH) {
      problems.push(`publish checks out ${String(step.with?.ref)}`);
    }
    if (step.run !== undefined && step.name !== PUBLISH_STEP) {
      problems.push(`publish runs ${JSON.stringify(step.name ?? step.run)}`);
    }
    for (const { path, text } of strings(step)) {
      if (TOKEN.test(text) && !(step.name === PUBLISH_STEP && path === "env.GITHUB_TOKEN")) {
        problems.push(`publish hands the token to ${JSON.stringify(step.name ?? action)} ${path}`);
      }
    }
  }
  return problems;
}

/** `publish`'s download and publishing steps are the ones the bundle's workflow has. */
function templateProblems(job) {
  const problems = [];
  const mine = stepNamed(job, PUBLISH_STEP);
  const theirs = stepNamed(TEMPLATE.jobs.publish, PUBLISH_STEP);
  for (const key of ["working-directory", "env", "run"]) {
    if (JSON.stringify(mine?.[key]) !== JSON.stringify(theirs[key])) {
      problems.push(`${PUBLISH_STEP}: ${key} differs from the step gate workflow prints`);
    }
  }
  const download = stepNamed(job, DOWNLOAD_STEP);
  const expected = stepNamed(TEMPLATE.jobs.publish, DOWNLOAD_STEP);
  const same = JSON.stringify([download?.uses, download?.with]);
  if (same !== JSON.stringify([expected.uses, expected.with])) {
    problems.push(`${DOWNLOAD_STEP}: differs from the step gate workflow prints`);
  }
  return problems;
}

/** `publish` runs on this repository's pull requests, also after a red gate, and nowhere else. */
function eventProblems(workflow) {
  const problems = [];
  for (const action of PULL_REQUEST_TYPES) {
    for (const outcome of [{}, { gate: "failure" }]) {
      if (simulate(workflow, pullRequest(false, action), outcome).publish !== "skipped") continue;
      const after = outcome.gate === undefined ? "a green gate" : "a red gate";
      problems.push(`publish is skipped on a ${action} pull request after ${after}`);
    }
  }
  for (const [event, github] of Object.entries(OTHER_EVENTS)) {
    if (simulate(workflow, github).publish !== "skipped") problems.push(`publish runs on ${event}`);
  }
  return problems;
}

/** The results step runs the grouped rows from base/, gets no token and never fails `gate`. */
function resultsStepProblems(job) {
  const problems = [];
  const sparse = String(job.steps.find((s) => s.with?.path === "base")?.with?.["sparse-checkout"]);
  if (!sparse.split("\n").includes("/.aletha/gate.json")) {
    problems.push("base/ is checked out without /.aletha/gate.json");
  }
  const results = stepNamed(job, RESULTS_STEP);
  if (results === undefined) return [...problems, `gate has no step ${RESULTS_STEP}`];
  if (results.run !== RESULTS_RUN) problems.push(`${RESULTS_STEP} runs ${String(results.run)}`);
  if (results["continue-on-error"] !== "true") {
    problems.push(`${RESULTS_STEP} can fail the gate job`);
  }
  if (strings(results).some(({ text }) => TOKEN.test(text))) {
    problems.push(`${RESULTS_STEP} gets the token`);
  }
  const upload = stepNamed(job, UPLOAD_STEP);
  const name = stepNamed(TEMPLATE.jobs.publish, DOWNLOAD_STEP).with.name;
  if (upload?.with?.name !== name || upload.with.path !== RESULTS_FILE) {
    problems.push(`${UPLOAD_STEP} uploads another name or file than publish downloads`);
  }
  return problems;
}

/** Both steps run after a red static step, never after a failed install or outside our PRs. */
function resultsConditionProblems(job) {
  const problems = [];
  for (const name of [RESULTS_STEP, UPLOAD_STEP]) {
    const step = stepNamed(job, name);
    if (step === undefined) continue;
    if (!stepRuns(step, pullRequest(false), { failed: true })) {
      problems.push(`${name} is skipped after a red static step`);
    }
    if (stepRuns(step, pullRequest(false), { install: "failure", failed: true })) {
      problems.push(`${name} runs after a failed install`);
    }
    for (const [event, github] of Object.entries(OTHER_EVENTS)) {
      if (stepRuns(step, github)) problems.push(`${name} runs on ${event}`);
    }
  }
  return problems;
}

/** Everything the check runs' part of gate.yml must hold; `[]` when it does. */
function checkRunProblems(source) {
  const workflow = parseWorkflowYaml(source);
  const publish = workflow.jobs.publish ?? {};
  return [
    ...permissionProblems(workflow),
    ...isolationProblems(publish),
    ...templateProblems(publish),
    ...eventProblems(workflow),
    ...resultsStepProblems(workflow.jobs.gate),
    ...resultsConditionProblems(workflow.jobs.gate),
  ];
}

/** `source` with `from` replaced by `to`; throws when `from` is not in it. */
function mutate(source, from, to) {
  if (!source.includes(from)) throw new Error(`mutation: ${JSON.stringify(from)} not found`);
  return source.replace(from, to);
}

const PUBLISH_IF =
  "    needs: gate\n    if: ${{ !cancelled() && github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository }}\n";
const SAME_REPO = " && github.event.pull_request.head.repo.full_name == github.repository";
const PUBLISH_CHECKOUT =
  "          ref: ${{ github.event.repository.default_branch }}\n          path: base\n          persist-credentials: false\n      # The Node of the repo; no cache.";

describe(".github/workflows/gate.yml publishes the three check runs", () => {
  it("check runs: the config groups six rows, the ones the results step selects", () => {
    expect(GROUPED).toEqual([
      "lint",
      "boundaries",
      "feature-map",
      "map-drift",
      "ratchet",
      "evidence",
    ]);
  });

  it("check runs: only publish can write checks, it never meets the pull request, and it runs where it should", () => {
    expect(checkRunProblems(SOURCE)).toEqual([]);
  });

  it.each([
    [
      "checks: write on the job that reads the pull request",
      [
        "  gate:\n    runs-on: ubuntu-latest\n",
        "  gate:\n    runs-on: ubuntu-latest\n    permissions:\n      contents: read\n      checks: write\n",
      ],
      "job gate has checks: write",
    ],
    [
      "a write permission for the whole workflow",
      [
        "permissions:\n  contents: read\n  issues: read\n",
        "permissions:\n  contents: read\n  checks: write\n  issues: read\n",
      ],
      "the workflow's permissions grant checks: write",
    ],
    [
      "publish checking out the pull request",
      [
        PUBLISH_CHECKOUT,
        PUBLISH_CHECKOUT.replace(DEFAULT_BRANCH, "${{ github.event.pull_request.head.sha }}"),
      ],
      "publish checks out ${{ github.event.pull_request.head.sha }}",
    ],
    [
      "publish handing the token to the download",
      [
        "          path: ${{ runner.temp }}/aletha-gate-results\n",
        "          path: ${{ runner.temp }}/aletha-gate-results\n          github-token: ${{ github.token }}\n",
      ],
      `publish hands the token to "${DOWNLOAD_STEP}" with.github-token`,
    ],
    [
      "publish on a fork pull request",
      [PUBLISH_IF, PUBLISH_IF.replace(SAME_REPO, "")],
      "publish runs on a fork pull request",
    ],
    [
      "publish only after a green gate",
      [PUBLISH_IF, PUBLISH_IF.replace("!cancelled() && ", "")],
      "publish is skipped on a synchronize pull request after a red gate",
    ],
    [
      "publish on a push",
      [
        PUBLISH_IF,
        PUBLISH_IF.replace(SAME_REPO, "").replace(
          "github.event_name == 'pull_request'",
          "github.event_name != 'workflow_dispatch'",
        ),
      ],
      "publish runs on a push to main",
    ],
    [
      "a publishing step other than the bundle's",
      [
        '--results "$RUNNER_TEMP/aletha-gate-results/aletha-gate.json" --sha "$HEAD_SHA"',
        '--results "$RUNNER_TEMP/aletha-gate-results/aletha-gate.json" --sha "$GITHUB_SHA"',
      ],
      `${PUBLISH_STEP}: run differs from the step gate workflow prints`,
    ],
    [
      "a results step that can turn gate red",
      ["        continue-on-error: true\n", ""],
      `${RESULTS_STEP} can fail the gate job`,
    ],
    [
      "a results step that leaves out a grouped row",
      [
        "--only lint,boundaries,feature-map,map-drift,ratchet,evidence --root pr",
        "--only lint,boundaries,feature-map,ratchet,evidence --root pr",
      ],
      `${RESULTS_STEP} runs node base/tools/gate/launch.mjs --phase static --only lint,boundaries,feature-map,ratchet,evidence --root pr --results "$RUNNER_TEMP/aletha-gate.json"`,
    ],
    [
      "results steps that run on a fork pull request",
      [
        "        if: ${{ !cancelled() && steps.install.outcome == 'success' && github.event.pull_request.head.repo.full_name == github.repository && github.event_name == 'pull_request' }}\n        continue-on-error",
        "        if: ${{ !cancelled() && steps.install.outcome == 'success' && github.event_name == 'pull_request' }}\n        continue-on-error",
      ],
      `${RESULTS_STEP} runs on a fork pull request`,
    ],
    [
      "results steps that run after a failed install",
      [
        "        if: ${{ !cancelled() && steps.install.outcome == 'success' && github.event.pull_request.head.repo.full_name == github.repository && github.event_name == 'pull_request' }}\n        continue-on-error",
        "        if: ${{ !cancelled() && github.event.pull_request.head.repo.full_name == github.repository && github.event_name == 'pull_request' }}\n        continue-on-error",
      ],
      `${RESULTS_STEP} runs after a failed install`,
    ],
    [
      "a base checkout without the gate config",
      ["            /.aletha/gate.json\n", ""],
      "base/ is checked out without /.aletha/gate.json",
    ],
  ])("check runs: catches %s", (_, [from, to], problem) => {
    expect(checkRunProblems(mutate(SOURCE, from, to))).toContain(problem);
  });
});
