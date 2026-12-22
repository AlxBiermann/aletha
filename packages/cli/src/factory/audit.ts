// Writing the audit log through GitHub's API (docs/architecture/factory.md, "The audit log").
import {
  AUDIT_BRANCH,
  DEFAULT_API_URL,
  REPO_NAME,
  auditLine,
  auditPath,
  checkApiUrl,
  graphqlUrl,
  parseAuditLog,
  parseBlob,
  parseContentsFile,
  parseObjectSha,
} from "@aletha/core";
import type { AuditEntry, Policy } from "@aletha/core";
import { GithubApi, GithubFailure, githubToken } from "../github/index.ts";
import type { GithubCaller } from "../github/index.ts";
import { FactoryFailure } from "./config.ts";
import type { FactoryContext } from "./config.ts";

const CALLER: GithubCaller = {
  command: "factory",
  userAgent: "aletha-factory",
  access:
    "the token needs write access to Contents (in a workflow: permissions: { contents: write }), to act on a pull request also to Pull requests, to open an issue or set a status also to Issues and Commit statuses",
};
/** How often the file is read again after another writer came first or a write got no answer. */
const MAX_REREADS = 5;
/** The longest wait before the first of them; doubled each time, and the wait is a random part. */
const REREAD_WAIT_MS = 500;

const README = `# Audit log

Every action of \`aletha factory\` on this repository, one JSON line each, one file per month in
\`audit/\`. Written by Aletha; read it with \`aletha factory log\`. Do not merge this branch.
`;

/** The repository whose log is written, and the client that writes it. */
export interface AuditTarget {
  readonly api: GithubApi;
  readonly wait: FactoryContext["wait"];
  /** `<owner>/<name>` */
  readonly repo: string;
  /** `/repos/<owner>/<name>` */
  readonly path: string;
  /** GraphQL's URL. */
  readonly graphql: URL;
}

export interface RemoteOptions {
  readonly repo?: string | undefined;
  readonly apiUrl?: string | undefined;
}

/** The log of `--repo`, else `GITHUB_REPOSITORY`, else the policy's `board.repo`. */
export function auditTarget(
  options: RemoteOptions,
  policy: Policy,
  context: FactoryContext,
): AuditTarget {
  const { env, fetch, now, wait } = context;
  const repo = options.repo ?? env.GITHUB_REPOSITORY ?? policy.board?.repo;
  if (repo === undefined || !REPO_NAME.test(repo)) {
    throw new FactoryFailure("factory: name the repository with --repo <owner/name>");
  }
  const url = checkApiUrl(options.apiUrl ?? env.GITHUB_API_URL ?? DEFAULT_API_URL);
  if ("problem" in url) throw new FactoryFailure(`factory: ${url.problem}`);
  const token = githubToken(env, CALLER);
  const api = new GithubApi({
    ...CALLER,
    base: url.base,
    token,
    fetch,
    now: () => now().getTime(),
    wait,
  });
  return { api, wait, repo, path: `/repos/${repo}`, graphql: new URL(graphqlUrl(url.base)) };
}

/** Whether GitHub answered with the error `status`. */
const answered = (error: unknown, status: number): boolean =>
  error instanceof GithubFailure && error.status === status;

/**
 * Whether `error` leaves open what GitHub did: no answer, or one that broke off or cannot be read.
 * A 4xx and a rate limit are answers: the call did nothing.
 */
function isUnknown(error: unknown): error is GithubFailure {
  if (!(error instanceof GithubFailure)) return false;
  return error.status === null || error.status < 400 || error.status > 499;
}

/** `read()`, or null when GitHub answers 404. */
async function found<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (answered(error, 404)) return null;
    throw error;
  }
}

interface LogFile {
  readonly text: string;
  /** The blob the text was read from; null for a file that does not exist yet. */
  readonly sha: string | null;
}

async function readLog({ api, path }: AuditTarget, file: string): Promise<LogFile | null> {
  const url = api.url(`${path}/contents/${file}`, { ref: AUDIT_BRANCH });
  const contents = await found(async () => (await api.get(url, parseContentsFile)).value);
  if (contents === null) return null;
  const { sha } = contents;
  const base64 =
    contents.base64 ?? (await api.get(api.url(`${path}/git/blobs/${sha}`), parseBlob)).value;
  return { text: Buffer.from(base64, "base64").toString("utf8"), sha };
}

/**
 * Creates the branch with a README as its only file and a commit without a parent, unless it is
 * there. Another writer may create it in between: GitHub then answers 422 for the ref.
 */
async function ensureBranch({ api, path }: AuditTarget): Promise<void> {
  const ref = api.url(`${path}/git/ref/heads/${AUDIT_BRANCH}`);
  if ((await found(() => api.get(ref, () => true))) !== null) return;
  const readme = { path: "README.md", mode: "100644", type: "blob", content: README };
  const tree = await api.post(api.url(`${path}/git/trees`), { tree: [readme] }, parseObjectSha);
  const commit = { message: "audit: start the log [skip ci]", tree, parents: [] };
  const sha = await api.post(api.url(`${path}/git/commits`), commit, parseObjectSha);
  const created = { ref: `refs/heads/${AUDIT_BRANCH}`, sha };
  try {
    await api.post(api.url(`${path}/git/refs`), created, () => true);
  } catch (error) {
    if (!answered(error, 422)) throw error;
  }
}

