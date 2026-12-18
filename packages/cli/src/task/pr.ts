// `aletha task pr`: the only step of a local task that contacts a remote.
import {
  DEFAULT_API_URL,
  DEFAULT_BASE,
  REPO_NAME,
  TaskError,
  checkApiUrl,
  githubRepo,
  issueFromBranch,
  openPullNumber,
  pullRequestUrl,
} from "@aletha/core";
import type { Command } from "commander";
import { EvidenceFailure } from "../evidence/index.ts";
import { GithubApi, GithubFailure, RateLimited, githubToken } from "../github/index.ts";
import type { FetchFn, GithubCaller } from "../github/index.ts";
import { find, taskNumber } from "./commands.ts";
import { verifiedDescription } from "./proofs.ts";
import { gitOk, requireClean } from "./start.ts";
import { TaskFailure, localTracker, readTasks, writeRecord } from "./store.ts";
import type { Tracker } from "./store.ts";

const CALLER: GithubCaller = {
  command: "task pr",
  userAgent: "aletha-task-pr",
  access: "the token needs write access to Pull requests",
};

interface Options {
  readonly remote?: string;
  readonly repo?: string;
  readonly apiUrl?: string;
}

interface Context {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly fetch: FetchFn;
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
}

function refuse(message: string): never {
  throw new TaskFailure([`task pr: ${message}`]);
}

function checkout({ top, dir, policy, root }: Tracker, n: string | undefined) {
  const branch = gitOk(top, ["branch", "--show-current"]).trim();
  const issue = n === undefined ? issueFromBranch(branch, policy.branchPrefix) : taskNumber(n);
  if (issue === null) refuse("not on a task branch; check out the verified task branch");
  const task = find(readTasks(dir), issue);
  if (task.record.status !== "Done") refuse(`#${String(issue)} is not Done; run aletha task done`);
  if (!branch || branch !== task.record.branch)
    refuse(`HEAD is not the branch of #${String(issue)}; check out its task branch`);
  requireClean(top, root);
  const base = policy.base ?? DEFAULT_BASE;
  const repo = {
    root: top,
    state: root,
    shownIn: root === top ? undefined : root,
    issue,
    base,
    inTreeTracker: root === top,
  };
  return { branch, repo, task };
}

/** Resolve a configured remote name, never a URL or option smuggled in via --remote. */
function destination({ top, policy }: Tracker, base: string, options: Options) {
  const tracking = /^refs\/remotes\/([^/]+)\/(.+)$/.exec(base);
  const target = tracking?.[2] ?? /^refs\/heads\/(.+)$/.exec(base)?.[1];
  if (!target) refuse("base must name a local or remote-tracking branch");
  const remote = options.remote ?? tracking?.[1];
  if (!remote) refuse("specify --remote <name> for a local base branch");
  const url = gitOk(top, ["remote", "get-url", "--", remote]);
  const repo = repository(options.repo ?? policy.board?.repo, url);
  return { remote, target, repo };
}

function repository(configured: string | undefined, url: string): string {
  const inferred = configured === undefined ? githubRepo(url) : null;
  const repo = configured ?? (inferred && `${inferred.owner}/${inferred.repo}`);
  if (!repo || !REPO_NAME.test(repo))
    refuse("specify --repo <owner>/<repo> for the GitHub repository");
  return repo;
}

function client(options: Options, { env, fetch }: Context): GithubApi {
  const fromEnv = env.GITHUB_API_URL?.trim() ? env.GITHUB_API_URL : undefined;
  const api = checkApiUrl(options.apiUrl ?? fromEnv ?? DEFAULT_API_URL);
  if ("problem" in api) {
    refuse(
      options.apiUrl === undefined
        ? api.problem.replace("--api-url", "GITHUB_API_URL")
        : api.problem,
    );
  }
  const token = githubToken(env, CALLER);
  return new GithubApi({ ...CALLER, token, base: api.base, fetch, now: Date.now });
}

async function publish(
  api: GithubApi,
  repo: string,
  head: string,
  draft: { title: string; body: string; base: string },
) {
  const path = `/repos/${repo}/pulls`;
  const owner = repo.slice(0, repo.indexOf("/"));
  const query = { head: `${owner}:${head}`, state: "open" };
  const { value: number } = await api.get(api.url(path, query), openPullNumber);
  if (number !== null) {
    const url = await api.patch(
      api.url(`${path}/${String(number)}`),
      { body: draft.body },
      pullRequestUrl,
    );
    return { label: "updated", url };
  }
  const url = await api.post(api.url(path), { ...draft, head, draft: true }, pullRequestUrl);
  return { label: "draft pull request", url };
}

/** No push until the complete description, credentials and both destinations are known. */
export async function runPr(
  n: string | undefined,
  options: Options,
  context: Context,
): Promise<number> {
  try {
    const tracker = localTracker(context.cwd);
    const { branch, repo, task } = checkout(tracker, n);
    const { remote, target, repo: slug } = destination(tracker, repo.base, options);
    const api = client(options, context);
    const description = verifiedDescription(repo, task);
    // Explicit refspec: neither a same-named tag nor a configured push refspec can redirect it.
    const ref = `refs/heads/${branch}`;
    gitOk(tracker.top, ["push", "-u", "--", remote, `${ref}:${ref}`]);
    const { label, url } = await publish(api, slug, branch, { ...description, base: target });
    const { record } = find(readTasks(tracker.dir), repo.issue);
    writeRecord(tracker.dir, { ...record, prUrl: url });
    context.log(`${label}: ${url}`);
    return 0;
  } catch (error) {
    if (error instanceof TaskFailure || error instanceof GithubFailure) {
      context.error(error.message.replace(/^task: /, "task pr: ").replace(/[\r\n]+/g, " "));
    } else if (
      error instanceof TaskError ||
      error instanceof EvidenceFailure ||
      error instanceof RateLimited
    ) {
      context.error(`task pr: ${error.message.replace(/[\r\n]+/g, " ")}`);
    } else throw error;
    return 1;
  }
}

export function addPrCommand(task: Command): void {
  task
    .command("pr")
    .description(
      "push a Done branch and open a draft or update the open pull request; published proof output and review findings must contain no secrets",
    )
    .argument("[N]", "task number (default: current branch)")
    .option("--remote <name>", "remote to push to (required for a local base)")
    .option("--repo <owner/repo>", "GitHub repository (default: board.repo, else the remote URL)")
    .option("--api-url <url>", `REST API base (default: GITHUB_API_URL, else ${DEFAULT_API_URL})`)
    .action(async (n: string | undefined, options: Options) => {
      process.exitCode = await runPr(n, options, {
        cwd: process.cwd(),
        env: process.env,
        fetch: globalThis.fetch,
        log: console.log,
        error: console.error,
      });
    });
}
