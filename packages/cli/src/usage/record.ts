import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { evidenceUsagePath, issueFromBranch } from "@aletha/core";
import { localUsagePath, recordUsage } from "../hook/index.ts";
import { LocalError, stateRoot } from "../local/index.ts";
import { DEFAULT_POLICY_PATH, readPolicyFile } from "../policy/index.ts";
import { importPending, stagePending } from "./advisory.ts";
import type { AdvisoryCall, PendingImport, StageOutcome } from "./advisory.ts";
import { findSessions } from "./sessions.ts";
import type { FoundSessions, SessionFile, SessionQuery } from "./sessions.ts";
import { findSubagentSessions } from "./subagents.ts";

// `aletha usage record` (#640): the token usage of a ticket's sessions recorded without a stop, so
// that a command run right before the ticket's last commit (`ship`'s evidence commit) gets the
// usage of the work since each session's last stop into it (docs/architecture/usage.md). The same
// run imports the advisory calls its work context staged (#1126, `advisory.ts`).

export interface RecordSessionsOptions {
  /** Where the command runs: inside the ticket's work tree. */
  readonly cwd: string;
  /** Environment of git, `CLAUDE_CONFIG_DIR` and `CODEX_HOME`. Default: `process.env`. */
  readonly env?: NodeJS.ProcessEnv;
  /** The home folder holding `.omp/` (and `.claude/`, `.codex/`). Default: the user's home folder. */
  readonly home?: string;
  /** Sessions that began before this time are left out. Default: when the branch was created. */
  readonly since?: Date;
  /** Finding no session is no failure (exit 0, the warning still on stderr). */
  readonly allowNone?: boolean;
  /** The time of the lines. Default: now. */
  readonly now?: Date;
}

