// The GitHub API side of `trellis correct fetch`, pure: the GraphQL queries and the mapping of each
// response to the snapshot's shapes. Logins are read only to tell the author kinds apart; no
// comment or review text is ever requested. The HTTP calls live in the CLI.
import { z } from "zod";
import { REVIEW_STATES } from "./correction-github.ts";
import type {
  AuthorKind,
  CollectedPull,
  CorrectionReview,
  CorrectionThread,
} from "./correction-github.ts";
import { GithubResponseError } from "./github-snapshot-api.ts";
import { issueLines, timestamp } from "./github-snapshot.ts";

/** A page of reviews: who wrote each, never what. */
const REVIEW_PAGE = `pageInfo { hasNextPage endCursor }
        nodes { url state submittedAt author { __typename login } }`;

/**
 * A page of review threads, each by its first comment: where and who, never what; `state` tells
 * a comment of a pending review (a draft only its author sees) apart.
 */
const THREAD_PAGE = `pageInfo { hasNextPage endCursor }
        nodes { comments(first: 1) { nodes { url createdAt path line state author { __typename login } } } }`;

/**
 * Pull requests in every state, most recently updated first, 50 a page, with their first 100
 * reviews and review threads; `owner`, `name` and `cursor` are variables.
 */
export const CORRECTION_PULLS_QUERY = `query($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(orderBy: {field: UPDATED_AT, direction: DESC}, first: 50, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number url headRefName state createdAt closedAt mergedAt updatedAt
        author { login }
        reviews(first: 100) { ${REVIEW_PAGE} }
        reviewThreads(first: 100) { ${THREAD_PAGE} }
      }
    }
  }
}`;

/** The next 100 reviews of pull request `number` after `cursor`. */
export const CORRECTION_REVIEWS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $cursor: String!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviews(first: 100, after: $cursor) { ${REVIEW_PAGE} }
    }
  }
}`;

/** The next 100 review threads of pull request `number` after `cursor`. */
export const CORRECTION_THREADS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $cursor: String!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $cursor) { ${THREAD_PAGE} }
    }
  }
}`;

const actorSchema = z.object({ __typename: z.string().min(1), login: z.string().min(1) });
type Actor = z.infer<typeof actorSchema>;

/**
 * The kind of `actor` on a pull request by `prAuthor` (a login; null: a deleted account), in this
 * order: `unknown` without an actor (a deleted account), `bot` for `__typename` `Bot` or a login
 * ending in `[bot]`, `pr-author` for the pull request's author (logins compared
 * case-insensitively, as GitHub does), else `human`.
 */
export function authorKind(actor: Actor | null, prAuthor: string | null): AuthorKind {
  if (actor === null) return "unknown";
  if (actor.__typename === "Bot" || actor.login.endsWith("[bot]")) return "bot";
  if (prAuthor?.toLowerCase() === actor.login.toLowerCase()) return "pr-author";
  return "human";
}

const pageInfoSchema = z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() });

const reviewsSchema = z.object({
  pageInfo: pageInfoSchema,
  nodes: z.array(
    z.object({
      url: z.string().min(1),
      state: z.enum([...REVIEW_STATES, "PENDING"]),
      submittedAt: timestamp.nullable(),
      author: actorSchema.nullable(),
    }),
  ),
});

const threadsSchema = z.object({
  pageInfo: pageInfoSchema,
  nodes: z.array(
    z.object({
      comments: z.object({
        nodes: z.array(
          z.object({
            url: z.string().min(1),
            createdAt: timestamp,
            path: z.string().min(1),
            line: z.number().int().positive().nullable(),
            state: z.enum(["PENDING", "SUBMITTED"]),
            author: actorSchema.nullable(),
          }),
        ),
      }),
    }),
  ),
});

const pullSchema = z.object({
  number: z.number().int().positive(),
  url: z.string().min(1),
  headRefName: z.string().min(1),
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  createdAt: timestamp,
  closedAt: timestamp.nullable(),
  mergedAt: timestamp.nullable(),
  updatedAt: timestamp,
  author: z.object({ login: z.string().min(1) }).nullable(),
  reviews: reviewsSchema,
  reviewThreads: threadsSchema,
});

const pullsPageSchema = z.object({
  data: z.object({
    repository: z.object({
      pullRequests: z.object({ pageInfo: pageInfoSchema, nodes: z.array(pullSchema) }),
    }),
  }),
});

function parseResponse<T>(schema: z.ZodType<T>, json: unknown): T {
  const result = schema.safeParse(json);
  if (result.success) return result.data;
  throw new GithubResponseError(issueLines(result.error.issues));
}

/** The cursor of the next page, or null on the last one. */
const nextOf = ({ hasNextPage, endCursor }: z.infer<typeof pageInfoSchema>) =>
  hasNextPage ? endCursor : null;

