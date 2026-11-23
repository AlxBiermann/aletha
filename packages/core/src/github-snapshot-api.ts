// The GitHub API side of `trellis metrics fetch`, pure: which URLs it may call, the GraphQL query,
// and the mapping of each response to the snapshot's shapes. The HTTP calls live in the CLI.
import { z } from "zod";
import { commitSha, issueLines, timestamp } from "./github-snapshot.ts";
import type { SnapshotAttempt, SnapshotPull, SnapshotRun } from "./github-snapshot.ts";

/** The API `metrics fetch` reads unless `--api-url` names another (GitHub Enterprise Server). */
export const DEFAULT_API_URL = "https://api.github.com";

/** The only hosts plain http may reach: a local stub, never a remote host. */
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]"];

/**
 * The base URL of `--api-url` without a trailing slash, or why it is refused: anything but
 * `https:` or `http:` on a loopback host, and a URL with credentials, a query or a fragment.
 */
export function checkApiUrl(value: string): { base: string } | { problem: string } {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { problem: `--api-url ${JSON.stringify(value)} is not a URL` };
  }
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

/** The merged PRs, most recently updated first; `owner`, `name` and `cursor` are variables. */
export const PULLS_QUERY = `query($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: MERGED, orderBy: {field: UPDATED_AT, direction: DESC}, first: 100, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number headRefName headRefOid createdAt mergedAt updatedAt
        mergeCommit { oid }
        commits(first: 1) { nodes { commit { authoredDate } } }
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

/** The first error of a GraphQL response with `errors`, and whether any is a rate limit; or null. */
export function graphqlError(json: unknown): { message: string; rateLimited: boolean } | null {
  const result = graphqlErrorsSchema.safeParse(json);
  if (!result.success) return null;
  const { errors } = result.data;
  return {
    message: errors[0]?.message ?? "",
    rateLimited: errors.some((error) => error.type === "RATE_LIMITED"),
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

/** The UTC days from `today` back to `since`, newest first; none when `since` is after `today`. */
export function daysBack(since: string, today: string): string[] {
  const days: string[] = [];
  const first = Date.parse(`${since}T00:00:00Z`);
  for (let at = Date.parse(`${today}T00:00:00Z`); at >= first; at -= 86_400_000) {
    days.push(new Date(at).toISOString().slice(0, 10));
  }
  return days;
}
