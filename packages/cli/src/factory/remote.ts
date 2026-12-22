// The calls to GitHub that the merge, the watch and the revert share (docs/architecture/factory.md).
// Reads are retried by the client; everything that changes something is sent once.
import {
  ARM_MUTATION,
  DISARM_MUTATION,
  OPEN_PULLS_QUERY,
  PULL_QUERY,
  graphqlError,
  parseChangedFiles,
  parseDefaultBranch,
  parseLandedCommit,
  parseObjectSha,
  parseOnBranch,
  parseOpenPulls,
  parsePullAnswer,
  printable,
} from "@aletha/core";
import type { OpenPull, Policy, PullState } from "@aletha/core";
import { GithubFailure, RateLimited } from "../github/index.ts";
import type { AuditTarget } from "./audit.ts";

/** How often a pull request is read again while GitHub still computes whether it can merge. */
const MERGE_STATE_READS = 3;
const MERGE_STATE_WAIT_MS = 2000;

/** GitHub merges these now; the other states wait for something. */
export const READY: ReadonlySet<PullState["mergeState"]> = new Set([
  "CLEAN",
  "HAS_HOOKS",
  "UNSTABLE",
]);

/** A line that may hold words of a pull request or of GitHub, safe to print in a job's log. */
export function logLine(text: string): string {
  // The Actions runner reads `##[` as a command anywhere in a line.
  return printable(text).replaceAll("##[", "#?[");
}

function variables({ repo }: AuditTarget, more: Readonly<Record<string, unknown>>) {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, name, ...more };
}

/** The open pull requests, oldest first. */
export async function openPulls(target: AuditTarget): Promise<OpenPull[]> {
  const pulls: OpenPull[] = [];
  let cursor: string | null = null;
  do {
    const body = { query: OPEN_PULLS_QUERY, variables: variables(target, { cursor }) };
    const page: ReturnType<typeof parseOpenPulls> = await target.api.graphql(
      target.graphql,
      body,
      parseOpenPulls,
    );
    pulls.push(...page.pulls);
    cursor = page.next;
  } while (cursor !== null);
  return pulls;
}

/** The pull request `number` with the default branch and its tip, read in one call. */
export async function readPull(target: AuditTarget, number: number) {
  const body = { query: PULL_QUERY, variables: variables(target, { number }) };
  let read = await target.api.graphql(target.graphql, body, parsePullAnswer);
  for (let again = 1; again < MERGE_STATE_READS; again += 1) {
    if (read.pull.state !== "OPEN" || read.pull.mergeState !== "UNKNOWN") break;
    await target.wait(MERGE_STATE_WAIT_MS);
    read = await target.api.graphql(target.graphql, body, parsePullAnswer);
  }
  return read;
}

/**
 * The files the head of `pull` changes against `tip`, by commit ids, so that a push in between
 * changes nothing; null when GitHub did not list them all.
 */
export async function changedFiles(
  { api, path }: AuditTarget,
  tip: string,
  pull: PullState,
): Promise<readonly string[] | null> {
  const url = api.url(`${path}/compare/${tip}...${pull.head}`);
  return (await api.get(url, (json) => parseChangedFiles(json, pull.changedFiles))).value;
}

/** Sends a mutation once: the client would retry a query. An error in the answer is a refusal. */
async function mutate(
  { api, graphql }: AuditTarget,
  query: string,
  input: Readonly<Record<string, unknown>>,
): Promise<void> {
  const answer = await api.post(graphql, { query, variables: input }, (json) => json);
  const problem = graphqlError(answer);
  // GraphQL refuses with 200; 422 is what its REST calls answer for the same.
  if (problem !== null) throw new GithubFailure([`factory: GitHub: ${problem.message}`], 422);
}

/** GitHub's complete no; anything else leaves open what it did. */
const isAnswer = ({ status }: GithubFailure) => status !== null && status >= 400 && status < 500;

/** The merge commit of `number` when it is known to be merged, else null. */
async function mergeCommitOf(target: AuditTarget, number: number): Promise<string | null> {
  try {
    const { pull } = await readPull(target, number);
    return pull.state === "MERGED" ? pull.mergeCommit : null;
  } catch (error) {
    if (error instanceof GithubFailure || error instanceof RateLimited) return null;
    throw error;
  }
}

/** The commit `sha` as K-2 reads it, and what it landed on. */
export async function landedCommit({ api, path }: AuditTarget, sha: string) {
  return (await api.get(api.url(`${path}/git/commits/${sha}`), parseLandedCommit)).value;
}

/** Whether the default branch holds `commit`: only its rules count. */
export async function onDefaultBranch({ api, path }: AuditTarget, commit: string) {
  const { value: branch } = await api.get(api.url(path), parseDefaultBranch);
  const url = api.url(`${path}/compare/${encodeURIComponent(branch)}...${commit}`);
  return (await api.get(url, parseOnBranch)).value;
}

type Method = Policy["autoMerge"]["method"];

/** Arms GitHub's auto-merge for exactly `pull.head`. */
export function arm(target: AuditTarget, pull: PullState, method: Method): Promise<void> {
  const { id, head } = pull;
  return mutate(target, ARM_MUTATION, { id, head, method: method.toUpperCase() });
}

export function disarm(target: AuditTarget, id: string): Promise<void> {
  return mutate(target, DISARM_MUTATION, { id });
}

/**
 * Merges `pull` at the head it was judged at and returns the merge commit. GitHub answers 409 when
 * the head moved and 405 when a rule stands against it: neither is tried again or worked around. When
 * its answer got lost, the pull request is read again.
 */
export async function mergePull(
  target: AuditTarget,
  { number, head }: Pick<PullState, "number" | "head">,
  how: { readonly method: Method; readonly title?: string; readonly message?: string },
): Promise<string> {
  const body = {
    sha: head,
    merge_method: how.method,
    ...(how.title === undefined ? {} : { commit_title: how.title }),
    ...(how.message === undefined ? {} : { commit_message: how.message }),
  };
  const { api, path } = target;
  try {
    return await api.put(api.url(`${path}/pulls/${String(number)}/merge`), body, parseObjectSha);
  } catch (error) {
    if (!(error instanceof GithubFailure) || isAnswer(error)) throw error;
    const merged = await mergeCommitOf(target, number);
    if (merged === null) throw error;
    return merged;
  }
}

/** Starts the workflow file `file` on `branch`: a merge made with `GITHUB_TOKEN` starts none. */
export async function dispatchWorkflow(
  { api, path }: AuditTarget,
  file: string,
  branch: string,
): Promise<void> {
  const name = file.slice(file.lastIndexOf("/") + 1);
  // Without the details GitHub answers with an empty body.
  const body = { ref: branch, return_run_details: true };
  await api.post(api.url(`${path}/actions/workflows/${name}/dispatches`), body, () => true);
}
