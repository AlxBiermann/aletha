// The steps around the client that every command copying GitHub data into a snapshot file shares
// (`metrics fetch`, `correct fetch`): the options checked in one order before the token is read,
// `--repo` from the `origin` remote, the default `--out` at the repository root, and the write
// through a temp file. The host and token rules stay where they are: `checkApiUrl` (core) for the
// base, `githubToken` for the token, `GithubApi` for every request; nothing here prints the token.
import { spawnSync } from "node:child_process";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { REPO_NAME, checkApiUrl, githubRepo, isIsoDate } from "@aletha/core";
import { GithubFailure } from "./client.ts";
import type { GithubCaller } from "./client.ts";
import { githubToken } from "./token.ts";

/** The options of a fetch command as commander passes them. */
export interface SnapshotFetchOptions {
  readonly repo?: string;
  readonly since: string;
  readonly out?: string;
  readonly apiUrl: string;
}

/** What planning reads besides the options; tests pass a fixed clock. */
export interface SnapshotFetchContext {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly now: () => Date;
}

/** A checked fetch call: everything it needs before the first request. */
export interface SnapshotFetchPlan {
  readonly owner: string;
  readonly name: string;
  readonly since: string;
  readonly fetchedAt: string;
  readonly base: string;
  readonly token: string;
  readonly out: { readonly path: string; readonly shown: string };
}

function refuse(caller: GithubCaller, ...lines: string[]): never {
  throw new GithubFailure(lines.map((line) => `${caller.command}: ${line}`));
}

/** `--max-calls` as a whole number from 1 on; null when it is not given. */
export function callBudget(caller: GithubCaller, value: string | undefined): number | null {
  if (value === undefined) return null;
  const number = /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (Number.isSafeInteger(number) && number >= 1) return number;
  return refuse(
    caller,
    `--max-calls must be a whole number from 1 on, got ${JSON.stringify(value)}`,
  );
}

/** Trimmed stdout of a reading git command in `cwd`, or null when it fails. */
function gitOutput(caller: GithubCaller, args: readonly string[], cwd: string): string | null {
  const result = spawnSync("git", ["--no-pager", ...args], {
    cwd,
    encoding: "utf8",
    // No fetch of a missing object from a promisor remote: it would go online and run ssh.
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
  });
  if (result.error) refuse(caller, `cannot run git: ${result.error.message}`);
  return result.status === 0 ? result.stdout.trim() : null;
}

/** `--repo`, or the GitHub repository of the `origin` remote. */
function repoOf(caller: GithubCaller, option: string | undefined, cwd: string): string {
  if (option !== undefined) {
    if (!REPO_NAME.test(option)) {
      refuse(caller, `--repo ${JSON.stringify(option)} is not <owner>/<name>`);
    }
    return option;
  }
  const remote = gitOutput(caller, ["remote", "get-url", "origin"], cwd);
  const github = remote === null ? null : githubRepo(remote);
  if (github === null) {
    refuse(caller, "--repo <owner/name> is required: there is no origin remote on GitHub here");
  }
  return `${github.owner}/${github.repo}`;
}

/** The snapshot file: `--out` from `cwd`, or `defaultOut` at the repository root. */
function outOf(caller: GithubCaller, option: string | undefined, cwd: string, defaultOut: string) {
  if (option !== undefined) return { path: resolve(cwd, option), shown: option };
  const root = gitOutput(caller, ["rev-parse", "--show-toplevel"], cwd);
  if (root === null) refuse(caller, "--out <file> is required outside a git repository");
  return { path: join(root, defaultOut), shown: defaultOut };
}

/**
 * Checks the options of `caller` in this order, each refusal (a `GithubFailure`) before anything
 * is sent: `--since`, `--repo`, `--api-url` (before the token is read), the token, `--out`, whose
 * default is `defaultOut` at the repository root.
 */
export function planSnapshotFetch(
  caller: GithubCaller,
  defaultOut: string,
  options: SnapshotFetchOptions,
  context: SnapshotFetchContext,
): SnapshotFetchPlan {
  const fetchedAt = context
    .now()
    .toISOString()
    .replace(/\.\d+Z$/, "Z");
  const { since } = options;
  if (!isIsoDate(since)) {
    refuse(caller, `--since ${JSON.stringify(since)} is not a real YYYY-MM-DD date`);
  }
  if (since > fetchedAt.slice(0, 10)) refuse(caller, `--since ${since} is after today (UTC)`);
  const [owner = "", name = ""] = repoOf(caller, options.repo, context.cwd).split("/");
  const api = checkApiUrl(options.apiUrl);
  if ("problem" in api) refuse(caller, api.problem);
  const token = githubToken(context.env, caller);
  const out = outOf(caller, options.out, context.cwd, defaultOut);
  return { owner, name, since, fetchedAt, base: api.base, token, out };
}

/**
 * Writes `text` to a temp file next to `out`, then renames it over `out`, so a failed write leaves
 * the file as it was; a failure is a `GithubFailure` of `caller`.
 */
export function writeSnapshotFile(
  caller: GithubCaller,
  out: SnapshotFetchPlan["out"],
  text: string,
): void {
  const temp = `${out.path}.${String(process.pid)}.tmp`;
  try {
    mkdirSync(dirname(out.path), { recursive: true });
    writeFileSync(temp, text);
    renameSync(temp, out.path);
  } catch (error) {
    rmSync(temp, { force: true });
    const reason = error instanceof Error ? error.message : String(error);
    refuse(caller, `cannot write ${out.shown}: ${reason}`);
  }
}
