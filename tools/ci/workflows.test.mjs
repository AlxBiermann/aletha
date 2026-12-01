// When the CI workflows run their jobs (#357): gate.yml runs its required jobs on every pull
// request and only the static `gate` on a push to main, `main-red` notices a red main, a dispatched
// run reads no pull request, audit.yml audits for a changed lockfile and daily, and fixtures.yml
// audits daily. Workflows run only after merge, so this test is how a change to them is judged
// before: it parses them (workflow-yaml.mjs) and evaluates their `if:` and `needs:` as data
// (workflow-sim.mjs). Every check below also runs against mutated copies, the mistakes it exists
// to catch.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, matchesGlob } from "node:path";
import { describe, expect, it } from "vitest";
import { loadPolicy } from "../lib/policy.mjs";
import { ROOT } from "../lib/sh.mjs";
import { evaluate, interpolate } from "./workflow-expr.mjs";
import {
  emptyPullRequestReads,
  jobOrder,
  githubContext,
  simulate,
  stepsThatRun,
  strings,
} from "./workflow-sim.mjs";
import { parseWorkflowYaml } from "./workflow-yaml.mjs";

const text = (name) => readFileSync(join(ROOT, ".github", "workflows", name), "utf8");
const RULESET = JSON.parse(readFileSync(join(ROOT, ".github", "ruleset-main.json"), "utf8"));
const REQUIRED = RULESET.rules.required_status_checks.required_status_checks.map((c) => c.context);

const PR = githubContext({ event: "pull_request" });
const PUSH = githubContext({ event: "push" });
const DISPATCH_MAIN = githubContext({ event: "workflow_dispatch" });
const DISPATCH_BRANCH = githubContext({ event: "workflow_dispatch", ref: "refs/heads/topic-7" });
const EVENTS = {
  pull_request: PR,
  "push to main": PUSH,
  "dispatch on main": DISPATCH_MAIN,
  "dispatch on another branch": DISPATCH_BRANCH,
};

/**
 * Every kind of pull request a required job must run for: each activity type the workflow takes,
 * draft or not, from a ticket branch or another, from this repo or a fork, opened by the App's bot
 * or by the owner.
 */
function pullRequestContexts(types) {
  const ticket = `${loadPolicy(ROOT).branchPrefix}7-x`;
  const contexts = [];
  for (const action of types)
    for (const draft of [false, true])
      for (const headRef of [ticket, "topic-7"])
        for (const fork of [false, true])
          for (const actor of ["trellis-ai-workflow-agent[bot]", "AlxBiermann"])
            contexts.push(
              githubContext({ event: "pull_request", actor, pr: { action, draft, headRef, fork } }),
            );
  return contexts;
}

/** `source` with `from` replaced by `to`; throws when `from` is not in it, so no mutation is a no-op. */
function mutate(source, from, to) {
  if (!source.includes(from)) throw new Error(`mutation: ${JSON.stringify(from)} not found`);
  return source.replace(from, to);
}

/** Outcome sets to simulate: every job succeeds, or exactly one fails. */
const scenarios = (workflow) => [
  {},
  ...Object.keys(workflow.jobs).map((id) => ({ [id]: "failure" })),
];

/** Per event, the jobs that run in at least one scenario, in file order. */
function eligibility(workflow, events) {
  const table = {};
  for (const [event, github] of Object.entries(events)) {
    const results = scenarios(workflow).map((outcome) => simulate(workflow, github, outcome));
    table[event] = Object.keys(workflow.jobs).filter((id) =>
      results.some((r) => r[id] !== "skipped"),
    );
  }
  return table;
}

const firesWhen = (workflow, github, failing) =>
  simulate(workflow, github, { [failing]: "failure" })["main-red"] === "success";

/** Each `needs.<job>` a job reads without listing the job in its `needs`. */
function unlistedNeeds(workflow) {
  return Object.entries(workflow.jobs).flatMap(([id, job]) => {
    const listed = [job.needs ?? []].flat();
    const read = strings(job).flatMap(({ text: s }) =>
      [...s.matchAll(/\bneeds\.([\w-]+)/g)].map((m) => m[1]),
    );
    return [...new Set(read)]
      .filter((n) => !listed.includes(n))
      .map((n) => `${id} reads needs.${n} but does not need it`);
  });
}

