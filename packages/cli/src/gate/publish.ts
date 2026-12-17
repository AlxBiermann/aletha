// `aletha gate publish`: the results file of `gate run --results` as three check runs on a commit
// (H-2; docs/architecture/check-runs.md, "Publishing"). In the workflow a repository installs this
// runs in the only job whose token can write, on a file the job that read the pull request wrote:
// the file is untrusted input. Nothing of it chooses the host, the repository, the commit or a
// check run's name, and none of its bytes is printed unfiltered.
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import type { Stats } from "node:fs";
import { resolve } from "node:path";
import {
  GATE_GROUPS,
  GateResultError,
  GithubResponseError,
  REPO_NAME,
  checkApiUrl,
  checkRunRequests,
  gateGroupName,
  parseGateResult,
} from "@aletha/core";
import type { CheckRunRequest, GateResult } from "@aletha/core";
import type { Command } from "commander";
import { GithubApi, GithubFailure, RateLimited, githubToken } from "../github/index.ts";
import type { FetchFn, GithubCaller } from "../github/index.ts";

/** Bytes of a results file that are read; a larger file is refused before it is parsed. */
const RESULTS_MAX = 1024 * 1024;
/** Problem lines of an invalid results file that are printed, and the characters of each. */
const ISSUES_MAX = 20;
const ISSUE_MAX = 200;
/** Characters of a line about a refused request that are printed; the client cuts the API's message. */
const API_LINE_MAX = 400;
/**
 * Entries of a list of the results file that are validated. `parseGateResult` compares the ids of
 * these lists pairwise, so a file of 1 MiB with tens of thousands of ids would keep the job that
 * holds the token busy for a minute or more; a gate has tens of checks.
 */
const LIST_MAX = 2000;
const SHA = /^[0-9a-f]{40}$/;
const DEFAULT_API_URL = "https://api.github.com";
/**
 * A link at the path is not followed, also one put there after the first look; a FIFO put there
 * does not block the open. Both flags are 0 where the platform has none.
 */
const OPEN_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/** The client's settings for this command: what its messages start with, the access it needs. */
const CALLER: GithubCaller = {
  command: "gate publish",
  userAgent: "aletha-gate-publish",
  access:
    "the token needs write access to Checks (in a workflow: permissions: { checks: write }); a pull request from a fork gets a read-only token",
};
/** The client's second line on 401 and 403; printed once however many requests were refused. */
const ACCESS_LINE = `${CALLER.command}: ${CALLER.access}`;

export interface PublishOptions {
  readonly results: string;
  readonly sha: string;
  readonly repo?: string | undefined;
  readonly apiUrl?: string | undefined;
}

/** What `runPublish` reads besides the options; tests pass a stub `fetch`. */
export interface PublishContext {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly fetch: FetchFn;
  readonly now: () => number;
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
}

/** A refusal before any request: the lines to print. */
class PublishRefusal extends Error {
  readonly lines: readonly string[];

  constructor(lines: readonly string[]) {
    super(lines.join("\n"));
    this.name = "PublishRefusal";
    this.lines = lines;
  }
}

/** Refuses with `first` after the command's name, then `more` as given. */
function refuse(first: string, ...more: string[]): never {
  throw new PublishRefusal([`${CALLER.command}: ${first}`, ...more]);
}

/**
 * `text` as it may be printed in a job's log: printable ASCII only (the client's `…` as three
 * dots), so no line break and no escape sequence, without `##[`, which the Actions runner reads
 * as a command anywhere in a line, and cut to `max` characters.
 */
function logSafe(text: string, max: number): string {
  const ascii = text.replaceAll("…", "...").replace(/[^\x20-\x7e]/g, "?");
  const plain = ascii.replaceAll("##[", "#?[");
  return plain.length <= max ? plain : `${plain.slice(0, max - 3)}...`;
}

/** The value of an option or a variable as a message shows it. */
function shown(value: string): string {
  return logSafe(JSON.stringify(value), 100);
}

/** `value`, or `undefined` when it is unset or blank. */
function set(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === "" ? undefined : value;
}

/** `/repos/<owner>/<name>/check-runs` of `--repo`, else of `GITHUB_REPOSITORY`. */
function pathOf(option: string | undefined, env: PublishContext["env"]): string {
  const repo = option ?? set(env.GITHUB_REPOSITORY);
  if (repo === undefined) {
    refuse("--repo <owner/name> is required: GITHUB_REPOSITORY is not set");
  }
  if (!REPO_NAME.test(repo)) {
    const source = option === undefined ? "GITHUB_REPOSITORY" : "--repo";
    refuse(`${source} ${shown(repo)} is not <owner>/<name>`);
  }
  return `/repos/${repo}/check-runs`;
}

