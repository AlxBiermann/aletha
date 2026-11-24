// Which jobs and steps of a parsed workflow (workflow-yaml.mjs) run for an event, decided from
// their `if:` and `needs:` the way GitHub does, so the workflow tests judge conditions as data:
// - a job without a status function in its `if` runs only when every job it needs, directly or
//   through others, succeeded: "If a job fails or is skipped, all jobs that need it are skipped
//   unless the jobs use a conditional expression that causes the job to continue"
//   (https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax,
//   `jobs.<job_id>.needs`);
// - `failure()` in a job is true when any ancestor job failed, `success()` when all succeeded
//   (https://docs.github.com/en/actions/reference/workflows-and-actions/expressions);
// - a job skipped by its `if` reports "Success" and does not block a merge, even as a required
//   check (https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-jobs-with-conditions).
import { evaluate, templates, truthy, unwrap } from "./workflow-expr.mjs";

const STATUS = /\b(?:success|failure|always|cancelled)\s*\(/i;
const SHA = (digit) => digit.repeat(40);

const REPO = "AlxBiermann/trellis";

/**
 * The `github` context of an event: `pull_request`, `push` (to `ref`), `workflow_dispatch` (on
 * `ref`) or `schedule` (`cron`), started by `actor`. Like GitHub, `head_ref` is empty and
 * `event.pull_request` absent outside pull requests. A pull request is PR 7 with activity type
 * `pr.action` from branch `pr.headRef`, a draft or not (`pr.draft`), from a fork or not
 * (`pr.fork`).
 */
export function githubContext({
  event,
  ref = "refs/heads/main",
  cron = null,
  actor = "AlxBiermann",
  pr = {},
}) {
  const base = {
    event_name: event,
    repository: REPO,
    server_url: "https://github.com",
    run_id: "1",
    token: "***",
    actor,
    triggering_actor: actor,
    head_ref: "",
    base_ref: "",
    ref,
    ref_name: ref.replace(/^refs\/(?:heads|tags)\//, ""),
    sha: SHA("a"),
    event: { repository: { default_branch: "main", full_name: REPO } },
  };
  if (event === "schedule") return { ...base, event: { schedule: cron } };
  return event === "pull_request" ? pullRequestContext(base, pr) : base;
}

function pullRequestContext(
  base,
  { action = "synchronize", headRef = "topic-7", draft = false, fork = false },
) {
  const pullRequest = {
    number: 7,
    draft,
    head: { sha: SHA("b"), ref: headRef, repo: { full_name: fork ? "someone/trellis" : REPO } },
    base: { sha: SHA("c"), ref: "main" },
  };
  return {
    ...base,
    ref: "refs/pull/7/merge",
    ref_name: "7/merge",
    head_ref: headRef,
    base_ref: "main",
    event: { ...base.event, action, pull_request: pullRequest },
  };
}

const needsOf = (job) => [job.needs ?? []].flat();

/** Job ids in an order where each comes after the jobs it needs. */
export function jobOrder(jobs) {
  const order = [];
  const visit = (id, path) => {
    if (order.includes(id)) return;
    if (path.includes(id)) throw new Error(`needs cycle: ${[...path, id].join(" → ")}`);
    if (jobs[id] === undefined) throw new Error(`${path.at(-1)} needs unknown job ${id}`);
    for (const need of needsOf(jobs[id])) visit(need, [...path, id]);
    order.push(id);
  };
  for (const id of Object.keys(jobs)) visit(id, []);
  return order;
}

function ancestors(jobs, id) {
  const all = new Set();
  const walk = (job) => {
    for (const need of needsOf(jobs[job])) {
      all.add(need);
      walk(need);
    }
  };
  walk(id);
  return [...all];
}

/** The `if` of a job or step as GitHub evaluates it: `success() && (…)` without a status function. */
function condition(raw) {
  if (raw === undefined || raw === null) return "success()";
  const source = unwrap(String(raw));
  return STATUS.test(source) ? source : `success() && (${source})`;
}

/**
 * The result of every job of `workflow` for the `github` context: `skipped` when its `if` is false,
 * else `outcomes[id]` (default `success`), the result a job that runs is given. `outputs[id]` are
 * the outputs a job that ran sets (`needs.<id>.outputs`).
 */
export function simulate(workflow, github, outcomes = {}, outputs = {}) {
  const jobs = workflow.jobs ?? {};
  const results = {};
  for (const id of jobOrder(jobs)) {
    const before = ancestors(jobs, id).map((need) => results[need]);
    const functions = {
      success: () => before.every((r) => r === "success"),
      failure: () => before.some((r) => r === "failure"),
      always: () => true,
      cancelled: () => false,
    };
    const needs = Object.fromEntries(
      needsOf(jobs[id]).map((n) => [n, { result: results[n], outputs: outputs[n] ?? {} }]),
    );
    const runs = truthy(evaluate(condition(jobs[id].if), { github, needs }, functions));
    results[id] = runs ? (outcomes[id] ?? "success") : "skipped";
  }
  return results;
}

/** The steps of job `id` that run when every step before them succeeded. */
export function stepsThatRun(workflow, id, github) {
  const functions = {
    success: () => true,
    failure: () => false,
    always: () => true,
    cancelled: () => false,
  };
  const context = { github, needs: {}, steps: {}, matrix: {}, env: {}, runner: {} };
  return (workflow.jobs[id].steps ?? []).filter((step) =>
    truthy(evaluate(condition(step.if), context, functions)),
  );
}

/** Every string inside `value` (objects and arrays walked), with its key path. */
export function strings(value, path = []) {
  if (typeof value === "string") return [{ path: path.join("."), text: value }];
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, item]) => strings(item, [...path, key]));
}

const PR_ONLY = /\bgithub\.(?:event\.pull_request\b|head_ref\b|base_ref\b)/;

/**
 * Each `${{ … }}` of job `id` that the run for `github` reaches (the job's own keys and the steps
 * that run, conditions aside: a false `if` is a skip, not a read) and that reads a
 * pull-request-only value but evaluates to empty: on a push or a dispatch it would dereference a
 * pull request that does not exist. `[]` when the job is skipped.
 */
export function emptyPullRequestReads(workflow, id, github, results) {
  if (results[id] === "skipped") return [];
  const job = Object.fromEntries(
    Object.entries(workflow.jobs[id]).filter(([key]) => key !== "steps"),
  );
  const steps = stepsThatRun(workflow, id, github).map((step, i) => ({ [`step ${i + 1}`]: step }));
  const context = { github, needs: {}, steps: {}, matrix: {}, env: {}, runner: {}, secrets: {} };
  const empty = [];
  for (const { path, text } of strings([job, ...steps]).filter(
    (s) => !/(?:^|\.)if$/.test(s.path),
  )) {
    for (const source of templates(text).filter((s) => PR_ONLY.test(s))) {
      const value = evaluate(source, context, { success: () => true, failure: () => false });
      if (!truthy(value)) empty.push(`${id} ${path.replace(/^\d+\.?/, "") || "(job)"}: ${source}`);
    }
  }
  return empty;
}