function requiredProblems(workflow, required) {
  const problems = [];
  for (const name of required) {
    const job = workflow.jobs[name];
    if (job === undefined || (job.name ?? name) !== name)
      problems.push(`required check ${name} is no job of gate.yml`);
  }
  const types = workflow.on?.pull_request?.types ?? ["opened", "synchronize", "reopened"];
  for (const github of pullRequestContexts(types)) {
    for (const outcome of scenarios(workflow)) {
      const results = simulate(workflow, github, outcome);
      for (const name of required.filter((n) => results[n] === "skipped")) {
        problems.push(`required job ${name} is skipped on pull_request`);
      }
    }
  }
  return [...new Set(problems)];
}

function mainRedProblems(workflow) {
  const problems = [];
  const table = eligibility(workflow, EVENTS);
  for (const id of table["push to main"].filter((j) => j !== "gate" && j !== "main-red")) {
    problems.push(`job ${id} runs on a push to main`);
  }
  if (!firesWhen(workflow, PUSH, "gate"))
    problems.push("main-red does not fire when gate fails on a push to main");
  if (simulate(workflow, PUSH)["main-red"] !== "skipped")
    problems.push("main-red fires on a green push");
  for (const id of REQUIRED.filter((j) => !firesWhen(workflow, DISPATCH_MAIN, j))) {
    problems.push(`main-red does not fire when ${id} fails on a dispatch on main`);
  }
  for (const event of ["pull_request", "dispatch on another branch"]) {
    if (table[event].includes("main-red")) problems.push(`main-red can fire on ${event}`);
  }
  const needs = [workflow.jobs["main-red"]?.needs ?? []].flat();
  const watched = [...new Set([...table["push to main"], ...table["dispatch on main"]])];
  for (const id of watched.filter((j) => j !== "main-red" && !needs.includes(j))) {
    problems.push(`main-red does not need ${id}, which runs on main`);
  }
  return problems;
}

/** evidence-link on every kind of pull request: it runs for this repository, whatever gate-exec's
 * result, and never for a fork. */
function evidenceLinkPullRequestProblems(workflow) {
  const problems = [];
  const types = workflow.on?.pull_request?.types ?? ["opened", "synchronize", "reopened"];
  for (const github of pullRequestContexts(types)) {
    const fork = github.event.pull_request.head.repo.full_name !== github.repository;
    for (const outcome of scenarios(workflow)) {
      const ran = simulate(workflow, github, outcome)["evidence-link"] !== "skipped";
      if (fork && ran) problems.push("evidence-link runs on a fork pull request");
      if (!fork && !ran)
        problems.push("evidence-link is skipped on a pull request of this repository");
    }
  }
  return problems;
}

/** The PR comment job: pull requests of this repository only, never on a push or a dispatch (no
 * pull request to comment on), and no required check. */
function evidenceLinkProblems(workflow) {
  if (workflow.jobs["evidence-link"] === undefined) return ["gate.yml has no evidence-link job"];
  const problems = evidenceLinkPullRequestProblems(workflow);
  if (REQUIRED.includes("evidence-link")) problems.push("evidence-link is a required check");
  const others = Object.fromEntries(Object.entries(EVENTS).filter(([e]) => e !== "pull_request"));
  for (const [event, jobs] of Object.entries(eligibility(workflow, others))) {
    if (jobs.includes("evidence-link")) problems.push(`evidence-link runs on ${event}`);
  }
  return [...new Set(problems)];
}

/** Everything gate.yml must hold; `[]` when it does. */
function gateProblems(source) {
  const workflow = parseWorkflowYaml(source);
  const problems = [
    ...requiredProblems(workflow, REQUIRED),
    ...mainRedProblems(workflow),
    ...unlistedNeeds(workflow),
    ...evidenceLinkProblems(workflow),
  ];
  for (const github of [PUSH, DISPATCH_MAIN, DISPATCH_BRANCH]) {
    const results = simulate(workflow, github);
    for (const id of Object.keys(workflow.jobs)) {
      const reads = emptyPullRequestReads(workflow, id, github, results);
      problems.push(
        ...reads.map((r) => `${github.event_name} on ${github.ref} reads no pull request: ${r}`),
      );
    }
  }
  const group = (github) => interpolate(workflow.concurrency.group, { github });
  if (group(PUSH) === group(DISPATCH_MAIN))
    problems.push("a push to main and a dispatch on main share a concurrency group");
  return problems;
}