/** The REST base of `--api-url`, else of `GITHUB_API_URL`, else GitHub's. */
function baseOf(option: string | undefined, env: PublishContext["env"]): string {
  const fromEnv = option === undefined ? set(env.GITHUB_API_URL) : undefined;
  const api = checkApiUrl(option ?? fromEnv ?? DEFAULT_API_URL);
  if ("base" in api) return api.base;
  return refuse(
    fromEnv === undefined ? api.problem : api.problem.replace("--api-url", "GITHUB_API_URL"),
  );
}

/** What stands at the path when it is no regular file, or null for one. */
function otherThanFile(stat: Stats): string | null {
  if (stat.isFile()) return null;
  if (stat.isSymbolicLink()) return "a symbolic link, which is not followed";
  if (stat.isDirectory()) return "a directory";
  if (stat.isFIFO()) return "a FIFO";
  return stat.isSocket() ? "a socket" : "a device";
}

function requireFile(stat: Stats, file: string): void {
  const other = otherThanFile(stat);
  if (other !== null) refuse(`results not a regular file: ${file} is ${other}`);
}

/** The first `size` bytes of the open file, or fewer when it ends before. */
function readBounded(fd: number, size: number): Buffer {
  const bytes = Buffer.alloc(size);
  let filled = 0;
  while (filled < size) {
    const count = readSync(fd, bytes, filled, size - filled, null);
    if (count === 0) break;
    filled += count;
  }
  return bytes.subarray(0, filled);
}

/**
 * The bytes of the results file `file` (from `cwd`): the one path, never another entry of its
 * directory. Only a regular file is read: a symbolic link is not followed, a directory, FIFO,
 * socket or device is not read. More than `RESULTS_MAX` bytes are refused by the size the open
 * file has, and no more than that size is read, so a file that grows meanwhile is not followed.
 */
