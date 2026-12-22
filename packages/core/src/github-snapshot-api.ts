// The GitHub API side of `aletha metrics fetch`, pure: which URLs it may call, the GraphQL query,
// and the mapping of each response to the snapshot's shapes. The HTTP calls live in the CLI.
import { z } from "zod";
import { actorSchema, authorKind } from "./github-actor.ts";
import { commitSha, issueLines, timestamp } from "./github-snapshot.ts";
import type {
  CollectedRun,
  PullReview,
  RequiredCheck,
  SnapshotAttempt,
  SnapshotJob,
  SnapshotPull,
  SnapshotRun,
} from "./github-snapshot.ts";

/** The API `metrics fetch` reads unless `--api-url` names another (GitHub Enterprise Server). */
export const DEFAULT_API_URL = "https://api.github.com";

/** The only hosts plain http may reach: a local stub, never a remote host. */
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]"];

/**
 * The base URL of `--api-url` without a trailing slash, or why it is refused: anything but
 * `https:` or `http:` on a loopback host, and a URL with credentials, a query or a fragment.
 */
export function checkApiUrl(value: string): { base: string } | { problem: string } {
  const url = URL.parse(value);
  if (url === null) return { problem: `--api-url ${JSON.stringify(value)} is not a URL` };
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    return { problem: "--api-url must not hold credentials, a query or a fragment" };
  }
  const plain = url.protocol === "http:";
  if (plain && !LOOPBACK_HOSTS.includes(url.hostname)) {
    return {
      problem: `refusing to send a token over plain http to ${url.host}; use https (plain http only on 127.0.0.1, localhost or [::1])`,
    };
  }
  if (!plain && url.protocol !== "https:") {
    return { problem: `--api-url must be an https URL, not ${url.protocol}` };
  }
  return { base: `${url.origin}${url.pathname.replace(/\/+$/, "")}` };
}

/** GraphQL's URL for the REST base `base`: `…/api/graphql` for GitHub Enterprise Server's `…/api/v3`. */
export function graphqlUrl(base: string): string {
  return base.endsWith("/api/v3") ? `${base.slice(0, -"/v3".length)}/graphql` : `${base}/graphql`;
}

/** The `rel="next"` URL of a `Link` header, or null. */
export function nextLink(header: string | null): string | null {
  for (const part of (header ?? "").split(",")) {
    const match = /^\s*<([^>]*)>(.*)$/.exec(part);
    if (match !== null && /;\s*rel="?next"?\s*(?:;|$)/.test(match[2] ?? ""))
      return match[1] ?? null;
  }
  return null;
}

/**
 * The first line of an approval given on the evidence, without a review of the diff. Whoever offers
 * such an approval (the cockpit) writes it; `metrics fetch` reads it. It is a statement of the
 * reviewer, not a proof: an approval without it counts as a review of the diff.
 */
export const EVIDENCE_REVIEW_MARKER = "<!-- aletha:evidence-review -->";

/**
 * The merged PRs, most recently updated first; `owner`, `name` and `cursor` are variables. Logins
 * and the bodies of approvals are read to tell their kinds apart and never kept.
 */
export const PULLS_QUERY = `query($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: MERGED, orderBy: {field: UPDATED_AT, direction: DESC}, first: 100, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number headRefName headRefOid createdAt mergedAt updatedAt
        mergeCommit { oid }
        commits(first: 1) { nodes { commit { authoredDate } } }
        author { login }
        mergedBy { __typename login }
        reviews(first: 100, states: APPROVED) {
          nodes {
            state submittedAt body authorCanPushToRepository
            commit { oid }
            author { __typename login }
          }
        }
      }
    }
  }
}`;

/** A response without the fields a call needs; `issues` as in `GithubSnapshotError`. */
export class GithubResponseError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "GithubResponseError";
    this.issues = issues;
  }
}

function parseResponse<T>(schema: z.ZodType<T>, json: unknown): T {
  const result = schema.safeParse(json);
  if (result.success) return result.data;
  throw new GithubResponseError(issueLines(result.error.issues));
}

const graphqlErrorsSchema = z.object({
  errors: z.array(z.object({ type: z.string().optional(), message: z.string() })).min(1),
});