/** The days of the week (0-6) a five-field cron line names, from its day-of-week field. */
function cronDays(cron) {
  const fields = cron.split(" ");
  if (fields.length !== 5 || fields[2] !== "*" || fields[3] !== "*")
    throw new Error(`not a weekly pattern: ${cron}`);
  if (fields[4] === "*") return [0, 1, 2, 3, 4, 5, 6];
  return fields[4].split(",").flatMap((part) => {
    const [from, to = from] = part.split("-").map(Number);
    return Array.from({ length: to - from + 1 }, (_, i) => from + i);
  });
}

const ROOT_AUDIT_PATHS = [
  "pnpm-lock.yaml",
  "package.json",
  "packages/*/package.json",
  "pnpm-workspace.yaml",
  ".npmrc",
  ".github/workflows/audit.yml",
];

/** Everything audit.yml must hold; `[]` when it does. */
function auditProblems(source) {
  const workflow = parseWorkflowYaml(source);
  const problems = [];
  const on = workflow.on ?? {};
  const triggers = Object.keys(on).sort().join(",");
  if (triggers !== "pull_request,schedule,workflow_dispatch")
    problems.push(`audit.yml runs on ${triggers}`);
  if (JSON.stringify(on.pull_request?.paths) !== JSON.stringify(ROOT_AUDIT_PATHS)) {
    problems.push(`audit.yml's pull-request paths are ${JSON.stringify(on.pull_request?.paths)}`);
  }
  const crons = (on.schedule ?? []).map((s) => s.cron);
  if (crons.length !== 1 || cronDays(crons[0]).length !== 7)
    problems.push(`audit.yml has no one daily schedule: ${JSON.stringify(crons)}`);
  const schedule = githubContext({ event: "schedule", cron: crons[0] ?? "" });
  for (const github of [PR, schedule, DISPATCH_MAIN]) {
    if (simulate(workflow, github).audit !== "success")
      problems.push(`audit does not run on ${github.event_name}`);
  }
  if (!firesWhen(workflow, schedule, "audit"))
    problems.push("a red scheduled audit files no main-red issue");
  if (!firesWhen(workflow, DISPATCH_MAIN, "audit"))
    problems.push("a red dispatched audit of main files no main-red issue");
  for (const github of [PR, DISPATCH_BRANCH]) {
    if (firesWhen(workflow, github, "audit"))
      problems.push(`main-red fires for ${github.event_name} on ${github.ref}`);
  }
  for (const github of [schedule, DISPATCH_MAIN]) {
    const results = simulate(workflow, github);
    for (const id of Object.keys(workflow.jobs))
      problems.push(...emptyPullRequestReads(workflow, id, github, results));
  }
  return [...problems, ...unlistedNeeds(workflow)];
}

