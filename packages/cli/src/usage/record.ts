import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { evidenceUsagePath, issueFromBranch } from "@aletha/core";
import { localUsagePath, recordUsage } from "../hook/index.ts";
import { DEFAULT_POLICY_PATH, readPolicyFile } from "../policy/index.ts";
import { findSessions } from "./sessions.ts";

// `aletha usage record` (#640): the token usage of a ticket's sessions recorded without a stop, so
// that a command run right before the ticket's last commit (`ship`'s evidence commit) gets the
// usage of the work since each session's last stop into it (docs/architecture/usage.md).

export interface RecordSessionsOptions {
  /** Where the command runs: inside the ticket's work tree. */
  readonly cwd: string;
  /** The folder holding `.claude/` and `.omp/`. Default: the user's home folder. */
  readonly home?: string;
  /** Sessions written before this time are left out. Default: when the branch was created. */
  readonly since?: Date;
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

function git(args: readonly string[], cwd: string): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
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
function branchCreated(root: string, branch: string): Date {
  const entries = git(
    ["reflog", "show", "--date=unix", "--format=%gd", `refs/heads/${branch}`],
    root,
  );
  const oldest = entries.split("\n").at(-1) ?? "";
  const seconds = /@\{([0-9]+)\}$/.exec(oldest)?.[1];
  if (seconds === undefined) {
    throw new RecordRefusal(`branch ${branch} has no reflog to date its creation; pass --since`);
  }
  return new Date(Number(seconds) * 1000);
}

/** The checked-out ticket of the work tree at `root` and whether its usage stays local. */
function ticketOf(root: string): { issue: number; local: boolean; branch: string } {
  const path = join(root, DEFAULT_POLICY_PATH);
  if (!existsSync(path)) throw new RecordRefusal(`${DEFAULT_POLICY_PATH} is missing`);
  const read = readPolicyFile(path);
  if (!("policy" in read)) {
    throw new RecordRefusal(`${DEFAULT_POLICY_PATH} cannot be used: ${read.problems.join("; ")}`);
  }
  const branch = git(["symbolic-ref", "--quiet", "--short", "HEAD"], root);
  const issue = issueFromBranch(branch, read.policy.branchPrefix);
  if (issue === null) {
    throw new RecordRefusal(`${branch} is no ticket branch (${read.policy.branchPrefix}<N>-…)`);
  }
  return { issue, local: read.policy.usage === "local", branch };
}

/**
 * Appends the token usage of every Claude Code and omp session whose working directory is the
 * work tree's top level and that was written since `since` to the ticket's usage file, as the stop
 * hook would at a stop of each (`recordUsage`): a session whose totals equal its last line gets no
 * new one. Exit 1 when it refuses (no ticket branch, no policy, no reflog) or a session could not
 * be recorded, with one stderr line each; the other sessions are recorded all the same.
 */
export function recordSessions(options: RecordSessionsOptions): RecordSessionsOutput {
  try {
    const root = git(["rev-parse", "--show-toplevel"], options.cwd);
    const { issue, local, branch } = ticketOf(root);
    const since = options.since ?? branchCreated(root, branch);
    const sessions = findSessions(options.home ?? homedir(), root, since);
    const ticket = { issue, local };
    const now = options.now ?? new Date();
    const notes = sessions.map(({ id, file, format }) => {
      const key = format === "claude" ? "transcript_path" : "session_file";
      const stdin = JSON.stringify({ session_id: id, [key]: file });
      const note = recordUsage({ harness: format, stdin, cwd: root, root, ticket, now });
      return note.replace(/^hook stop: /, `usage record: ${file}: `);
    });
    const path = local ? localUsagePath(issue) : evidenceUsagePath(issue);
    const count = `${String(sessions.length)} session${sessions.length === 1 ? "" : "s"}`;
    const stdout = `usage record: ${count} since ${since.toISOString()} read into ${path}\n`;
    const stderr = notes.join("");
    return { exitCode: stderr === "" ? 0 : 1, stdout, stderr };
  } catch (error) {
    if (!(error instanceof RecordRefusal)) throw error;
    return { exitCode: 1, stdout: "", stderr: `usage record: ${error.message}\n` };
  }
}