/** The month's file as it is now; an empty one, on a branch that exists, when there is none. */
async function openLog(target: AuditTarget, file: string): Promise<LogFile> {
  const log = await readLog(target, file);
  if (log !== null) return log;
  await ensureBranch(target);
  return { text: "", sha: null };
}

/** How a write ended, with GitHub's words when it is not `written`. */
type Answer =
  { readonly state: "written" } | { readonly state: "raced" | "unknown"; readonly said: string };

/**
 * Writes `log` with the line of `entry` appended, once. `raced`: GitHub refused it for another
 * version of the file (409; 422 when both created it), so the line is not there. `unknown`: no
 * complete answer came, so it may be.
 */
async function append(
  { api, path }: AuditTarget,
  file: string,
  log: LogFile,
  entry: AuditEntry,
): Promise<Answer> {
  const separator = log.text === "" || log.text.endsWith("\n") ? "" : "\n";
  const text = `${log.text}${separator}${auditLine(entry)}`;
  const { automation, action, outcome, subject } = entry;
  const body = {
    message: `audit: ${automation} ${action} ${subject} ${outcome} [skip ci]`,
    content: Buffer.from(text).toString("base64"),
    branch: AUDIT_BRANCH,
    ...(log.sha === null ? {} : { sha: log.sha }),
  };
  try {
    await api.put(api.url(`${path}/contents/${file}`), body, () => true);
    return { state: "written" };
  } catch (error) {
    if (isUnknown(error)) return { state: "unknown", said: error.message };
    if (!(error instanceof GithubFailure)) throw error;
    const raced = error.status === 409 || (log.sha === null && error.status === 422);
    if (!raced) throw error;
    return { state: "raced", said: error.message };
  }
}

/**
 * One read of the log and one write to it: the entry that is in the log, or what GitHub said
 * instead. `unsettled` are the entries whose write got no answer: this read decides about them.
 */
async function tryRecord(
  target: AuditTarget,
  file: string,
  unsettled: AuditEntry[],
  decide: (month: string) => AuditEntry,
): Promise<{ entry: AuditEntry } | { said: string }> {
  let log: LogFile;
  try {
    log = await openLog(target, file);
  } catch (error) {
    if (!isUnknown(error)) throw error;
    return { said: error.message };
  }
  const arrived = unsettled.find((sent) => `\n${log.text}`.includes(`\n${auditLine(sent)}`));
  if (arrived !== undefined) return { entry: arrived };
  const entry = decide(log.text);
  const answer = await append(target, file, log, entry);
  if (answer.state === "written") return { entry };
  if (answer.state === "unknown") unsettled.push(entry);
  return { said: answer.said };
}

/** The file of the month before `at`'s: a run of its last day may have ended in this month. */
function previousPath(at: string): string {
  const day = new Date(`${at.slice(0, 7)}-01T00:00:00Z`);
  day.setUTCDate(0);
  return auditPath(day.toISOString());
}

/** The entries of the month of `at` and of the month before, oldest first; none without a log. */
export async function readAudit(target: AuditTarget, at: string): Promise<AuditEntry[]> {
  const entries: AuditEntry[] = [];
  for (const file of [previousPath(at), auditPath(at)]) {
    entries.push(...parseAuditLog((await readLog(target, file))?.text ?? ""));
  }
  return entries;
}

/**
 * Appends `entry` to the log and returns the entry written. With `decide`, the entry is chosen on
 * the lines of this month, as they are at the write, and of the month before (it keeps
 * `entry.at`): a check and the write that depends on it cannot be split by another writer. Throws
 * when the line is not known to be in the log; whoever acts calls this first and lets it throw: no
 * record, no action.
 */
export async function recordAudit(
  target: AuditTarget,
  entry: AuditEntry,
  decide?: (log: readonly AuditEntry[]) => AuditEntry,
): Promise<AuditEntry> {
  const file = auditPath(entry.at);
  const before = decide === undefined ? null : await readLog(target, previousPath(entry.at));
  const earlier = parseAuditLog(before?.text ?? "");
  const choose = (month: string) =>
    decide === undefined ? entry : decide([...earlier, ...parseAuditLog(month)]);
  const unsettled: AuditEntry[] = [];
  let said = "";
  for (let reads = 0; reads <= MAX_REREADS; reads += 1) {
    if (reads > 0) await target.wait(Math.random() * REREAD_WAIT_MS * 2 ** (reads - 1));
    const tried = await tryRecord(target, file, unsettled, choose);
    if ("entry" in tried) return tried.entry;
    ({ said } = tried);
  }
  throw new FactoryFailure(
    `factory: no line confirmed on ${AUDIT_BRANCH} after ${String(MAX_REREADS + 1)} tries; the last answer:`,
    ...said.split("\n").map((line) => `  ${line}`),
  );
}