describe(".github/workflows/gate.yml", () => {
  const source = text("gate.yml");
  const workflow = parseWorkflowYaml(source);

  it("runs on pull requests, pushes to main and by hand", () => {
    expect(workflow.on).toEqual({
      pull_request: { types: ["opened", "synchronize", "reopened", "edited"] },
      push: { branches: ["main"] },
      workflow_dispatch: null,
    });
  });

  it("runs each job on these events: on a push to main only gate, and main-red when it fails", () => {
    expect(eligibility(workflow, EVENTS)).toEqual({
      pull_request: ["gate", "gate-exec", "evidence-link", "publish", "workflow-lint"],
      "push to main": ["gate", "main-red"],
      "dispatch on main": ["gate", "gate-exec", "workflow-lint", "main-red"],
      "dispatch on another branch": ["gate", "gate-exec", "workflow-lint"],
    });
    expect(simulate(workflow, PUSH)).toEqual({
      gate: "success",
      "gate-exec": "skipped",
      "evidence-link": "skipped",
      publish: "skipped",
      "workflow-lint": "skipped",
      "main-red": "skipped",
    });
  });

  it("keeps the required checks: the ruleset requires gate, gate-exec and workflow-lint, jobs here", () => {
    expect(REQUIRED).toEqual(["gate", "gate-exec", "workflow-lint"]);
    expect(gateProblems(source)).toEqual([]);
  });

  it("does not audit: audit.yml does", () => {
    expect(Object.keys(workflow.jobs)).not.toContain("audit");
    expect(workflow.jobs["main-red"].needs).toEqual(["gate", "gate-exec", "workflow-lint"]);
  });

  it("checks out the PR head on a pull request, the commit on a push, the branch on a dispatch", () => {
    const refOf = (job, github) => interpolate(workflow.jobs[job].steps[0].with.ref, { github });
    expect(refOf("gate-exec", PR)).toBe(PR.event.pull_request.head.sha);
    expect(refOf("gate-exec", PUSH)).toBe(PUSH.sha);
    expect(refOf("gate-exec", DISPATCH_BRANCH)).toBe("refs/heads/topic-7");
    expect(refOf("gate", DISPATCH_BRANCH)).toBe(DISPATCH_BRANCH.sha);
    expect(refOf("workflow-lint", DISPATCH_MAIN)).toBe(DISPATCH_MAIN.sha);
  });

  it("runs coverage on pull requests only and the proofs and the page wherever gate-exec runs", () => {
    const names = (job, github) =>
      stepsThatRun(workflow, job, github)
        .map((s) => s.name)
        .filter(Boolean);
    expect(names("gate", PR)).toContain("Proof criteria coverage");
    for (const github of [PUSH, DISPATCH_MAIN, DISPATCH_BRANCH]) {
      expect(names("gate", github)).not.toContain("Proof criteria coverage");
    }
    for (const github of [PR, DISPATCH_MAIN, DISPATCH_BRANCH]) {
      expect(names("gate-exec", github).slice(-3)).toEqual([
        "Install the browser for proofs",
        "Re-run evidence",
        "Evidence page",
      ]);
    }
    // The upload follows the page step's output only, on every event gate-exec runs on.
    const upload = workflow.jobs["gate-exec"].steps.find((s) => s.id === "upload");
    const uploads = (path) =>
      evaluate(upload.if, { github: DISPATCH_BRANCH, steps: { page: { outputs: { path } } } });
    expect(uploads(".aletha/.cache/evidence/7/evidence-7.html")).toBe(true);
    expect(uploads("")).toBe(false);
  });

  it.each([
    [
      "on a fork",
      [" && github.event.pull_request.head.repo.full_name == github.repository }}", " }}"],
      "evidence-link runs on a fork pull request",
    ],
    [
      "on a dispatch",
      [
        "github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository }}",
        "github.event_name != 'push' }}",
      ],
      "evidence-link runs on dispatch on another branch",
    ],
    [
      "never once gate-exec failed",
      [
        "${{ !cancelled() && github.event_name == 'pull_request'",
        "${{ github.event_name == 'pull_request'",
      ],
      "evidence-link is skipped on a pull request of this repository",
    ],
  ])("catches evidence-link commenting %s", (_, [from, to], problem) => {
    expect(gateProblems(mutate(source, from, to))).toContain(problem);
  });

  it("keeps a dispatched run on main out of the push runs' concurrency group", () => {
    const group = (github) => interpolate(workflow.concurrency.group, { github });
    expect(group(PUSH)).toBe("gate-push-refs/heads/main");
    expect(group(DISPATCH_MAIN)).toBe("gate-workflow_dispatch-refs/heads/main");
    expect(group(PR)).toBe("gate-pull_request-refs/pull/7/merge");
  });

  it.each([
    ["on an edited pull request", "github.event.action != 'edited'"],
    ["on a ticket branch", `!startsWith(github.head_ref, '${loadPolicy(ROOT).branchPrefix}')`],
    ["on a draft", "github.event.pull_request.draft == false"],
    ["for the App's bot", "github.actor != 'trellis-ai-workflow-agent[bot]'"],
    ["on a fork", "github.event.pull_request.head.repo.full_name == github.repository"],
  ])("catches a required job skipped %s", (_, extra) => {
    const from = "    if: github.event_name != 'push'\n    runs-on: ubuntu-latest\n    # Measured";
    const to = `    if: github.event_name != 'push' && ${extra}\n    runs-on: ubuntu-latest\n    # Measured`;
    expect(gateProblems(mutate(source, from, to))).toContain(
      "required job gate-exec is skipped on pull_request",
    );
  });

  it.each([
    [
      "a required job skipped on pull requests",
      [
        "    if: github.event_name != 'push'\n    runs-on: ubuntu-latest\n    # Measured",
        "    if: github.event_name == 'push'\n    runs-on: ubuntu-latest\n    # Measured",
      ],
      "required job gate-exec is skipped on pull_request",
    ],
    [
      "a job that runs on a push to main",
      [
        "    # Pull requests and dispatched runs: a push to main brings the workflow files its PR run linted.\n    if: github.event_name != 'push'\n",
        "",
      ],
      "job workflow-lint runs on a push to main",
    ],
    [
      "main-red that only fires on pushes, not dispatches",
      [
        "if: failure() && github.event_name != 'pull_request' && github.ref == 'refs/heads/main'",
        "if: failure() && github.event_name == 'push'",
      ],
      "main-red does not fire when gate-exec fails on a dispatch on main",
    ],
    [
      "main-red that does not need gate",
      ["needs: [gate, gate-exec, workflow-lint]", "needs: [gate-exec, workflow-lint]"],
      "main-red does not fire when gate fails on a push to main",
    ],
    [
      "main-red reading the result of a job it does not need",
      [
        'workflow-lint: ${{ needs.workflow-lint.result }}"',
        'workflow-lint: ${{ needs.workflow-lint.result }}, audit: ${{ needs.audit.result }}"',
      ],
      "main-red reads needs.audit but does not need it",
    ],
    [
      "a dispatched run that dereferences a missing pull request",
      [
        "ref: ${{ github.event.pull_request.head.sha || github.event_name == 'workflow_dispatch' && github.ref || github.sha }}",
        "ref: ${{ github.event.pull_request.head.sha }}",
      ],
      "workflow_dispatch on refs/heads/main reads no pull request: gate-exec step 1.with.ref: github.event.pull_request.head.sha",
    ],
    [
      "one concurrency group for pushes and dispatches",
      ["group: gate-${{ github.event_name }}-${{ github.ref }}", "group: gate-${{ github.ref }}"],
      "a push to main and a dispatch on main share a concurrency group",
    ],
    [
      "a required job's check renamed",
      ["  workflow-lint:\n", "  workflow-lint:\n    name: lint\n"],
      "required check workflow-lint is no job of gate.yml",
    ],
  ])("catches %s", (_, [from, to], problem) => {
    expect(gateProblems(mutate(source, from, to))).toContain(problem);
  });
});