export interface RecordSessionsOutput {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** A refusal: nothing was recorded, for the reason in the message. */
class RecordRefusal extends Error {}

function git(args: readonly string[], cwd: string, env: NodeJS.ProcessEnv): string {
  const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  if (result.status === 0) return result.stdout.trim();
  const cause = (result.error?.message ?? result.stderr).trim().split("\n")[0] ?? "";
  throw new RecordRefusal(
    `\`git ${args.join(" ")}\` failed: ${cause || `exit ${String(result.status)}`}`,
  );
}

/**
 * The oldest entry of the reflog of `branch` (`git worktree add -b`, `git switch -c`): when the
 * branch was created, and as `instance` that time with the commit it was created at, which a
 * branch of the same name created again does not share. Null without a reflog.
 */
function firstEntry(root: string, branch: string, env: NodeJS.ProcessEnv) {
  const reflog = ["reflog", "show", "--date=unix", "--format=%gd %H", `refs/heads/${branch}`];
  const oldest = git(reflog, root, env).split("\n").at(-1) ?? "";
  const [, seconds, commit] = /@\{([0-9]+)\} ([0-9a-f]+)$/.exec(oldest) ?? [];
  if (seconds === undefined || commit === undefined) return null;
  return { created: new Date(Number(seconds) * 1000), instance: `${seconds} ${commit}` };
}

/**
 * Where the recording window starts and which instance of `branch` is checked out. Without
 * `since` the window starts when the branch was created: refused without a reflog, which would
 * leave the window open to every older session of the work tree. With `since`, a branch whose
 * reflog git cannot read has no instance: nothing can have been staged for it.
 */
function windowOf(work: { root: string; branch: string }, env: NodeJS.ProcessEnv, since?: Date) {
  if (since === undefined) {
    const first = firstEntry(work.root, work.branch, env);
    if (first !== null) return { since: first.created, instance: first.instance };
    throw new RecordRefusal(
      `branch ${work.branch} has no reflog to date its creation; pass --since`,
    );
  }
  try {
    return { since, instance: firstEntry(work.root, work.branch, env)?.instance ?? null };
  } catch (error) {
    if (!(error instanceof RecordRefusal)) throw error;
    return { since, instance: null };
  }
}

/** The work trees of the repository at `root`: `git worktree list`, the main one first. */
function worktreesOf(root: string, env: NodeJS.ProcessEnv): string[] {
  const lines = git(["worktree", "list", "--porcelain"], root, env).split("\n");
  return lines.filter((line) => line.startsWith("worktree ")).map((line) => line.slice(9));
}

/** The work tree's top-level sessions, then its omp subagent sessions. */
function findAll(query: SessionQuery): FoundSessions {
  const top = findSessions(query);
  const worktrees = worktreesOf(query.root, query.env);
  const sub = findSubagentSessions({ ...query, worktrees });
  return { sessions: [...top.sessions, ...sub.sessions], notes: [...top.notes, ...sub.notes] };
}

/**
 * The checked-out ticket of the work tree at `root` and whether its usage stays local, by the
 * policy under `state`, the state root (`stateRoot`); a policy in the local folder is named by its
 * path there.
 */
function ticketOf(root: string, state: string, env: NodeJS.ProcessEnv) {
  const path = join(state, DEFAULT_POLICY_PATH);
  const name = state === root ? DEFAULT_POLICY_PATH : path;
  if (!existsSync(path)) throw new RecordRefusal(`${name} is missing`);
  const read = readPolicyFile(path);
  if (!("policy" in read)) {
    throw new RecordRefusal(`${name} cannot be used: ${read.problems.join("; ")}`);
  }
  const branch = git(["symbolic-ref", "--quiet", "--short", "HEAD"], root, env);
  const issue = issueFromBranch(branch, read.policy.branchPrefix);
  if (issue === null) {
    throw new RecordRefusal(`${branch} is no ticket branch (${read.policy.branchPrefix}<N>-…)`);
  }
  return { issue, local: read.policy.usage === "local", branch };
}

/** The state root of the work tree at `root`; a relative `ALETHA_HOME` is a refusal. */
function stateOf(root: string, env: NodeJS.ProcessEnv, home: string): string {
  try {
    return stateRoot(root, { env, home });
  } catch (error) {
    if (error instanceof LocalError) throw new RecordRefusal(error.message);
    throw error;
  }
}

/**
 * Records each session as a stop of it would, into the usage file under `where.state` (the
 * session files resolve against `where.root`, the work tree); one stderr line per session it could
 * not record.
 */
function recordEach(
  sessions: readonly SessionFile[],
  where: { readonly root: string; readonly state: string },
  ticket: { issue: number; local: boolean },
  now: Date,
): string[] {
  return sessions.flatMap(({ id, file, format }) => {
    const key = format === "omp" ? "session_file" : "transcript_path";
    const stdin = JSON.stringify({ session_id: id, [key]: file });
    const root = where.state;
    const note = recordUsage({ harness: format, stdin, cwd: where.root, root, ticket, now });
    return note === "" ? [] : [note.replace(/^hook stop: /, `usage record: ${file}: `)];
  });
}

/**
 * The command's output once the sessions are found and recorded and the staged calls imported;
 * `failed`: the stderr lines of sessions. An imported call is no session: it changes neither the
 * count nor the warning of a run that found none.
 */
function outcome(
  found: FoundSessions,
  failed: readonly string[],
  where: { root: string; since: Date; path: string; allowNone: boolean },
  calls: PendingImport,
): RecordSessionsOutput {
  const { sessions, notes } = found;
  const since = where.since.toISOString();
  const count = `${String(sessions.length)} session${sessions.length === 1 ? "" : "s"}`;
  const stdout = `usage record: ${count} since ${since} read into ${where.path}\n`;
  const none = sessions.length === 0 ? [`no session of ${where.root} since ${since}`] : [];
  const warnings = [...notes, ...none].map((note) => `usage record: ${note}\n`);
  const refused = [...failed, ...calls.failed];
  const ok = refused.length === 0 && (none.length === 0 || where.allowNone);
  return {
    exitCode: ok ? 0 : 1,
    stdout: stdout + calls.stdout.join(""),
    stderr: [...warnings, ...calls.warnings, ...refused].join(""),
  };
}

/** The work tree around `cwd`, its state root and its checked-out ticket; refused off a ticket branch. */
function workOf(cwd: string, env: NodeJS.ProcessEnv, home: string) {
  const root = git(["rev-parse", "--show-toplevel"], cwd, env);
  const state = stateOf(root, env, home);
  return { root, state, ...ticketOf(root, state, env) };
}

/** A work context that calls can be staged for. */
export interface AdvisoryBinding {
  /** The ticket the staged calls are charged to. */
  readonly issue: number;
  /** Stages one dispatched call for that ticket; anything but `staged` staged nothing. */
  readonly stage: (call: AdvisoryCall) => StageOutcome;
}

/**
 * Binds advisory usage to the work context around `cwd` as it is now: the work tree, its state
 * root and policy, and the checked-out ticket branch with its instance. Calls staged through the
 * binding stay that ticket's whatever is checked out later; `aletha usage record` imports them
 * when it runs in the same work tree on the same branch instance. Null when there is no such
 * context (no git work tree, no usable policy, a detached HEAD, no ticket branch, no reflog):
 * the call is unattached and nothing is written. Reads git and the policy, writes nothing.
 */
export function bindAdvisoryUsage(
  options: Pick<RecordSessionsOptions, "cwd" | "env" | "home">,
): AdvisoryBinding | null {
  const env = options.env ?? process.env;
  try {
    const work = workOf(options.cwd, env, options.home ?? homedir());
    const first = firstEntry(work.root, work.branch, env);
    if (first === null) return null;
    const context = { ...work, instance: first.instance };
    return { issue: work.issue, stage: (call) => stagePending(context, call) };
  } catch (error) {
    if (!(error instanceof RecordRefusal)) throw error;
    return null;
  }
}

/**
 * Appends the token usage of every Claude Code, omp and Codex session that ran in the work tree's top
 * level, and of every omp subagent session of it (`findSubagentSessions`), that began at or after
 * `since` to the ticket's usage file, as the stop hook would at a stop of each (`recordUsage`): a
 * session whose totals equal its last line gets no new one. The policy and the usage file are the
 * state root's (`stateRoot`): in local mode the local folder's, named by their paths there. Files
 * the file system refuses are skipped with a stderr line. Then it imports the advisory calls
 * staged for this work tree's ticket branch (`importPending`), one stdout line per usage file
 * that got calls. Exit 1 when it refuses (no ticket branch, no usable policy, no reflog, a
 * relative `ALETHA_HOME`), finds no session (unless `allowNone`), or a session could not be
 * recorded or a staged call not imported; the others are recorded all the same.
 */
export function recordSessions(options: RecordSessionsOptions): RecordSessionsOutput {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  try {
    const work = workOf(options.cwd, env, home);
    const { root, state, issue, local } = work;
    const { since, instance } = windowOf(work, env, options.since);
    const found = findAll({ home, root, since, env });
    const ticket = { issue, local };
    const failed = recordEach(found.sessions, { root, state }, ticket, options.now ?? new Date());
    const calls: PendingImport =
      instance === null
        ? { stdout: [], warnings: [], failed: [] }
        : importPending({ ...work, instance }, since);
    const file = local ? localUsagePath(issue) : evidenceUsagePath(issue);
    const path = state === root ? file : join(state, file);
    const where = { root, since, path, allowNone: options.allowNone === true };
    return outcome(found, failed, where, calls);
  } catch (error) {
    if (!(error instanceof RecordRefusal)) throw error;
    return { exitCode: 1, stdout: "", stderr: `usage record: ${error.message}\n` };
  }
}