/** The error types with which GitHub says that it did not run the operation. */
const REFUSALS = ["FORBIDDEN", "INSUFFICIENT_SCOPES", "NOT_FOUND", "RATE_LIMITED", "UNPROCESSABLE"];

/**
 * The first error of a GraphQL response with `errors`, whether any is a rate limit, and whether all
 * are refusals: a timeout has no type and leaves open what a mutation did. Null without `errors`.
 */
export function graphqlError(
  json: unknown,
): { message: string; rateLimited: boolean; refused: boolean } | null {
  const result = graphqlErrorsSchema.safeParse(json);
  if (!result.success) return null;
  const { errors } = result.data;
  return {
    message: errors[0]?.message ?? "",
    rateLimited: errors.some((error) => error.type === "RATE_LIMITED"),
    refused: errors.every(({ type }) => type !== undefined && REFUSALS.includes(type)),
  };
}

const pullNodeSchema = z.object({
  number: z.number().int().positive(),
  headRefName: z.string().min(1),
  headRefOid: commitSha,
  createdAt: timestamp,
  mergedAt: timestamp,
  updatedAt: timestamp,
  mergeCommit: z.object({ oid: commitSha }).nullable(),
  commits: z.object({
    nodes: z.array(z.object({ commit: z.object({ authoredDate: timestamp }) })),
  }),
  author: z.object({ login: z.string().min(1) }).nullable(),
  mergedBy: actorSchema.nullable(),
  reviews: z.object({
    nodes: z.array(
      z.object({
        state: z.literal("APPROVED"),
        submittedAt: timestamp,
        body: z.string(),
        authorCanPushToRepository: z.boolean(),
        // GitHub names none when the commit is gone: then it was not the merged head.
        commit: z.object({ oid: commitSha }).nullable(),
        author: actorSchema.nullable(),
      }),
    ),
  }),
});

const pullsPageSchema = z.object({
  data: z.object({
    repository: z.object({
      pullRequests: z.object({
        pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
        nodes: z.array(pullNodeSchema),
      }),
    }),
  }),
});

/** One page of `PULLS_QUERY`: the PRs, each with `updatedAt`, and the next cursor (null: last). */
export interface PullsPage {
  readonly pulls: readonly (SnapshotPull & { readonly updatedAt: string })[];
  readonly next: string | null;
}

/**
 * Who merged the PR `node` and its approvals by people: kinds, times, whether the reviewer may write
 * and whether the approval is for the merged head; no login and no text.
 */
function reviewOf(node: z.infer<typeof pullNodeSchema>): PullReview {
  const { author, mergedBy, reviews, headRefOid } = node;
  const login = author?.login ?? null;
  const people = reviews.nodes.filter((review) => authorKind(review.author, login) !== "bot");
  return {
    mergedBy: authorKind(mergedBy, login),
    approvals: people.map(({ state, submittedAt, body, commit, authorCanPushToRepository }) => {
      const marked = body.split(/\r?\n/, 1)[0]?.trim() === EVIDENCE_REVIEW_MARKER;
      return {
        state,
        submittedAt,
        kind: marked ? "evidence" : "diff",
        mayWrite: authorCanPushToRepository,
        onMergedHead: commit?.oid === headRefOid,
      };
    }),
  };
}

/** Maps a `PULLS_QUERY` response; throws a `GithubResponseError` naming a missing field. */
export function parsePullsPage(json: unknown): PullsPage {
  const { pullRequests } = parseResponse(pullsPageSchema, json).data.repository;
  const { hasNextPage, endCursor } = pullRequests.pageInfo;
  return {
    pulls: pullRequests.nodes.map((node) => ({
      number: node.number,
      headRefName: node.headRefName,
      headSha: node.headRefOid,
      createdAt: node.createdAt,
      mergedAt: node.mergedAt,
      mergeCommit: node.mergeCommit?.oid ?? null,
      firstCommitAt: node.commits.nodes[0]?.commit.authoredDate ?? null,
      review: reviewOf(node),
      updatedAt: node.updatedAt,
    })),
    next: hasNextPage ? endCursor : null,
  };
}

/**
 * True when no later page can hold a PR merged on or after `since`: the page is empty or its last
 * PR was updated before `since` (a merge updates a PR; pages run from the latest update back).
 */
export function pullsEndBefore(page: PullsPage, since: string): boolean {
  const last = page.pulls.at(-1);
  return last === undefined || Date.parse(last.updatedAt) < Date.parse(`${since}T00:00:00Z`);
}