describe(".github/workflows/audit.yml", () => {
  const source = text("audit.yml");
  const workflow = parseWorkflowYaml(source);

  it("audits for a changed lockfile or manifest, daily on main and by hand; a red main files main-red", () => {
    expect(auditProblems(source)).toEqual([]);
    expect(workflow.on.schedule).toEqual([{ cron: "7 5 * * *" }]);
    expect(Object.keys(workflow.jobs)).toEqual(["audit", "main-red"]);
    expect(workflow.jobs["main-red"].permissions).toEqual({ contents: "read", issues: "write" });
    expect(workflow.jobs.audit.permissions).toEqual({ contents: "read" });
    expect(
      strings(workflow.jobs.audit).some(({ text: s }) => /github\.token|secrets\./.test(s)),
    ).toBe(false);
  });

  it("matches the files that change what pnpm resolves, and no other", () => {
    const matches = (file) => ROOT_AUDIT_PATHS.some((glob) => matchesGlob(file, glob));
    for (const file of [
      "pnpm-lock.yaml",
      "package.json",
      "packages/cli/package.json",
      "pnpm-workspace.yaml",
      ".npmrc",
    ]) {
      expect(matches(file), file).toBe(true);
    }
    for (const file of [
      "packages/cli/src/bin.ts",
      "fixtures/reference/next/package.json",
      "packages/cli/node_modules/x/package.json",
      "docs/architecture.md",
      ".github/workflows/gate.yml",
    ]) {
      expect(matches(file), file).toBe(false);
    }
  });

  it("fails closed and tells a finding from no report", () => {
    const script = stepsThatRun(workflow, "audit", PR).find((s) => s.name === "pnpm audit").run;
    const findings = "┌───┐\n│ high │ x │\n└───┘\nSeverity: 1 high\n";
    expect(runAudit(script, "No known vulnerabilities found\n", 0)).toMatchObject({ code: 0 });
    expect(runAudit(script, findings, 1).out).toContain(
      "::error::pnpm audit reports advisories at high or above (Severity: 1 high)",
    );
    expect(runAudit(script, "fetch failed\n", 1).out).toContain(
      "::error::pnpm audit exited 1 without a report, so no finding",
    );
    expect(runAudit(script, "", 0).out).toContain(
      "::error::pnpm audit exited 0 without its summary line",
    );
    for (const [out, status] of [
      [findings, 1],
      ["fetch failed\n", 1],
      ["", 0],
    ]) {
      expect(runAudit(script, out, status).code).toBe(1);
    }
  });

  it.each([
    [
      "no schedule",
      ['  schedule:\n    - cron: "7 5 * * *"\n', ""],
      "audit.yml runs on pull_request,workflow_dispatch",
    ],
    [
      "a weekly schedule",
      ['- cron: "7 5 * * *"', '- cron: "7 5 * * 1"'],
      'audit.yml has no one daily schedule: ["7 5 * * 1"]',
    ],
    [
      "a push trigger",
      ["  workflow_dispatch:\n", "  workflow_dispatch:\n  push:\n    branches: [main]\n"],
      "audit.yml runs on pull_request,push,schedule,workflow_dispatch",
    ],
    [
      "a path dropped",
      ['      - "packages/*/package.json"\n', ""],
      "audit.yml's pull-request paths are",
    ],
    [
      "main-red only on pushes",
      [
        "if: failure() && github.event_name != 'pull_request' && github.ref == 'refs/heads/main'",
        "if: failure() && github.event_name == 'push'",
      ],
      "a red scheduled audit files no main-red issue",
    ],
    [
      "main-red on any ref",
      [
        "if: failure() && github.event_name != 'pull_request' && github.ref == 'refs/heads/main'",
        "if: failure() && github.event_name != 'pull_request'",
      ],
      "main-red fires for workflow_dispatch on refs/heads/topic-7",
    ],
    [
      "a checkout of the missing pull request",
      [
        "ref: ${{ github.event.pull_request.head.sha || github.sha }}",
        "ref: ${{ github.event.pull_request.head.sha }}",
      ],
      "audit step 1.with.ref: github.event.pull_request.head.sha",
    ],
  ])("catches %s", (_, [from, to], problem) => {
    expect(auditProblems(mutate(source, from, to)).some((p) => p.startsWith(problem))).toBe(true);
  });
});