/** The submitted reviews of `connection`; a `PENDING` one (a draft only its author sees) is left out. */
function reviewsOf(connection: z.infer<typeof reviewsSchema>, prAuthor: string | null) {
  const reviews: CorrectionReview[] = [];
  for (const { url, state, submittedAt, author } of connection.nodes) {
    if (state === "PENDING" || submittedAt === null) continue;
    reviews.push({ url, state, submittedAt, author: authorKind(author, prAuthor) });
  }
  return { reviews, next: nextOf(connection.pageInfo) };
}

/**
 * The threads of `connection` by their first comment; a thread without one, or whose first comment
 * belongs to a pending review (a draft), is left out.
 */
function threadsOf(connection: z.infer<typeof threadsSchema>, prAuthor: string | null) {
  const threads: CorrectionThread[] = [];
  for (const { comments } of connection.nodes) {
    const first = comments.nodes[0];
    if (first === undefined || first.state === "PENDING") continue;
    const { url, createdAt, path, line, author } = first;
    threads.push({ url, createdAt, path, line, author: authorKind(author, prAuthor) });
  }
  return { threads, next: nextOf(connection.pageInfo) };
}

/**
 * A pull request of a page: the pull as collected so far, its author's login (only to tell
 * `pr-author` apart on later pages; never written) and the cursors of its further review and
 * thread pages (null: complete).
 */
export interface PagedPull {
  readonly pull: CollectedPull;
  readonly author: string | null;
  readonly reviewsAfter: string | null;
  readonly threadsAfter: string | null;
}

/** One page of `CORRECTION_PULLS_QUERY` and the cursor of the next (null: the last). */
export interface CorrectionPullsPage {
  readonly pulls: readonly PagedPull[];
  readonly next: string | null;
}

const STATES = { OPEN: "open", CLOSED: "closed", MERGED: "merged" } as const;

/** Maps a `CORRECTION_PULLS_QUERY` response; throws a `GithubResponseError` naming a missing field. */
export function parseCorrectionPullsPage(json: unknown): CorrectionPullsPage {
  const { pullRequests } = parseResponse(pullsPageSchema, json).data.repository;
  const pulls = pullRequests.nodes.map((node): PagedPull => {
    const author = node.author?.login ?? null;
    const reviews = reviewsOf(node.reviews, author);
    const threads = threadsOf(node.reviewThreads, author);
    const { number, url, headRefName, createdAt, closedAt, mergedAt, updatedAt } = node;
    return {
      pull: {
        number,
        url,
        headRefName,
        state: STATES[node.state],
        createdAt,
        closedAt,
        mergedAt,
        reviews: reviews.reviews,
        threads: threads.threads,
        updatedAt,
      },
      author,
      reviewsAfter: reviews.next,
      threadsAfter: threads.next,
    };
  });
  return { pulls, next: nextOf(pullRequests.pageInfo) };
}

const reviewsPageSchema = z.object({
  data: z.object({
    repository: z.object({ pullRequest: z.object({ reviews: reviewsSchema }) }),
  }),
});

const threadsPageSchema = z.object({
  data: z.object({
    repository: z.object({ pullRequest: z.object({ reviewThreads: threadsSchema }) }),
  }),
});

/** Maps a `CORRECTION_REVIEWS_QUERY` response for a pull request by `prAuthor`. */
export function parseReviewsPage(json: unknown, prAuthor: string | null) {
  const { reviews } = parseResponse(reviewsPageSchema, json).data.repository.pullRequest;
  return reviewsOf(reviews, prAuthor);
}

/** Maps a `CORRECTION_THREADS_QUERY` response for a pull request by `prAuthor`. */
export function parseThreadsPage(json: unknown, prAuthor: string | null) {
  const { reviewThreads } = parseResponse(threadsPageSchema, json).data.repository.pullRequest;
  return threadsOf(reviewThreads, prAuthor);
}

/**
 * True when no later page can hold a pull request updated on or after `since`: the page is empty
 * or its last one was updated before `since` (pages run from the latest update back).
 */
export function pageEndsBefore(page: CorrectionPullsPage, since: string): boolean {
  const last = page.pulls.at(-1);
  return last === undefined || Date.parse(last.pull.updatedAt) < Date.parse(`${since}T00:00:00Z`);
}

/**
 * After a fetch stopped between pages: the first UTC day from which on every pull request is
 * complete, given `lastRead`, the update time of the last pull request of the last whole page (null:
 * no page whole). Pages run from the latest update back, so the day after `lastRead`'s day is
 * complete (that day itself may go on on the next page). Null when there is no such day up to
 * `today`.
 */
export function completeFrom(lastRead: string | null, today: string): string | null {
  if (lastRead === null) return null;
  const next = new Date(Date.parse(`${lastRead.slice(0, 10)}T00:00:00Z`) + 24 * 60 * 60 * 1000);
  const day = next.toISOString().slice(0, 10);
  return day > today ? null : day;
}
