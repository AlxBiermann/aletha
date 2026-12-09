import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { evidenceUsagePath, issueFromBranch } from "@aletha/core";
import { localUsagePath, recordUsage } from "../hook/index.ts";
import { LocalError, stateRoot } from "../local/index.ts";
import { DEFAULT_POLICY_PATH, readPolicyFile } from "../policy/index.ts";
import { findSessions } from "./sessions.ts";
import type { FoundSessions, SessionFile, SessionQuery } from "./sessions.ts";
import { findSubagentSessions } from "./subagents.ts";

// `aletha usage record` (#640): the token usage of a ticket's sessions recorded without a stop, so
// that a command run right before the ticket's last commit (`ship`'s evidence commit) gets the
// usage of the work since each session's last stop into it (docs/architecture/usage.md).

export interface RecordSessionsOptions {
  /** Where the command runs: inside the ticket's work tree. */
  readonly cwd: string;
  /** Environment of git, and `CLAUDE_CONFIG_DIR`. Default: `process.env`. */
  readonly env?: NodeJS.ProcessEnv;
  /** The home folder holding `.omp/` (and `.claude/`). Default: the user's home folder. */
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
 * When `branch` was created: the time of the oldest entry of its reflog (`git worktree add -b`,
 * `git switch -c`). Refused without a reflog, which would leave the window open to every older
 * session of the work tree.
 */
function branchCreated(root: string, branch: string, env: NodeJS.ProcessEnv): Date {
  const reflog = ["reflog", "show", "--date=unix", "--format=%gd", `refs/heads/${branch}`];
  const oldest = git(reflog, root, env).split("\n").at(-1) ?? "";
  const seconds = /@\{([0-9]+)\}$/.exec(oldest)?.[1];
  if (seconds === undefined) {
    throw new RecordRefusal(`branch ${branch} has no reflog to date its creation; pass --since`);
  }
  return new Date(Number(seconds) * 1000);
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
    const key = format === "claude" ? "transcript_path" : "session_file";
    const stdin = JSON.stringify({ session_id: id, [key]: file });
    const root = where.state;
    const note = recordUsage({ harness: format, stdin, cwd: where.root, root, ticket, now });
    return note === "" ? [] : [note.replace(/^hook stop: /, `usage record: ${file}: `)];
  });
}

/** The command's output once the sessions are found and recorded; `failed`: stderr lines. */
function outcome(
  found: FoundSessions,
  failed: readonly string[],
  where: { root: string; since: Date; path: string; allowNone: boolean },
): RecordSessionsOutput {
  const { sessions, notes } = found;
  const since = where.since.toISOString();
  const count = `${String(sessions.length)} session${sessions.length === 1 ? "" : "s"}`;
  const stdout = `usage record: ${count} since ${since} read into ${where.path}\n`;
  const none = sessions.length === 0 ? [`no session of ${where.root} since ${since}`] : [];
  const warnings = [...notes, ...none].map((note) => `usage record: ${note}\n`);
  const ok = failed.length === 0 && (none.length === 0 || where.allowNone);
  return { exitCode: ok ? 0 : 1, stdout, stderr: [...warnings, ...failed].join("") };
}

/**
 * Appends the token usage of every Claude Code and omp session that ran in the work tree's top
 * level, and of every omp subagent session of it (`findSubagentSessions`), that began at or after
 * `since` to the ticket's usage file, as the stop hook would at a stop of each (`recordUsage`): a
 * session whose totals equal its last line gets no new one. The policy and the usage file are the
 * state root's (`stateRoot`): in local mode the local folder's, named by their paths there. Files
 * the file system refuses are skipped with a stderr line. Exit 1 when it refuses (no ticket
 * branch, no usable policy, no reflog, a relative `ALETHA_HOME`), finds no session (unless
 * `allowNone`), or a session could not be recorded; the other sessions are recorded all the same.
 */
export function recordSessions(options: RecordSessionsOptions): RecordSessionsOutput {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  try {
    const root = git(["rev-parse", "--show-toplevel"], options.cwd, env);
    const state = stateOf(root, env, home);
    const { issue, local, branch } = ticketOf(root, state, env);
    const since = options.since ?? branchCreated(root, branch, env);
    const found = findAll({ home, root, since, env });
    const ticket = { issue, local };
    const failed = recordEach(found.sessions, { root, state }, ticket, options.now ?? new Date());
    const file = local ? localUsagePath(issue) : evidenceUsagePath(issue);
    const path = state === root ? file : join(state, file);
    return outcome(found, failed, { root, since, path, allowNone: options.allowNone === true });
  } catch (error) {
    if (!(error instanceof RecordRefusal)) throw error;
    return { exitCode: 1, stdout: "", stderr: `usage record: ${error.message}\n` };
  }
}