describe(".github/workflows/fixtures.yml", () => {
  const workflow = parseWorkflowYaml(text("fixtures.yml"));
  const crons = workflow.on.schedule.map((s) => s.cron);
  const listed = { discover: { fixtures: '["next"]' } };

  it("audits every fixture every day and runs the smokes once a week", () => {
    expect(crons).toEqual(["17 5 * * 1", "27 5 * * 0,2-6"]);
    expect(crons.flatMap(cronDays).sort()).toEqual([0, 1, 2, 3, 4, 5, 6]);
    const weekly = simulate(
      workflow,
      githubContext({ event: "schedule", cron: crons[0] }),
      {},
      listed,
    );
    const daily = simulate(
      workflow,
      githubContext({ event: "schedule", cron: crons[1] }),
      {},
      listed,
    );
    expect(weekly).toEqual({ discover: "success", fixtures: "success", audit: "success" });
    expect(daily).toEqual({ discover: "success", fixtures: "skipped", audit: "success" });
    for (const github of [PR, PUSH, DISPATCH_MAIN]) {
      expect(simulate(workflow, github, {}, listed)).toEqual(weekly);
    }
    const none = simulate(workflow, PR, {}, { discover: { fixtures: "[]" } });
    expect(none).toEqual({ discover: "success", fixtures: "skipped", audit: "skipped" });
  });
});

