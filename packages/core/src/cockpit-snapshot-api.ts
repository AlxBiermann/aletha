// The GitHub API side of `aletha cockpit fetch`, pure: the GraphQL queries and the mapping of each
// answer to the snapshot's shapes. Logins, the titles of `aletha/*` check runs and the bodies of
// comments are read to tell kinds apart, to count and to find one link, and are dropped here. The
// HTTP calls live in the CLI (`cockpit/fetch.ts`).
import { z } from "zod";
import { CHECK_CONCLUSIONS, OPEN_TEXT_MAX, cappedLine } from "./cockpit-snapshot.ts";
import type {
  OpenCheck,
  OpenEvidence,
  OpenPull,
  OpenReview,
  TicketAuthor,
} from "./cockpit-snapshot.ts";
import { EvidenceError, evidenceBundlePath, parseEvidenceBundle } from "./evidence.ts";
import { GATE_GROUPS, gateGroupName } from "./gate-group.ts";
import { actorSchema, authorKind } from "./github-actor.ts";
import { GithubResponseError } from "./github-snapshot-api.ts";
import { commitSha, issueLines, timestamp } from "./github-snapshot.ts";

const PAGE_INFO = "pageInfo { hasNextPage endCursor }";
const FIRST = "first: 100";

/**
 * The lists of a pull request that can take more than one page, each as a selection with its page
 * arguments. Reviews are the latest opinion per person with write access.
 */
const LISTS = {
  files: (page: string) => `files(${page}) { ${PAGE_INFO} nodes { path changeType } }`,
  reviews: (page: string) =>
    `reviews: latestOpinionatedReviews(${page}, writersOnly: true) { ${PAGE_INFO} nodes { state commit { oid } author { __typename login } } }`,
  threads: (page: string) =>
    `threads: reviewThreads(${page}) { ${PAGE_INFO} nodes { isResolved } }`,
  comments: (page: string) =>
    `comments(${page}) { ${PAGE_INFO} nodes { body author { __typename login } } }`,
  commits: (page: string) =>
    `commits(last: 1) { nodes { commit { oid statusCheckRollup { contexts(${page}) { ${PAGE_INFO} nodes { __typename ... on CheckRun { name conclusion title } ... on StatusContext { context state } } } } } } }`,
} as const;

/** A list of `LISTS`: what `openPullPageQuery` asks the next page of. */
export type OpenPullList = keyof typeof LISTS;

const LIST_NAMES = Object.keys(LISTS) as readonly OpenPullList[];

/** What is asked of an open pull request, with the first page of its lists. */
const PULL_FIELDS = `number title headRefOid headRefName baseRefName isDraft createdAt
        author { __typename login }
        autoMergeRequest { enabledAt }
        ${LIST_NAMES.map((name) => LISTS[name](FIRST)).join("\n        ")}`;

/** The open pull requests, oldest first, 20 a page, each with the first page of its lists. */
export const OPEN_PULLS_QUERY = `query($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    url
    defaultBranchRef { name }
    pullRequests(states: OPEN, orderBy: {field: CREATED_AT, direction: ASC}, first: 20, after: $cursor) {
      ${PAGE_INFO}
      nodes {
        ${PULL_FIELDS}
      }
    }
  }
}`;

