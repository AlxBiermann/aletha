// `aletha evidence comment`: the one comment on a pull request that links its evidence page (V-5;
// docs/architecture/gate-workflow.md). The installed workflow runs it from the default branch in
// the only job that may comment, on a URL a job that ran the pull request's code handed over.
import {
  EvidenceCommentError,
  GithubResponseError,
  REPO_NAME,
  checkApiUrl,
  evidenceCommentBody,
  evidenceCommentId,
} from "@aletha/core";
import { Command } from "commander";
import { GithubApi, GithubFailure, RateLimited, githubToken } from "../github/index.ts";
import type { FetchFn, GithubCaller } from "../github/index.ts";

const CALLER: GithubCaller = {
  command: "evidence comment",
  userAgent: "aletha-evidence-comment",
  access:
    "the token needs write access to Pull requests (in a workflow: permissions: { pull-requests: write }); a pull request from a fork gets a read-only token",
};
/** Pages of 100 comments that are searched for the comment of an earlier run. */
const MAX_PAGES = 50;

export interface CommentOptions {
  readonly pageUrl: string;
  readonly sha: string;
  readonly pr: string;
}

/** What `commentEvidence` reads besides the options; tests pass a stub `fetch`. */
export interface CommentContext {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly fetch: FetchFn;
  readonly now: () => number;
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
}

/** A refusal before any request. */
class CommentRefusal extends Error {}

function commentList(json: unknown): readonly unknown[] {
  if (Array.isArray(json)) return json;
  throw new GithubResponseError(["(root): expected the list of comments"]);
}

function writtenId(json: unknown): number {
  if (typeof json === "object" && json !== null && "id" in json && typeof json.id === "number") {
    return json.id;
  }
  throw new GithubResponseError(["id: expected the number of the written comment"]);
}

/** The id of the evidence comment among those at `first` and its next pages, or null. */
async function earlierComment(api: GithubApi, first: URL): Promise<number | null> {
  let next: URL | null = first;
  for (let page = 0; next !== null; page += 1) {
    // Guessing "none" here would add a second comment on every later push.
    if (page === MAX_PAGES) {
      throw new CommentRefusal(`more than ${String(MAX_PAGES * 100)} comments; nothing written`);
    }
    const reply: { value: readonly unknown[]; next: URL | null } = await api.get(next, commentList);
    const found = evidenceCommentId(reply.value);
    if (found !== null) return found;
    next = reply.next;
  }
  return null;
}

/** The API client and the repository, from the environment a workflow sets. */
function target(context: CommentContext) {
  const { env } = context;
  const repo = env.GITHUB_REPOSITORY ?? "";
  if (!REPO_NAME.test(repo)) {
    throw new CommentRefusal(`GITHUB_REPOSITORY ${JSON.stringify(repo)} is not <owner>/<name>`);
  }
  const checked = checkApiUrl(env.GITHUB_API_URL ?? "https://api.github.com");
  if (!("base" in checked)) {
    throw new CommentRefusal(checked.problem.replace("--api-url", "GITHUB_API_URL"));
  }
  const token = githubToken(env, CALLER);
  const { fetch, now } = context;
  return { repo, api: new GithubApi({ ...CALLER, base: checked.base, token, fetch, now }) };
}

/** Writes the comment and returns the line that says what was done. */
async function write(options: CommentOptions, context: CommentContext): Promise<string> {
  const { pageUrl, sha, pr } = options;
  const { env } = context;
  if (!/^[1-9][0-9]*$/.test(pr)) {
    throw new CommentRefusal(`--pr ${JSON.stringify(pr)} is no pull request number`);
  }
  const body = evidenceCommentBody({
    pageUrl,
    server: env.GITHUB_SERVER_URL ?? "https://github.com",
    repo: env.GITHUB_REPOSITORY ?? "",
    runId: env.GITHUB_RUN_ID ?? "",
    headSha: sha,
  });
  const { api, repo } = target(context);
  const list = `/repos/${repo}/issues/${pr}/comments`;
  const earlier = await earlierComment(api, api.url(list, { per_page: "100" }));
  if (earlier !== null) {
    const id = await api.patch(
      api.url(`/repos/${repo}/issues/comments/${String(earlier)}`),
      { body },
      writtenId,
    );
    return `updated the evidence comment ${String(id)}`;
  }
  if (pageUrl === "") return "no evidence page and no evidence comment: nothing to do";
  return `created the evidence comment ${String(await api.post(api.url(list), { body }, writtenId))}`;
}

function defaultContext(): CommentContext {
  return {
    env: process.env,
    fetch: (url, init) => fetch(url, init),
    now: () => Date.now(),
    log: (line) => {
      console.log(line);
    },
    error: (line) => {
      console.error(line);
    },
  };
}

/** The lines of a failure the command expects; any other error is thrown on. */
function failureLines(error: unknown): readonly string[] {
  if (error instanceof GithubFailure) return error.lines;
  if (error instanceof RateLimited) {
    const reset = error.resetAt ?? "a time GitHub did not name";
    return [`${CALLER.command}: ${error.call} rate limit reached; it resets at ${reset}`];
  }
  if (error instanceof CommentRefusal || error instanceof EvidenceCommentError) {
    return [`${CALLER.command}: ${error.message}`];
  }
  throw error;
}

/**
 * `aletha evidence comment`: links the page `--page-url` of the head commit `--sha` from the pull
 * request `--pr`, updating the comment an earlier run made; with an empty URL it only changes an
 * existing comment. Everything is checked before a request is sent. Returns the exit code.
 */
export async function commentEvidence(
  options: CommentOptions,
  context: CommentContext = defaultContext(),
): Promise<number> {
  try {
    context.log(await write(options, context));
    return 0;
  } catch (error) {
    // The runner reads `##[` and a line break as commands; the API's text may hold both.
    for (const line of failureLines(error)) {
      context.error(line.replace(/[^\x20-\x7e]/g, "?").replaceAll("##[", "#?["));
    }
    return 1;
  }
}

/** `aletha evidence comment --page-url <url> --sha <commit> --pr <number>`. */
export function commentCommand(): Command {
  return new Command("comment")
    .description(
      "in GitHub Actions: link the uploaded evidence page from the pull request, in one comment that later runs update",
    )
    .requiredOption(
      "--page-url <url>",
      "the uploaded page: an artifact of this workflow run; empty when there is none",
    )
    .requiredOption("--sha <commit>", "the head commit the page belongs to")
    .requiredOption("--pr <number>", "the pull request")
    .action(async (options: CommentOptions) => {
      process.exitCode = await commentEvidence(options);
    });
}