describe("the readers behind these tests", () => {
  it("parse every workflow of the repo into its jobs", () => {
    const files = readdirSync(join(ROOT, ".github", "workflows")).filter((f) => /\.ya?ml$/.test(f));
    expect(files.length).toBeGreaterThan(4);
    for (const file of files) {
      const workflow = parseWorkflowYaml(text(file));
      expect(Object.keys(workflow.jobs ?? {}).length, file).toBeGreaterThan(0);
      expect(typeof workflow.name, file).toBe("string");
    }
  });

  it("read block scalars, quoted scalars, flow sequences and comments", () => {
    const yaml = [
      "on:",
      "  push:",
      "    branches: [main, 'a b'] # trailing",
      "jobs:",
      "  x:",
      "    # a comment",
      "    steps:",
      "      - name: 'it''s'",
      "        run: |",
      "          one",
      "",
      "            two # kept",
      '      - run: "plain # not a comment"',
    ].join("\n");
    expect(parseWorkflowYaml(yaml)).toEqual({
      on: { push: { branches: ["main", "a b"] } },
      jobs: {
        x: {
          steps: [{ name: "it's", run: "one\n\n  two # kept\n" }, { run: "plain # not a comment" }],
        },
      },
    });
    expect(() => parseWorkflowYaml("a: 1\n   b: 2\n")).toThrow(/line 2/);
  });

  it("evaluate expressions as GitHub does", () => {
    const github = { event_name: "push", ref: "refs/heads/main", event: {} };
    const value = (source) => evaluate(source, { github });
    expect(value("github.event.pull_request.head.sha || github.ref")).toBe("refs/heads/main");
    expect(value("github.event_name == 'pull_request' && 'x' || 'y'")).toBe("y");
    expect(value("github.event_name == 'PUSH'")).toBe(true);
    expect(value("github.event.schedule != '7 5 * * *'")).toBe(true);
    expect(value("github.event.pull_request == ''")).toBe(true);
    expect(value("!(github.event_name != 'push')")).toBe(true);
    expect(value("startsWith(github.ref, 'refs/heads/')")).toBe(true);
    expect(() => value("github.ref ==")).toThrow(/unexpected end/);
    expect(() => value("nope()")).toThrow(/unknown function nope/);
  });

  it("order jobs after the jobs they need, and refuse a cycle or an unknown need", () => {
    expect(jobOrder({ b: { needs: ["a"] }, a: {}, c: { needs: "b" } })).toEqual(["a", "b", "c"]);
    expect(() => jobOrder({ a: { needs: "b" }, b: { needs: ["a"] } })).toThrow(/needs cycle/);
    expect(() => jobOrder({ a: { needs: "x" } })).toThrow(/a needs unknown job x/);
  });
});

/**
 * Runs the `pnpm audit` step `script` as Actions does (`bash -e`, pipefail) with a `pnpm` on PATH
 * that prints `out` and exits `status`.
 */
function runAudit(script, out, status) {
  const temp = mkdtempSync(join(tmpdir(), "aletha-audit-step-"));
  try {
    writeFileSync(join(temp, "out.txt"), out);
    writeFileSync(
      join(temp, "pnpm"),
      `#!/usr/bin/env bash\ncat "${join(temp, "out.txt")}"\nexit ${status}\n`,
    );
    chmodSync(join(temp, "pnpm"), 0o755);
    const env = {
      PATH: `${temp}${delimiter}${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`,
      RUNNER_TEMP: temp,
    };
    const result = spawnSync("bash", ["-eo", "pipefail", "-c", script], { env, encoding: "utf8" });
    return { code: result.status, out: `${result.stdout}${result.stderr}` };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
