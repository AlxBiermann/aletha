// When the CI workflows run their jobs (#357): gate.yml runs its required jobs on every pull
// request and only the static `gate` on a push to main, `main-red` notices a red main, a dispatched
// run reads no pull request, audit.yml audits for a changed lockfile and daily, and fixtures.yml
// audits daily. Workflows run only after merge, so this test is how a change to them is judged
// before: it parses them (workflow-yaml.mjs) and evaluates their `if:` and `needs:` as data
// (workflow-sim.mjs). Every check below also runs against mutated copies, the mistakes it exists
// to catch.
import { readFileSync, writeFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import { describe, expect, it } from "vitest";
import { loadPolicy } from "../lib/policy.mjs";
import { ROOT } from "../lib/sh.mjs";
import { fake, runFixtureStep } from "./fixtures-workflow.mjs";
import { evaluate, interpolate } from "./workflow-expr.mjs";
import {
  emptyPullRequestReads,
  TEXT_EDITS,
  eligibility,
  everyPullRequest,
  githubContext,
  simulate,
  scenarios,
  stepsThatRun,
  strings,
  unlistedNeeds,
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
const TEXT_ONLY = TEXT_EDITS.map((changes) =>
  githubContext({ event: "pull_request", pr: { action: "edited", changes } }),
);
/** What tells a text-only edit in gate.yml, and the condition of a job it must not start. */
const TEXT_EDIT = "(github.event.action == 'edited' && !github.event.changes.base)";
const GUARD = `!${TEXT_EDIT}`;

/** Every kind of pull request a required job must run for, from a ticket branch or another. */
const pullRequestContexts = (types) =>
  everyPullRequest(types, [`${loadPolicy(ROOT).branchPrefix}7-x`, "topic-7"]);

/** `source` with `from` replaced by `to`; throws when `from` is not in it, so no mutation is a no-op. */
function mutate(source, from, to) {
  if (!source.includes(from)) throw new Error(`mutation: ${JSON.stringify(from)} not found`);
  return source.replace(from, to);
}

const firesWhen = (workflow, github, failing) =>
  simulate(workflow, github, { [failing]: "failure" })["main-red"] === "success";

/** The name of job `id`'s check for the event `github`. */
const checkName = (workflow, id, github) => interpolate(workflow.jobs[id]?.name ?? id, { github });

function requiredProblems(workflow, required) {
  const problems = [];
  const types = workflow.on?.pull_request?.types ?? ["opened", "synchronize", "reopened"];
  for (const github of pullRequestContexts(types)) {
    for (const name of required) {
      if (workflow.jobs[name] === undefined || checkName(workflow, name, github) !== name)
        problems.push(`required check ${name} is no job of gate.yml`);
    }
    for (const outcome of scenarios(workflow)) {
      const results = simulate(workflow, github, outcome);
      for (const name of required.filter((n) => results[n] === "skipped")) {
        problems.push(`required job ${name} is skipped on pull_request`);
      }
    }
  }
  return [...new Set(problems)];
}

/**
 * A pull request edited in its title or body only (#96): no job runs, whatever the outcomes; no
 * check of a job that runs on other pull requests keeps its name, because GitHub counts a skipped
 * check as passing and the newest of a name decides; and the run cancels no other one.
 */
function textEditProblems(workflow) {
  const problems = [];
  const onPullRequests = eligibility(workflow, { pull_request: PR }).pull_request;
  const group = (github) => interpolate(workflow.concurrency.group, { github });
  for (const github of TEXT_ONLY) {
    for (const id of eligibility(workflow, { edit: github }).edit)
      problems.push(`job ${id} runs on a text-only edit`);
    for (const id of onPullRequests) {
      // Evaluated or, as GitHub may show a skipped job, raw.
      const names = [checkName(workflow, id, github), workflow.jobs[id].name ?? id];
      if (names.some((name) => name === id || REQUIRED.includes(name)))
        problems.push(`job ${id} is skipped on a text-only edit under a name that counts`);
    }
    if (group(github) === group(PR))
      problems.push("a text-only edit cancels the run of the head it leaves unchanged");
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
    ...textEditProblems(workflow),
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

  it("text-only edit: runs no job, while a changed base runs every required job in the push run's group", () => {
    for (const github of TEXT_ONLY) {
      expect(new Set(Object.values(simulate(workflow, github)))).toEqual(new Set(["skipped"]));
      expect(checkName(workflow, "gate", github)).toBe("gate (not re-run: text edit)");
    }
    const retargeted = githubContext({ event: "pull_request", pr: { action: "edited" } });
    expect(eligibility(workflow, { retargeted }).retargeted).toEqual(
      eligibility(workflow, { pull_request: PR }).pull_request,
    );
    const group = (github) => interpolate(workflow.concurrency.group, { github });
    expect(group(retargeted)).toBe(group(PR));
  });

  it.each([
    [
      "a job without the guard",
      [`    if: \${{ ${GUARD} }}\n`, ""],
      "job gate runs on a text-only edit",
    ],
    [
      "a job that runs after a skipped one without the guard",
      [
        `    needs: gate\n    if: \${{ !cancelled() && ${GUARD} && `,
        "    needs: gate\n    if: ${{ !cancelled() && ",
      ],
      "job publish runs on a text-only edit",
    ],
    [
      "a skipped job under a required name",
      [
        `    name: "\${{ ${TEXT_EDIT} && 'gate-exec (not re-run: text edit)' || 'gate-exec' }}"\n`,
        "",
      ],
      "job gate-exec is skipped on a text-only edit under a name that counts",
    ],
    [
      "a skipped job under another job's required name",
      ["'publish (not re-run: text edit)'", "'gate'"],
      "job publish is skipped on a text-only edit under a name that counts",
    ],
    [
      "one concurrency group for both",
      [`-\${{ ${TEXT_EDIT} && 'text-edit' || 'run' }}`, ""],
      "a text-only edit cancels the run of the head it leaves unchanged",
    ],
    [
      "a guard that skips a changed base too",
      [`    if: \${{ ${GUARD} }}\n`, "    if: github.event.action != 'edited'\n"],
      "required job gate is skipped on pull_request",
    ],
  ])("text-only edit: catches %s", (_, [from, to], problem) => {
    expect(gateProblems(mutate(source, from, to))).toContain(problem);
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
        `    needs: gate-exec\n    if: \${{ !cancelled() && ${GUARD}`,
        `    needs: gate-exec\n    if: \${{ ${GUARD}`,
      ],
      "evidence-link is skipped on a pull request of this repository",
    ],
  ])("catches evidence-link commenting %s", (_, [from, to], problem) => {
    expect(gateProblems(mutate(source, from, to))).toContain(problem);
  });

  it("keeps a dispatched run on main out of the push runs' concurrency group", () => {
    const group = (github) => interpolate(workflow.concurrency.group, { github });
    expect(group(PUSH)).toBe("gate-push-refs/heads/main-run");
    expect(group(DISPATCH_MAIN)).toBe("gate-workflow_dispatch-refs/heads/main-run");
    expect(group(PR)).toBe("gate-pull_request-refs/pull/7/merge-run");
    expect(group(TEXT_ONLY[0])).toBe("gate-pull_request-refs/pull/7/merge-text-edit");
  });

  it.each([
    ["on an edited pull request", "github.event.action != 'edited'"],
    ["on a ticket branch", `!startsWith(github.head_ref, '${loadPolicy(ROOT).branchPrefix}')`],
    ["on a draft", "github.event.pull_request.draft == false"],
    ["for the App's bot", "github.actor != 'trellis-ai-workflow-agent[bot]'"],
    ["on a fork", "github.event.pull_request.head.repo.full_name == github.repository"],
  ])("catches a required job skipped %s", (_, extra) => {
    const from = `    if: github.event_name != 'push' && ${GUARD}\n    runs-on: ubuntu-latest\n    # Measured`;
    const to = `    if: github.event_name != 'push' && ${GUARD} && ${extra}\n    runs-on: ubuntu-latest\n    # Measured`;
    expect(gateProblems(mutate(source, from, to))).toContain(
      "required job gate-exec is skipped on pull_request",
    );
  });

  it.each([
    [
      "a required job skipped on pull requests",
      [
        `    if: github.event_name != 'push' && ${GUARD}\n    runs-on: ubuntu-latest\n    # Measured`,
        "    if: github.event_name == 'push'\n    runs-on: ubuntu-latest\n    # Measured",
      ],
      "required job gate-exec is skipped on pull_request",
    ],
    [
      "a job that runs on a push to main",
      [
        `its PR run linted.\n    if: github.event_name != 'push' && ${GUARD}\n`,
        `its PR run linted.\n    if: \${{ ${GUARD} }}\n`,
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
      ["group: gate-${{ github.event_name }}-", "group: gate-"],
      "a push to main and a dispatch on main share a concurrency group",
    ],
    [
      "a required job's check renamed",
      ["|| 'workflow-lint' }}", "|| 'lint' }}"],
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

const NO_FIXTURE = { fixture: "", files: {}, variables: [] };

/** Runs the `pnpm audit` step `script` with a `pnpm` that prints `out` and exits `status`. */
function runAudit(script, out, status) {
  return runFixtureStep(NO_FIXTURE, script, ({ bin, runnerTemp }) => {
    writeFileSync(join(runnerTemp, "out.txt"), out);
    fake(bin, "pnpm", `cat "$RUNNER_TEMP/out.txt"\nexit ${String(status)}`);
  });
}

/**
 * `gh` as the filing step uses it: `issue list` counts the authors in `authors.txt` (every line an
 * open `main-red` issue), those of `--author` when it is given; every other call is printed.
 */
const FAKE_GH = `if [ "$1 $2" != "issue list" ]; then echo "gh $1 $2"; exit 0; fi
author='.*'
while [ $# -gt 0 ]; do
  if [ "$1" = "--author" ]; then author="$2"; fi
  shift
done
grep -cx -- "$author" "$RUNNER_TEMP/authors.txt" || true`;

describe.each(["gate.yml", "audit.yml"])("bot-filed main-red: the filing step of %s", (file) => {
  const step = parseWorkflowYaml(text(file)).jobs["main-red"].steps[0];
  /** The step with one open `main-red` issue per author; `{ code, out }`. */
  function fileIssue(authors, script = step.run) {
    const { code, out } = runFixtureStep(
      NO_FIXTURE,
      script,
      ({ bin, runnerTemp }) => {
        writeFileSync(join(runnerTemp, "authors.txt"), authors.map((a) => `${a}\n`).join(""));
        fake(bin, "gh", FAKE_GH);
      },
      { SHA: "a".repeat(40), RUN_URL: "https://example.invalid/run", RESULTS: "gate: failure" },
    );
    return { code, out };
  }

  it("files an issue next to a hand-labelled one, and none next to the bot's", () => {
    const filed = { code: 0, out: expect.stringContaining("gh issue create") };
    expect(fileIssue([])).toEqual(filed);
    expect(fileIssue(["AlxBiermann"])).toEqual(filed);
    for (const authors of [["app/github-actions"], ["AlxBiermann", "app/github-actions"]]) {
      expect(fileIssue(authors)).toEqual({ code: 0, out: "A main-red issue is already open.\n" });
    }
    const unfiltered = mutate(step.run, " --author app/github-actions", "");
    expect(fileIssue(["AlxBiermann"], unfiltered).out).not.toContain("gh issue create");
  });
});