/** Pull request `number` alone, asked for as `OPEN_PULLS_QUERY` asks for all of them. */
export const OPEN_PULL_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    url
    defaultBranchRef { name }
    pullRequest(number: $number) {
        ${PULL_FIELDS}
    }
  }
}`;

/** The next page of `list` of pull request `number` after `cursor`, with the head it is read at. */
export function openPullPageQuery(list: OpenPullList): string {
  return `query($owner: String!, $name: String!, $number: Int!, $cursor: String!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      headRefOid
      ${LISTS[list](`${FIRST}, after: $cursor`)}
    }
  }
}`;
}

const listOf = <T extends z.ZodType>(node: T) =>
  z.object({
    // Without a cursor the rest of the list would be left out without a word.
    pageInfo: z
      .object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() })
      .refine(({ hasNextPage, endCursor }) => !hasNextPage || endCursor !== null, {
        path: ["endCursor"],
        message: "must name the next page",
      }),
    nodes: z.array(node),
  });

const upperConclusions = CHECK_CONCLUSIONS.map((name) => name.toUpperCase());

const contextSchema = z.discriminatedUnion("__typename", [
  z.object({
    __typename: z.literal("CheckRun"),
    name: z.string(),
    conclusion: z.enum(upperConclusions).nullable(),
    title: z.string().nullable(),
  }),
  z.object({
    __typename: z.literal("StatusContext"),
    context: z.string(),
    state: z.enum(["ERROR", "EXPECTED", "FAILURE", "PENDING", "SUCCESS"]),
  }),
]);

const LIST_SCHEMAS = {
  files: listOf(z.object({ path: z.string().min(1), changeType: z.string() })),
  reviews: listOf(
    z.object({
      state: z.enum(["APPROVED", "CHANGES_REQUESTED", "DISMISSED"]),
      commit: z.object({ oid: commitSha }).nullable(),
      author: actorSchema.nullable(),
    }),
  ),
  threads: listOf(z.object({ isResolved: z.boolean() })),
  comments: listOf(z.object({ body: z.string(), author: actorSchema.nullable() })),
  commits: z.object({
    nodes: z.array(
      z.object({
        commit: z.object({
          oid: commitSha,
          statusCheckRollup: z.object({ contexts: listOf(contextSchema) }).nullable(),
        }),
      }),
    ),
  }),
} as const;

const pullSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  headRefOid: commitSha,
  headRefName: z.string().min(1),
  baseRefName: z.string().min(1),
  isDraft: z.boolean(),
  createdAt: timestamp,
  author: actorSchema.nullable(),
  autoMergeRequest: z.object({ enabledAt: timestamp.nullable() }).nullable(),
  ...LIST_SCHEMAS,
});

const pageSchema = z.object({
  data: z.object({
    repository: z.object({
      url: z.string(),
      defaultBranchRef: z.object({ name: z.string().min(1) }),
      pullRequests: listOf(pullSchema),
    }),
  }),
});

const onePullSchema = z.object({
  data: z.object({
    repository: z.object({
      url: z.string(),
      defaultBranchRef: z.object({ name: z.string().min(1) }),
      pullRequest: pullSchema,
    }),
  }),
});

const morePageSchema = z.object({
  data: z.object({
    repository: z.object({
      pullRequest: z.object({ headRefOid: commitSha, ...z.object(LIST_SCHEMAS).partial().shape }),
    }),
  }),
});

function parseResponse<T>(schema: z.ZodType<T>, json: unknown): T {
  const result = schema.safeParse(json);
  if (result.success) return result.data;
  throw new GithubResponseError(issueLines(result.error.issues));
}

/** Part of a pull request's lists, as one answer holds them. */
export interface OpenPullLists {
  readonly files: readonly { readonly path: string; readonly renamed: boolean }[];
  readonly reviews: readonly OpenReview[];
  readonly unresolvedThreads: number;
  /** The link of the evidence page of this head; null when these comments hold none. */
  readonly evidencePage: string | null;
  readonly checks: readonly OpenCheck[];
  /** Per list with a further page, its cursor. */
  readonly more: readonly { readonly list: OpenPullList; readonly cursor: string }[];
}

/** A pull request of a page: what the snapshot keeps of it but the ticket and the evidence. */
export interface ListedOpenPull {
  readonly pull: Omit<OpenPull, keyof OpenPullLists | "renamed" | "ticket" | "evidence">;
  readonly lists: OpenPullLists;
}

/** One page of `OPEN_PULLS_QUERY`; `next` is the cursor of the next page, null on the last. */
export interface OpenPullsPage {
  readonly url: string;
  readonly defaultBranch: string;
  readonly pulls: readonly ListedOpenPull[];
  readonly next: string | null;
}

/** The marker the comment with the evidence page's link starts with (`evidence-link` in CI). */
const PAGE_MARKER = "<!-- aletha:evidence-page -->";
const PAGE_LINK =
  /^\[Open the evidence page\]\((\S+\/actions\/runs\/\d+\/artifacts\/\d+)\) of `([0-9a-f]{7,40})`/m;

type Comments = z.infer<(typeof LIST_SCHEMAS)["comments"]>["nodes"];

/** Whether GitHub Actions wrote the comment as its bot; a person can write the marker too. */
function isPageComment({ body, author }: Comments[number]): boolean {
  if (author?.__typename !== "Bot" || !body.startsWith(PAGE_MARKER)) return false;
  return /^github-actions(\[bot\])?$/.test(author.login);
}

/**
 * The link of the evidence page of `head` in the repository at `url`: only from a comment of
 * `github-actions[bot]` that starts with the marker, only an Actions artifact of this repository,
 * and only when the comment names this head: the comment of an older one links older media.
 */
function evidencePageIn(
  comments: readonly Comments[number][],
  head: string,
  url: string,
): string | null {
  const links = comments.filter(isPageComment).flatMap(({ body }) => {
    const [, link = "", sha = ""] = PAGE_LINK.exec(body) ?? [];
    const own = link.startsWith(`${url}/actions/runs/`) && sha !== "" && head.startsWith(sha);
    return own ? [link] : [];
  });
  return links[0] ?? null;
}

const GROUP_NAMES: readonly string[] = GATE_GROUPS.map(gateGroupName);

/**
 * The counts in the title `aletha gate publish` gives a group's check run (`check-run.ts`): `4
 * checks passed` or `1 of 4 checks failed: …`. Null for any other title.
 */
function countsOf(title: string | null): OpenCheck["counts"] {
  const text = title ?? "";
  const green = /^(\d{1,6}) checks? passed$/.exec(text)?.[1];
  if (green !== undefined) return { passed: Number(green), total: Number(green) };
  const [, failed, total] = /^(\d{1,6}) of (\d{1,6}) checks? failed: /.exec(text) ?? [];
  if (failed === undefined || Number(failed) > Number(total)) return null;
  return { passed: Number(total) - Number(failed), total: Number(total) };
}

const STATUS_CONCLUSIONS = {
  SUCCESS: "success",
  FAILURE: "failure",
  ERROR: "failure",
  PENDING: null,
  EXPECTED: null,
} as const;

function checkOf(context: z.infer<typeof contextSchema>): OpenCheck {
  if (context.__typename === "StatusContext") {
    const conclusion = STATUS_CONCLUSIONS[context.state];
    return { name: cappedLine(context.context), conclusion, counts: null };
  }
  const name = cappedLine(context.name);
  const conclusion =
    CHECK_CONCLUSIONS.find((known) => known.toUpperCase() === context.conclusion) ?? null;
  return { name, conclusion, counts: GROUP_NAMES.includes(name) ? countsOf(context.title) : null };
}

type Pages = Pick<z.infer<(typeof LIST_SCHEMAS)["files"]>, "pageInfo">;
type AnyLists = Partial<{ [L in OpenPullList]: z.infer<(typeof LIST_SCHEMAS)[L]> | undefined }>;

/** The checks list of a `commits` answer; none without a check, or for another commit than `head`. */
function contextsOf(commits: AnyLists["commits"], head: string) {
  const commit = commits?.nodes[0]?.commit;
  return commit?.oid === head ? commit.statusCheckRollup?.contexts : undefined;
}

/** Per list with a further page, its cursor; `lists` holds the checks under `commits`. */
function morePages(lists: Partial<Record<OpenPullList, Pages | undefined>>): OpenPullLists["more"] {
  return LIST_NAMES.flatMap((list) => {
    const { hasNextPage = false, endCursor = null } = lists[list]?.pageInfo ?? {};
    return hasNextPage && endCursor !== null ? [{ list, cursor: endCursor }] : [];
  });
}

/** The nodes of a list this answer may lack. */
const nodesOf = <T>(list: { readonly nodes: readonly T[] } | undefined): readonly T[] =>
  list?.nodes ?? [];

const fileOf = ({ path, changeType }: NonNullable<AnyLists["files"]>["nodes"][number]) => ({
  path,
  renamed: changeType === "RENAMED",
});

/** The reviews by people other than the pull request's `author`, without who gave them. */
function humanReviews(
  reviews: readonly NonNullable<AnyLists["reviews"]>["nodes"][number][],
  author: string | null,
): OpenReview[] {
  return reviews
    .filter((review) => authorKind(review.author, author) === "human")
    .map(({ state, commit }) => ({ state, commit: commit?.oid ?? null }));
}

/** What `lists`, read at `head`, hold for the snapshot; `author` is the pull request's login. */
function mappedLists(
  lists: AnyLists,
  { head, author, url }: { head: string; author: string | null; url: string },
): OpenPullLists {
  const contexts = contextsOf(lists.commits, head);
  return {
    files: nodesOf(lists.files).map(fileOf),
    reviews: humanReviews(nodesOf(lists.reviews), author),
    unresolvedThreads: nodesOf(lists.threads).filter(({ isResolved }) => !isResolved).length,
    evidencePage: evidencePageIn(nodesOf(lists.comments), head, url),
    checks: nodesOf(contexts).map(checkOf),
    more: morePages({ ...lists, commits: contexts }),
  };
}

/** The pull request `node` of the repository at `url`. */
function listedPull(node: z.infer<typeof pullSchema>, url: string): ListedOpenPull {
  const kind = authorKind(node.author, null);
  const read = { head: node.headRefOid, author: node.author?.login ?? null, url };
  return {
    pull: {
      number: node.number,
      title: cappedLine(node.title),
      headSha: node.headRefOid,
      headBranch: node.headRefName,
      base: node.baseRefName,
      draft: node.isDraft,
      createdAt: node.createdAt,
      author: kind === "pr-author" ? "unknown" : kind,
      autoMerge: node.autoMergeRequest !== null,
    },
    lists: mappedLists(node, read),
  };
}

/** Maps an `OPEN_PULL_QUERY` answer, as a page that holds this pull request alone. */
export function parseOpenPull(json: unknown): Pick<OpenPullsPage, "url" | "defaultBranch"> & {
  readonly listed: ListedOpenPull;
} {
  const { url, defaultBranchRef, pullRequest } = parseResponse(onePullSchema, json).data.repository;
  return { url, defaultBranch: defaultBranchRef.name, listed: listedPull(pullRequest, url) };
}

/** Maps an `OPEN_PULLS_QUERY` answer; throws a `GithubResponseError` naming a missing field. */
export function parseOpenPullsPage(json: unknown): OpenPullsPage {
  const { url, defaultBranchRef, pullRequests } = parseResponse(pageSchema, json).data.repository;
  const pulls = pullRequests.nodes.map((node) => listedPull(node, url));
  const { hasNextPage, endCursor } = pullRequests.pageInfo;
  return { url, defaultBranch: defaultBranchRef.name, pulls, next: hasNextPage ? endCursor : null };
}

/** What a further page of a pull request's lists is read for. */
interface ReadAt {
  readonly head: string;
  readonly url: string;
}

/**
 * Maps an `openPullPageQuery` answer for the pull request read at `head`; null when its head has
 * moved since, so that no snapshot mixes two heads. The author's own review cannot be told apart
 * here, and need not: GitHub lets nobody approve or refuse their own pull request.
 */
export function parseOpenPullPage(json: unknown, { head, url }: ReadAt): OpenPullLists | null {
  const { headRefOid, ...lists } = parseResponse(morePageSchema, json).data.repository.pullRequest;
  return headRefOid === head ? mappedLists(lists, { head, author: null, url }) : null;
}

/** `first` and `more`, the pages of one pull request's lists, as one; `more` is the later one. */
export function joinedLists(first: OpenPullLists, more: OpenPullLists): OpenPullLists {
  return {
    files: [...first.files, ...more.files],
    reviews: [...first.reviews, ...more.reviews],
    unresolvedThreads: first.unresolvedThreads + more.unresolvedThreads,
    evidencePage: first.evidencePage ?? more.evidencePage,
    checks: [...first.checks, ...more.checks],
    more: more.more,
  };
}

const TRUSTED = ["OWNER", "MEMBER", "COLLABORATOR"];
const ticketSchema = z.object({
  author_association: z.string(),
  user: z.object({ type: z.string() }).nullable(),
});

/** Who wrote the ticket in a `GET /repos/{o}/{r}/issues/{n}` answer, as a kind. */
export function parseTicketAuthor(json: unknown): TicketAuthor {
  const { author_association: association, user } = parseResponse(ticketSchema, json);
  if (user === null) return "unknown";
  if (TRUSTED.includes(association)) return "member";
  return user.type === "Bot" ? "app" : "stranger";
}

const listingSchema = z.array(z.object({ name: z.string(), type: z.string() }));

/** A bundle folder as the contents API lists it, in the form `parseEvidenceBundle` takes. */
export type BundleListing = readonly { readonly name: string; readonly isFile: boolean }[];

/**
 * The entries of a `GET /repos/{o}/{r}/contents/{folder}` answer; `no folder` when a file or a link
 * has its name, which GitHub answers with one object: a pull request must not end the fetch so.
 */
export function parseBundleListing(json: unknown): BundleListing | "no folder" {
  if (typeof json === "object" && json !== null && !Array.isArray(json)) return "no folder";
  return parseResponse(listingSchema, json).map(({ name, type }) => ({
    name,
    isFile: type === "file",
  }));
}

const contentSchema = z.object({ type: z.string(), encoding: z.string(), content: z.string() });

/**
 * The base64 text of a file in a `GET /repos/{o}/{r}/contents/{file}` answer without its line
 * breaks; null when GitHub left it out, which it does above 1 MB.
 */
export function parseFileContent(json: unknown): string | null {
  const { type, encoding, content } = parseResponse(contentSchema, json);
  return type === "file" && encoding === "base64" ? content.replace(/\s/g, "") : null;
}

const invalid = (problem: string): OpenEvidence => ({
  state: "invalid",
  problem: cappedLine(problem).slice(0, OPEN_TEXT_MAX),
});

/**
 * The evidence of ticket `issue` from the text of its `evidence.json` (null: too large to be
 * returned) and the listing of its folder; an invalid bundle keeps its first problem.
 */
export function openEvidence(
  issue: number,
  text: string | null,
  listing: BundleListing,
): OpenEvidence {
  const file = evidenceBundlePath(issue);
  if (text === null) return invalid(`${file}: larger than the 1 MB the contents API returns`);
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch (error) {
    // A record nested deep enough ends in a RangeError.
    if (!(error instanceof SyntaxError || error instanceof RangeError)) throw error;
    return invalid(`${file}: not JSON`);
  }
  try {
    const { runs } = parseEvidenceBundle(input, issue, listing);
    const proofs = runs.map(({ id, exitCode, expectExit, changeHash, artifacts = [] }) => ({
      id,
      exitCode,
      expectExit,
      changeHash: changeHash ?? null,
      media: artifacts.filter(({ kind }) => kind !== "trace").length,
    }));
    return { state: "valid", proofs };
  } catch (error) {
    if (!(error instanceof EvidenceError)) throw error;
    return invalid(error.issues[0] ?? `${file}: invalid`);
  }
}