const apiRunSchema = z.object({
  id: z.number().int().positive(),
  path: z.string().min(1),
  event: z.string().min(1),
  head_sha: commitSha,
  head_branch: z.string().nullable(),
  created_at: timestamp,
  run_attempt: z.number().int().positive(),
  conclusion: z.string().nullable(),
  run_started_at: timestamp.nullable(),
});

type ApiRun = z.infer<typeof apiRunSchema>;

/** A workflow run as listed, with its latest attempt; each earlier attempt takes a call. */
export type ListedRun = Omit<SnapshotRun, "attempts"> & { readonly latest: SnapshotAttempt };

function attemptOf(run: ApiRun): SnapshotAttempt {
  return {
    attempt: run.run_attempt,
    conclusion: run.conclusion === "" ? null : run.conclusion,
    startedAt: run.run_started_at,
  };
}

const runsPageSchema = z.object({
  total_count: z.number().int().nonnegative(),
  workflow_runs: z.array(apiRunSchema),
});

/** Maps a page of `GET /repos/{o}/{r}/actions/runs`; throws a `GithubResponseError` naming a missing field. */
export function parseRunsPage(json: unknown): { totalCount: number; runs: ListedRun[] } {
  const page = parseResponse(runsPageSchema, json);
  return {
    totalCount: page.total_count,
    runs: page.workflow_runs.map((run) => ({
      id: run.id,
      workflow: run.path,
      event: run.event,
      headSha: run.head_sha,
      headBranch: run.head_branch === "" ? null : run.head_branch,
      createdAt: run.created_at,
      latest: attemptOf(run),
    })),
  };
}

/** Maps `GET /repos/{o}/{r}/actions/runs/{id}/attempts/{k}`; throws a `GithubResponseError`. */
export function parseAttempt(json: unknown): SnapshotAttempt {
  return attemptOf(parseResponse(apiRunSchema, json));
}

const apiJobSchema = z.object({
  run_attempt: z.number().int().positive(),
  name: z.string().min(1),
  started_at: timestamp.nullable(),
  completed_at: timestamp.nullable(),
});

const jobsPageSchema = z.object({
  total_count: z.number().int().nonnegative(),
  jobs: z.array(apiJobSchema),
});

/** A job as listed: its attempt, name and times (null while it waits or runs). */
export interface ListedJob {
  readonly attempt: number;
  readonly name: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
}

/**
 * Maps a page of `GET /repos/{o}/{r}/actions/runs/{id}/jobs?filter=all`, the jobs of every
 * attempt; throws a `GithubResponseError` naming a missing field.
 */
export function parseJobsPage(json: unknown): ListedJob[] {
  return parseResponse(jobsPageSchema, json).jobs.map((job) => ({
    attempt: job.run_attempt,
    name: job.name,
    startedAt: job.started_at,
    completedAt: job.completed_at,
  }));
}

/**
 * `run` with the jobs of each attempt from `jobs` (every page of its jobs listing); an attempt
 * without jobs gets `[]`. A job listed again with the same name, start and end (a job a
 * "re-run failed jobs" attempt took over from an earlier one, or one a shifting page listed
 * twice) is kept once, at its first attempt, so its time is not counted twice. `run` unchanged
 * (without `jobs`) when the listing is not final: an attempt of `run` is unfinished, a job lacks
 * its start or completion, or a job belongs to an attempt `run` does not have (a re-run started
 * after the runs were listed). Never a part.
 */
export function withJobs(run: CollectedRun, jobs: readonly ListedJob[]): CollectedRun {
  const byAttempt = new Map<number, SnapshotJob[]>(
    run.attempts.map(({ attempt }) => [attempt, []]),
  );
  if (run.attempts.some(({ conclusion }) => conclusion === null)) return run;
  const ordered = [...jobs].sort((a, b) => a.attempt - b.attempt);
  const seen = new Set<string>();
  for (const { attempt, name, startedAt, completedAt } of ordered) {
    const list = byAttempt.get(attempt);
    if (list === undefined || startedAt === null || completedAt === null) return run;
    const key = JSON.stringify([name, startedAt, completedAt]);
    if (!seen.has(key)) list.push({ name, startedAt, completedAt });
    seen.add(key);
  }
  const attempts = run.attempts.map((attempt) => ({
    ...attempt,
    jobs: byAttempt.get(attempt.attempt) ?? [],
  }));
  return { ...run, attempts };
}

