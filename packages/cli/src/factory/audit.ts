// Writing the audit log through GitHub's API (docs/architecture/factory.md, "The audit log").
import {
  AUDIT_BRANCH,
  DEFAULT_API_URL,
  REPO_NAME,
  auditLine,
  auditPath,
  checkApiUrl,
  parseAuditLog,
  parseBlob,
  parseContentsFile,
  parseObjectSha,
} from "@aletha/core";
import type { AuditEntry, Policy } from "@aletha/core";
import { GithubApi, GithubFailure, TransientFailure, githubToken } from "../github/index.ts";
import type { GithubCaller } from "../github/index.ts";
import { FactoryFailure } from "./config.ts";
import type { FactoryContext } from "./config.ts";

const CALLER: GithubCaller = {
  command: "factory",
  userAgent: "aletha-factory",
  access:
    "the token needs write access to Contents (in a workflow: permissions: { contents: write })",
};
/** How often the file is read again after another writer came first or a write got no answer. */
const MAX_REREADS = 5;

const README = `# Audit log

Every action of \`aletha factory\` on this repository, one JSON line each, one file per month in
\`audit/\`. Written by Aletha; read it with \`aletha factory log\`. Do not merge this branch.
`;

/** The repository whose log is written, and the client that writes it. */
export interface AuditTarget {
  readonly api: GithubApi;
  /** `/repos/<owner>/<name>` */
  readonly path: string;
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
  const { env, fetch, now } = context;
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
  });
  return { api, path: `/repos/${repo}` };
}

/** Whether GitHub answered with the error `status`. */
const answered = (error: unknown, status: number): boolean =>
  error instanceof GithubFailure && error.status === status;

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

/**
 * Writes `log` with the line of `entry` appended, once. `raced`: another writer replaced the file
 * first (409; 422 when both created it), so the line is not there. `unknown`: no answer came.
 */
async function append(
  { api, path }: AuditTarget,
  file: string,
  log: LogFile,
  entry: AuditEntry,
): Promise<"written" | "raced" | "unknown"> {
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
    return "written";
  } catch (error) {
    if (error instanceof TransientFailure) return "unknown";
    if (answered(error, 409) || (log.sha === null && answered(error, 422))) return "raced";
    throw error;
  }
}

/**
 * Appends `entry` to the log and returns the entry written. With `decide`, the entry is chosen on
 * the month's lines as they are at the write (it keeps `entry.at`): a check and the write that
 * depends on it cannot be split by another writer. Throws when the line is not in the log; whoever
 * acts calls this first and lets it throw: no record, no action.
 */
export async function recordAudit(
  target: AuditTarget,
  entry: AuditEntry,
  decide?: (log: readonly AuditEntry[]) => AuditEntry,
): Promise<AuditEntry> {
  const file = auditPath(entry.at);
  const unsettled: AuditEntry[] = [];
  for (let reads = 0; reads <= MAX_REREADS; reads += 1) {
    const log = await openLog(target, file);
    // This read decides whether a write without an answer arrived.
    const arrived = unsettled.find((sent) => `\n${log.text}`.includes(`\n${auditLine(sent)}`));
    if (arrived !== undefined) return arrived;
    const next = decide === undefined ? entry : decide(parseAuditLog(log.text));
    const answer = await append(target, file, log, next);
    if (answer === "written") return next;
    if (answer === "unknown") unsettled.push(next);
  }
  throw new FactoryFailure(
    `factory: no line confirmed on ${AUDIT_BRANCH} after ${String(MAX_REREADS + 1)} writes: other writers came first, or GitHub did not answer`,
  );
}