function readResults(file: string, cwd: string): Buffer {
  const path = resolve(cwd, file);
  let fd: number | undefined;
  try {
    requireFile(lstatSync(path), file);
    fd = openSync(path, OPEN_FLAGS);
    const stat = fstatSync(fd);
    requireFile(stat, file);
    if (stat.size > RESULTS_MAX) {
      const limit = String(RESULTS_MAX);
      refuse(`results too large: ${file}: ${String(stat.size)} bytes, at most ${limit}`);
    }
    return readBounded(fd, stat.size);
  } catch (error) {
    if (error instanceof PublishRefusal) throw error;
    const code = error instanceof Error && "code" in error ? String(error.code) : "unknown error";
    return refuse(`results not readable: ${file} (${code})`);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The file's problem lines as printed: indented, log-safe, at most `ISSUES_MAX`. */
function issueLines(issues: readonly string[]): string[] {
  const lines = issues.slice(0, ISSUES_MAX).map((issue) => `  ${logSafe(issue, ISSUE_MAX)}`);
  const more = issues.length - lines.length;
  return more === 0 ? lines : [...lines, `  and ${String(more)} more`];
}

/** The value under `key` of the parsed JSON `value`, or `undefined` when it is no object. */
function member(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  const found: unknown = Reflect.get(value, key);
  return found;
}

/** One problem per list of the parsed file that holds more than `LIST_MAX` entries. */
function longLists(json: unknown): string[] {
  const groups = member(json, "groups");
  const lists: [path: string, list: unknown][] = [
    ["checks", member(json, "checks")],
    ["groups", groups],
  ];
  for (const [index, entry] of (Array.isArray(groups) ? groups : []).entries()) {
    const at = `groups.${String(index)}`;
    lists.push(
      [`${at}.checks`, member(entry, "checks")],
      [`${at}.missing`, member(entry, "missing")],
    );
  }
  return lists
    .filter(([, list]) => Array.isArray(list) && list.length > LIST_MAX)
    .map(([path]) => `${path}: more than ${String(LIST_MAX)} entries`);
}

/** The results `bytes` hold, as `parseGateResult` accepts them and nothing else. */
function parseResults(bytes: Buffer, file: string): GateResult {
  const text = bytes.toString("utf8");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    // The parser's message quotes the input; none of it is printed.
    refuse(`results invalid: ${file}`, "  (root): not JSON");
  }
  const long = longLists(json);
  if (long.length > 0) refuse(`results invalid: ${file}`, ...issueLines(long));
  try {
    return parseGateResult(json);
  } catch (error) {
    if (!(error instanceof GateResultError)) throw error;
    return refuse(`results invalid: ${file}`, ...issueLines(error.issues));
  }
}

/**
 * The three requests for the commit `sha`: refuses a results file that is unreadable, too large,
 * invalid, or that judged another commit or none. A verdict never lands on a commit it was not
 * computed for.
 */
function requestsOf(file: string, sha: string, cwd: string): CheckRunRequest[] {
  const result = parseResults(readResults(file, cwd), file);
  if (result.head !== sha) {
    const judged = result.head ?? "no commit (head is null)";
    refuse(`the results judge ${judged}, not ${sha}; nothing was published`);
  }
  return checkRunRequests(result, sha);
}

/** Refuses a response that does not name the check run it created. */
function createdId(json: unknown): number {
  if (typeof json === "object" && json !== null && "id" in json && typeof json.id === "number") {
    return json.id;
  }
  throw new GithubResponseError(["id: expected the number of the created check run"]);
}

/** Why a request created no check run: the lines to print, and whether to send no further one. */
interface Unsent {
  readonly lines: readonly string[];
  readonly stop: boolean;
}

/** Sends one request, once; null when the check run was created. */
async function send(api: GithubApi, url: URL, request: CheckRunRequest): Promise<Unsent | null> {
  try {
    await api.post(url, request, createdId);
    return null;
  } catch (error) {
    if (error instanceof RateLimited) {
      const reset = error.resetAt ?? "a time GitHub did not name";
      const line = `${CALLER.command}: ${error.call} rate limit reached; it resets at ${reset}; not retried, and the groups after it are not sent`;
      return { lines: [line], stop: true };
    }
    if (error instanceof GithubFailure) return { lines: error.lines, stop: false };
    throw error;
  }
}

/**
 * Sends every request in order and returns the names that were not published. A refused request
 * does not end the others: a check run that is missing leaves a required check pending, so one
 * refusal must not withhold the other verdicts. Only a rate limit ends them. `out.error` gets a
 * refused request's lines as the client wrote them.
 */
async function publishAll(
  api: GithubApi,
  path: string,
  requests: readonly CheckRunRequest[],
  out: Pick<PublishContext, "log" | "error">,
): Promise<string[]> {
  const url = api.url(path);
  const missed: string[] = [];
  let access = false;
  for (const [index, request] of requests.entries()) {
    const unsent = await send(api, url, request);
    if (unsent === null) {
      out.log(`published ${request.name}: ${request.conclusion}`);
      continue;
    }
    for (const line of unsent.lines) {
      if (line === ACCESS_LINE) access = true;
      else out.error(line);
    }
    missed.push(request.name);
    if (unsent.stop) {
      missed.push(...requests.slice(index + 1).map((later) => later.name));
      break;
    }
  }
  if (access) out.error(ACCESS_LINE);
  return missed;
}

function defaultContext(): PublishContext {
  return {
    cwd: process.cwd(),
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

/**
 * `aletha gate publish`: creates one check run per group on the commit `--sha` and prints each;
 * returns the exit code, 0 only when all were created. Checked before any request, in this order:
 * `--sha`, the repository, the API base, the token, the results file. The commit is the option's,
 * never one read from the runner's event file. The token is read from the environment, sent only
 * to the API base's host, and blanked in every line that is printed.
 */
export async function runPublish(
  options: PublishOptions,
  context: PublishContext = defaultContext(),
): Promise<number> {
  let token = "";
  const blanked = (line: string): string => (token === "" ? line : line.replaceAll(token, "***"));
  const error = (line: string): void => {
    context.error(blanked(line));
  };
  // A line about a refused request holds text the API sent: the token is blanked first, so the
  // cut never leaves a part of it, then the line is made safe for the job's log.
  const refused = (line: string): void => {
    context.error(logSafe(blanked(line), API_LINE_MAX));
  };
  try {
    const { sha } = options;
    if (!SHA.test(sha)) refuse(`--sha ${shown(sha)} is not a full commit id (40 hex digits)`);
    const path = pathOf(options.repo, context.env);
    const base = baseOf(options.apiUrl, context.env);
    token = githubToken(context.env, CALLER);
    const requests = requestsOf(options.results, sha, context.cwd);
    const api = new GithubApi({ ...CALLER, base, token, fetch: context.fetch, now: context.now });
    const out = { log: context.log, error: refused };
    const missed = await publishAll(api, path, requests, out);
    if (missed.length === 0) return 0;
    error(`${CALLER.command}: not published: ${missed.join(", ")}`);
    return 1;
  } catch (refusal) {
    if (!(refusal instanceof PublishRefusal) && !(refusal instanceof GithubFailure)) throw refusal;
    for (const line of refusal.lines) error(line);
    return 1;
  }
}

/** Adds `publish --results <file> --sha <commit> [--repo <owner/name>] [--api-url <url>]`. */
export function addPublishCommand(gate: Command): void {
  gate
    .command("publish")
    .description(
      `create the check runs ${GATE_GROUPS.map(gateGroupName).join(", ")} on a commit from the results file of gate run --results`,
    )
    .requiredOption(
      "--results <file>",
      "the results file; read as untrusted input: a regular file of at most 1 MiB",
    )
    .requiredOption(
      "--sha <commit>",
      "the commit to create the check runs on; the results file must have judged it",
    )
    .option("--repo <owner/name>", "the repository (default: GITHUB_REPOSITORY)")
    .option(
      "--api-url <url>",
      `the REST API base (default: GITHUB_API_URL, else ${DEFAULT_API_URL})`,
    )
    .action(async (options: PublishOptions) => {
      process.exitCode = await runPublish(options);
    });
}