/**
 * The run `listed` as `previous` (the same id in the snapshot read before this fetch) holds it,
 * with its attempts and jobs, when nothing of it can have changed since: finished there and in the
 * listing, at the same latest attempt, with jobs. Null for a run that is new, was unfinished
 * there, was re-run since or lacks jobs there: its attempts and jobs are fetched.
 */
export function reusableRun(
  previous: SnapshotRun | undefined,
  listed: ListedRun,
): CollectedRun | null {
  const last = previous?.attempts.at(-1);
  if (previous === undefined || last === undefined || listed.latest.conclusion === null)
    return null;
  if (last.attempt !== listed.latest.attempt || last.conclusion === null) return null;
  if (last.jobs === undefined) return null;
  const { id, workflow, event, headSha, headBranch, createdAt } = listed;
  return { id, workflow, event, headSha, headBranch, createdAt, attempts: previous.attempts };
}

/** The UTC days from `today` back to `since`, newest first; none when `since` is after `today`. */
export function daysBack(since: string, today: string): string[] {
  const days: string[] = [];
  const first = Date.parse(`${since}T00:00:00Z`);
  for (let at = Date.parse(`${today}T00:00:00Z`); at >= first; at -= 86_400_000) {
    days.push(new Date(at).toISOString().slice(0, 10));
  }
  return days;
}

const repositorySchema = z.object({ default_branch: z.string().min(1) });

/** The default branch in `GET /repos/{o}/{r}`; throws a `GithubResponseError`. */
export function parseDefaultBranch(json: unknown): string {
  return parseResponse(repositorySchema, json).default_branch;
}

/** The two rule types that require a check to pass; every other type is skipped. */
const checksRule = z.object({
  parameters: z.object({
    required_status_checks: z.array(
      z.object({ context: z.string().min(1), integration_id: z.number().nullish() }),
    ),
  }),
});
const workflowsRule = z.object({
  parameters: z.object({ workflows: z.array(z.object({ path: z.string().min(1) })) }),
});
const branchRules = z.array(z.looseObject({ type: z.string() }));

/** The id of a GitHub App, or null for "any app" (absent, null or `-1`). */
const appId = (id: number | null | undefined): number | null =>
  id === undefined || id === null || id <= 0 ? null : id;

/**
 * The checks a page of `GET /repos/{o}/{r}/rules/branches/{branch}` requires: the rules of every
 * active ruleset that applies to the branch, organisation ones too. A required workflow counts as
 * the check of its path.
 */
export function parseBranchRules(json: unknown): RequiredCheck[] {
  const source = "ruleset";
  return parseResponse(branchRules, json).flatMap((rule): RequiredCheck[] => {
    if (rule.type === "workflows") {
      const { workflows } = parseResponse(workflowsRule, rule).parameters;
      return workflows.map(({ path }) => ({ context: path, integrationId: null, source }));
    }
    if (rule.type !== "required_status_checks") return [];
    const { required_status_checks: checks } = parseResponse(checksRule, rule).parameters;
    return checks.map(({ context, integration_id: id }) => ({
      context,
      integrationId: appId(id),
      source,
    }));
  });
}

const branchSchema = z.object({
  protection: z
    .object({
      required_status_checks: z
        .object({
          contexts: z.array(z.string().min(1)),
          checks: z
            .array(z.object({ context: z.string().min(1), app_id: z.number().nullish() }))
            .optional(),
        })
        .optional(),
    })
    .optional(),
});

/**
 * The checks the classic protection in `GET /repos/{o}/{r}/branches/{branch}` requires; null when
 * the answer leaves the protection out, which says nothing about it.
 */
export function parseBranchProtection(json: unknown): RequiredCheck[] | null {
  const { protection } = parseResponse(branchSchema, json);
  if (protection === undefined) return null;
  const { contexts = [], checks = [] } = protection.required_status_checks ?? {};
  const apps = new Map(checks.map(({ context, app_id: id }) => [context, appId(id)]));
  return [...new Set([...contexts, ...apps.keys()])].map((context) => ({
    context,
    integrationId: apps.get(context) ?? null,
    source: "branch protection",
  }));
}
