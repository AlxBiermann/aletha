import {
  OPEN_PULL_QUERY,
  evidenceDir,
  issueFromBranch,
  joinedLists,
  openEvidence,
  openPullPageQuery,
  parseBundleListing,
  parseFileContent,
  parseOpenPull,
  parseOpenPullPage,
  parseTicketAuthor,
} from "@aletha/core";
import type { ListedOpenPull, OpenPull, OpenRequired, OpenSnapshot } from "@aletha/core";
import { GithubFailure, branchRequiredChecks } from "../github/index.ts";
import type { GithubApi, SnapshotFetchPlan } from "../github/index.ts";

// How one open pull request is read from GitHub, with its further pages, its ticket, its evidence
// and the checks its base requires: for every one of a snapshot (`cockpit fetch`), and for one
// alone right before a review of it is sent (`cockpit serve`).

/** One fetch: its client, the repository, and its GraphQL address. */
export interface PullSession {
  /** Starts each refusal. */
  readonly command: string;
  readonly api: GithubApi;
  readonly plan: SnapshotFetchPlan;
  readonly graphql: URL;
}

/** What the first page says of the repository: its page and the prefix of its ticket branches. */
export interface PullRepository {
  readonly url: string;
  readonly branchPrefix: string;
}

/** What `read` returns; null when GitHub answered 404. */
async function found<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof GithubFailure && error.status === 404) return null;
    throw error;
  }
}

/** The lists of `listed` with every further page, read at the same head. */
async function wholeLists(
  { command, api, plan, graphql }: PullSession,
  url: string,
  listed: ListedOpenPull,
) {
  const { number, headSha: head } = listed.pull;
  let lists = listed.lists;
  let [next, ...waiting] = lists.more;
  while (next !== undefined) {
    const variables = { owner: plan.owner, name: plan.name, number, cursor: next.cursor };
    const query = openPullPageQuery(next.list);
    const page = await api.graphql(graphql, { query, variables }, (json) =>
      parseOpenPullPage(json, { head, url }),
    );
    if (page === null) {
      throw new GithubFailure([
        `${command}: the head of #${String(number)} moved while it was read; nothing written; run the same command again`,
      ]);
    }
    lists = joinedLists(lists, page);
    [next, ...waiting] = [...page.more, ...waiting];
  }
  return lists;
}

/** Who wrote ticket `number`; `unknown` when GitHub does not show it to the token. */
async function ticketAuthor({ api, plan }: PullSession, number: number) {
  const url = api.url(`/repos/${plan.owner}/${plan.name}/issues/${String(number)}`);
  const author = await found(async () => (await api.get(url, parseTicketAuthor)).value);
  return author ?? "unknown";
}

/**
 * The evidence of ticket `issue` at the commit `head`: the listing of its folder, then its
 * `evidence.json`. No other file is requested.
 */
async function evidenceAt({ api, plan }: PullSession, issue: number, head: string) {
  const folder = `/repos/${plan.owner}/${plan.name}/contents/${evidenceDir(issue).slice(0, -1)}`;
  const listing = await found(
    async () => (await api.get(api.url(folder, { ref: head }), parseBundleListing)).value,
  );
  if (listing === "no folder") return openEvidence(issue, "", []);
  if (listing?.some(({ name, isFile }) => isFile && name === "evidence.json") !== true) {
    return { state: "none" as const };
  }
  const file = api.url(`${folder}/evidence.json`, { ref: head });
  const { value: content } = await api.get(file, parseFileContent);
  const text = content === null ? null : Buffer.from(content, "base64").toString("utf8");
  return openEvidence(issue, text, listing);
}

/** The pull request as the snapshot holds it, with its further pages, ticket and evidence. */
export async function openPull(
  session: PullSession,
  { url, branchPrefix }: PullRepository,
  listed: ListedOpenPull,
): Promise<OpenPull> {
  const { pull } = listed;
  const { files, reviews, unresolvedThreads, evidencePage, checks } = await wholeLists(
    session,
    url,
    listed,
  );
  const number = issueFromBranch(pull.headBranch, branchPrefix);
  return {
    ...pull,
    files: files.map(({ path }) => path),
    renamed: files.filter(({ renamed }) => renamed).map(({ path }) => path),
    checks: [...checks],
    reviews: [...reviews],
    unresolvedThreads,
    evidencePage,
    ticket: number === null ? null : { number, author: await ticketAuthor(session, number) },
    evidence: number === null ? { state: "none" } : await evidenceAt(session, number, pull.headSha),
  };
}

/**
 * The checks each base branch of `pulls` requires. A workflow a ruleset requires is left out: its
 * rule names a file, and no check run says which file it came from.
 */
export async function requiredOf({ api, plan }: PullSession, pulls: readonly OpenPull[]) {
  const required: OpenRequired[] = [];
  for (const base of [...new Set(pulls.map((pull) => pull.base))].sort()) {
    const found = await branchRequiredChecks(api, `/repos/${plan.owner}/${plan.name}`, base);
    const names = found.checks.map(({ context }) => context);
    const checks = [...new Set(names.filter((name) => !name.startsWith(".github/workflows/")))];
    required.push({ base, known: found.unread.length === 0, checks: checks.sort() });
  }
  return required;
}

/** The text of `path` on `branch` as GitHub has it now; undefined when it is not there. */
async function branchText({ api, plan }: PullSession, path: string, branch: string) {
  const url = api.url(`/repos/${plan.owner}/${plan.name}/contents/${path}`, { ref: branch });
  const content = await found(async () => (await api.get(url, parseFileContent)).value);
  return content === null ? undefined : Buffer.from(content, "base64").toString("utf8");
}

/** One pull request as GitHub has it now, with the files of the default branch that judge it. */
export interface FreshPull {
  readonly open: OpenSnapshot;
  /** By path, the texts on the default branch; undefined for a file that is not there. */
  readonly texts: Readonly<Record<string, string | undefined>>;
}

/**
 * Reads pull request `number` and the files `paths` of the default branch from GitHub.
 * `prefixOf` gives the prefix of ticket branches from those texts.
 */
export async function freshPull(
  session: PullSession,
  number: number,
  paths: readonly string[],
  prefixOf: (branch: string, texts: FreshPull["texts"]) => string,
): Promise<FreshPull> {
  const { api, plan, graphql } = session;
  const variables = { owner: plan.owner, name: plan.name, number };
  const { url, defaultBranch, listed } = await api.graphql(
    graphql,
    { query: OPEN_PULL_QUERY, variables },
    parseOpenPull,
  );
  const texts: Record<string, string | undefined> = {};
  for (const path of paths) texts[path] = await branchText(session, path, defaultBranch);
  const branchPrefix = prefixOf(defaultBranch, texts);
  const pull = await openPull(session, { url, branchPrefix }, listed);
  const open: OpenSnapshot = {
    schema: 1,
    repo: `${plan.owner}/${plan.name}`,
    url,
    defaultBranch,
    fetchedAt: plan.fetchedAt,
    required: await requiredOf(session, [pull]),
    pulls: [pull],
  };
  return { open, texts };
}
