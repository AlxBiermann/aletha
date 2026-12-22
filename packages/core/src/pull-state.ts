import { z } from "zod";
import { GithubResponseError } from "./github-snapshot-api.ts";
import { commitSha, issueLines } from "./github-snapshot.ts";

// What the factory reads of an open pull request before it merges it (F-1), disarms it (K-4) or
// waits for a revert's checks (F-2): the GraphQL queries and their answers as plain data. A list
// GitHub did not send completely is named in `unread`, never cut short in silence. Pure.

/** `$number`'s pull request and the default branch's tip; every list is one page of 100. */
export const PULL_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name target { oid } }
    pullRequest(number: $number) {
      id number title state isDraft isCrossRepository headRefName headRefOid baseRefName
      changedFiles mergeStateStatus
      author { login }
      mergeCommit { oid }
      autoMergeRequest { enabledAt }
      closingIssuesReferences(first: 10) { nodes { number } }
      latestOpinionatedReviews(first: 100) { pageInfo { hasNextPage } nodes { state } }
      reviewThreads(first: 100) { pageInfo { hasNextPage } nodes { isResolved } }
      commits(last: 1) { nodes { commit { oid statusCheckRollup { contexts(first: 100) {
        pageInfo { hasNextPage }
        nodes {
          __typename
          ... on CheckRun {
            name status conclusion isRequired(pullRequestNumber: $number)
            checkSuite { app { databaseId } }
          }
          ... on StatusContext { context state isRequired(pullRequestNumber: $number) }
        }
      } } } } }
    }
  }
}`;

/** The open pull requests, 100 a page; `$cursor` is the page before's `next`. */
export const OPEN_PULLS_QUERY = `query($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, orderBy: {field: CREATED_AT, direction: ASC}, first: 100, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes { id number headRefOid baseRefName autoMergeRequest { enabledAt } }
    }
  }
}`;

/** Arms GitHub's auto-merge for one head: GitHub refuses it when the head is another by now. */
export const ARM_MUTATION = `mutation($id: ID!, $head: GitObjectID!, $method: PullRequestMergeMethod!) {
  enablePullRequestAutoMerge(input: {pullRequestId: $id, expectedHeadOid: $head, mergeMethod: $method}) {
    pullRequest { number }
  }
}`;

export const DISARM_MUTATION = `mutation($id: ID!) {
  disablePullRequestAutoMerge(input: {pullRequestId: $id}) { pullRequest { number } }
}`;

/**
 * A check at a commit. `not green` is every end but success: `neutral` and `skipped` prove nothing.
 */
export interface PullCheck {
  readonly name: string;
  /** The id of the GitHub App that reported it; null for a commit status. */
  readonly app: number | null;
  readonly state: "green" | "not green" | "running";
  /** Whether the base branch requires it. */
  readonly required: boolean;
  /** The commit it judged. */
  readonly head: string;
}

/** GitHub's word on whether the pull request can merge now (`MergeStateStatus`). */
const MERGE_STATES = [
  "BEHIND",
  "BLOCKED",
  "CLEAN",
  "DIRTY",
  "DRAFT",
  "HAS_HOOKS",
  "UNKNOWN",
  "UNSTABLE",
] as const;
export type MergeState = (typeof MERGE_STATES)[number];

export interface PullState {
  /** GraphQL's id, which arming and disarming take. */
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly state: "OPEN" | "CLOSED" | "MERGED";
  readonly draft: boolean;
  /** The head is in another repository. */
  readonly crossRepository: boolean;
  readonly headRef: string;
  readonly head: string;
  readonly base: string;
  /** Null for an account that was deleted. */
  readonly author: string | null;
  readonly mergeCommit: string | null;
  readonly armed: boolean;
  /** The issues it closes. */
  readonly issues: readonly number[];
  readonly changedFiles: number;
  readonly mergeState: MergeState;
  /** How many reviewers' last word is a request for changes. */
  readonly changesRequested: number;
  readonly openThreads: number;
  readonly checks: readonly PullCheck[];
  /** The lists GitHub cut off after one page. */
  readonly unread: readonly ("checks" | "reviews" | "review threads")[];
}

/** An open pull request as the list names it. */
export interface OpenPull {
  readonly id: string;
  readonly number: number;
  readonly head: string;
  readonly base: string;
  readonly armed: boolean;
}

const pageInfo = z.object({ hasNextPage: z.boolean() });
const listOf = <T extends z.ZodType>(node: T) => z.object({ pageInfo, nodes: z.array(node) });
const armedSchema = z.object({ enabledAt: z.string() }).nullable();

const checkSchema = z.discriminatedUnion("__typename", [
  z.object({
    __typename: z.literal("CheckRun"),
    name: z.string(),
    status: z.string(),
    conclusion: z.string().nullable(),
    isRequired: z.boolean(),
    checkSuite: z.object({ app: z.object({ databaseId: z.number().nullable() }).nullable() }),
  }),
  z.object({
    __typename: z.literal("StatusContext"),
    context: z.string(),
    state: z.string(),
    isRequired: z.boolean(),
  }),
]);

const commitSchema = z.object({
  oid: commitSha,
  statusCheckRollup: z.object({ contexts: listOf(checkSchema) }).nullable(),
});

const pullSchema = z.object({
  id: z.string().min(1),
  number: z.int().positive(),
  title: z.string(),
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  isDraft: z.boolean(),
  isCrossRepository: z.boolean(),
  headRefName: z.string(),
  headRefOid: commitSha,
  baseRefName: z.string(),
  changedFiles: z.int().nonnegative(),
  mergeStateStatus: z.enum(MERGE_STATES),
  author: z.object({ login: z.string() }).nullable(),
  mergeCommit: z.object({ oid: commitSha }).nullable(),
  autoMergeRequest: armedSchema,
  closingIssuesReferences: z.object({ nodes: z.array(z.object({ number: z.int() })) }),
  latestOpinionatedReviews: listOf(z.object({ state: z.string() })),
  reviewThreads: listOf(z.object({ isResolved: z.boolean() })),
  commits: z.object({ nodes: z.array(z.object({ commit: commitSchema })) }),
});

const answerSchema = z.object({
  data: z.object({
    repository: z.object({
      defaultBranchRef: z.object({ name: z.string().min(1), target: z.object({ oid: commitSha }) }),
      pullRequest: pullSchema,
    }),
  }),
});

const openSchema = z.object({
  data: z.object({
    repository: z.object({
      pullRequests: z.object({
        pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
        nodes: z.array(
          z.object({
            id: z.string().min(1),
            number: z.int().positive(),
            headRefOid: commitSha,
            baseRefName: z.string(),
            autoMergeRequest: armedSchema,
          }),
        ),
      }),
    }),
  }),
});

const compareSchema = z.object({
  files: z.array(z.object({ filename: z.string(), previous_filename: z.string().optional() })),
});

function answered<T>(schema: z.ZodType<T>, json: unknown): T {
  const result = schema.safeParse(json);
  if (result.success) return result.data;
  throw new GithubResponseError(issueLines(result.error.issues));
}

const ended = (green: boolean, running: boolean): PullCheck["state"] =>
  running ? "running" : green ? "green" : "not green";

function checkOf(node: z.infer<typeof checkSchema>, head: string): PullCheck {
  const required = node.isRequired;
  if (node.__typename === "StatusContext") {
    const running = node.state === "PENDING" || node.state === "EXPECTED";
    const state = ended(node.state === "SUCCESS", running);
    return { name: node.context, app: null, state, required, head };
  }
  const state = ended(node.conclusion === "SUCCESS", node.status !== "COMPLETED");
  const app = node.checkSuite.app?.databaseId ?? null;
  return { name: node.name, app, state, required, head };
}

type PullNode = z.infer<typeof pullSchema>;

function unreadLists(pull: PullNode): PullState["unread"] {
  const contexts = pull.commits.nodes[0]?.commit.statusCheckRollup?.contexts;
  return [
    ...(contexts?.pageInfo.hasNextPage === true ? (["checks"] as const) : []),
    ...(pull.latestOpinionatedReviews.pageInfo.hasNextPage ? (["reviews"] as const) : []),
    ...(pull.reviewThreads.pageInfo.hasNextPage ? (["review threads"] as const) : []),
  ];
}

function pullOf(pull: PullNode): PullState {
  const commit = pull.commits.nodes[0]?.commit;
  const contexts = commit?.statusCheckRollup?.contexts.nodes ?? [];
  const reviews = pull.latestOpinionatedReviews.nodes;
  return {
    id: pull.id,
    number: pull.number,
    title: pull.title,
    state: pull.state,
    draft: pull.isDraft,
    crossRepository: pull.isCrossRepository,
    headRef: pull.headRefName,
    head: pull.headRefOid,
    base: pull.baseRefName,
    author: pull.author?.login ?? null,
    mergeCommit: pull.mergeCommit?.oid ?? null,
    armed: pull.autoMergeRequest !== null,
    issues: pull.closingIssuesReferences.nodes.map(({ number }) => number),
    changedFiles: pull.changedFiles,
    mergeState: pull.mergeStateStatus,
    changesRequested: reviews.filter(({ state }) => state === "CHANGES_REQUESTED").length,
    openThreads: pull.reviewThreads.nodes.filter(({ isResolved }) => !isResolved).length,
    checks: contexts.map((node) => checkOf(node, commit?.oid ?? "")),
    unread: unreadLists(pull),
  };
}

/** The answer of `PULL_QUERY`; throws a `GithubResponseError` naming each field it lacks. */
export function parsePullAnswer(json: unknown): {
  readonly branch: string;
  readonly tip: string;
  readonly pull: PullState;
} {
  const { defaultBranchRef, pullRequest } = answered(answerSchema, json).data.repository;
  const { name, target } = defaultBranchRef;
  return { branch: name, tip: target.oid, pull: pullOf(pullRequest) };
}

/** One page of `OPEN_PULLS_QUERY`. */
export function parseOpenPulls(json: unknown): {
  readonly pulls: readonly OpenPull[];
  readonly next: string | null;
} {
  const { nodes, pageInfo: page } = answered(openSchema, json).data.repository.pullRequests;
  const pulls = nodes.map(({ id, number, headRefOid, baseRefName, autoMergeRequest }) => ({
    id,
    number,
    head: headRefOid,
    base: baseRefName,
    armed: autoMergeRequest !== null,
  }));
  return { pulls, next: page.hasNextPage ? page.endCursor : null };
}

/** GitHub lists at most this many files of a comparison, without a word when there are more. */
const COMPARE_MAX = 300;

/**
 * The files `GET /compare/<base>...<head>` names, a renamed one under both names. Null when they
 * are not the pull request's `expected` files, or so many that GitHub may have left some out.
 */
export function parseChangedFiles(json: unknown, expected: number): readonly string[] | null {
  const { files } = answered(compareSchema, json);
  if (files.length !== expected || files.length >= COMPARE_MAX) return null;
  return files.flatMap(({ filename, previous_filename: before }) =>
    before === undefined ? [filename] : [filename, before],
  );
}

const landedSchema = z.object({
  message: z.string(),
  parents: z.array(z.object({ sha: commitSha })),
});

/** `GET /git/commits/<sha>`: what the commit landed on, and its message as K-2 reads it. */
export function parseLandedCommit(json: unknown): {
  readonly parent: string | null;
  readonly subject: string;
  readonly body: string;
} {
  const { message, parents } = answered(landedSchema, json);
  const [subject = "", ...rest] = message.split("\n");
  return { parent: parents[0]?.sha ?? null, subject, body: rest.join("\n").trim() };
}

/** Whether the head of `GET /compare/<branch>...<head>` is a commit the branch holds. */
export function parseOnBranch(json: unknown): boolean {
  const { status } = answered(z.object({ status: z.string() }), json);
  return status === "identical" || status === "behind";
}
