import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  RoundsFileError,
  evidenceRoundsPath,
  gitEnv,
  issueFromBranch,
  roundsLine,
} from "@aletha/core";
import { DEFAULT_POLICY_PATH, readPolicyFile } from "../policy/index.ts";
import { GateRefusal } from "./run-config.ts";

// `aletha gate run --record pre-push` (#866): a red run before a push appends one line to the
// ticket's rounds file (#612; docs/architecture/break-rate.md). Recording never changes the
// verdict: whatever goes wrong here records nothing and says so in one stderr line.

/** The sources `--record` takes: the one the rounds format has for a gate run. */
const RECORD_SOURCES = ["pre-push"] as const;

/** What `--record` needs to know of the other flags. */
interface RecordFlags {
  readonly record?: string | undefined;
  readonly root?: string | undefined;
  readonly edited?: readonly string[] | undefined;
  readonly fix?: true | undefined;
}

/**
 * Refuses any `--record` but `pre-push`, and `--record` with `--edited` or `--fix`: an edit-hook
 * or fix run is no push.
 */
function refuseRecord({ record, edited, fix }: RecordFlags): void {
  if (record === undefined) return;
  if (record !== "pre-push") {
    throw new GateRefusal(
      `gate: unknown --record "${record}"; valid: ${RECORD_SOURCES.join(", ")}`,
    );
  }
  const clash = edited === undefined ? (fix === true ? "--fix" : undefined) : "--edited";
  if (clash === undefined) return;
  throw new GateRefusal(`gate: --record and ${clash} exclude each other; such a run is no push`);
}

/**
 * The checked-out branch of the work tree around `tree`; null for a detached HEAD. Asked without
 * the variables that point git elsewhere (`gitEnv`): git sets `GIT_DIR` for every hook it runs,
 * and the branch must be the judged tree's, not the pushing repository's.
 */
function branchOf(tree: string, env: NodeJS.ProcessEnv): string | null {
  const result = spawnSync("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], {
    cwd: tree,
    env: gitEnv(env),
    encoding: "utf8",
  });
  if (result.status === 0) return result.stdout.trim();
  const err = result.error?.message ?? result.stderr.trim();
  // `--quiet`: exit 1 without a message means HEAD is detached, not a failure.
  if (result.status === 1 && err === "") return null;
  throw new Error(`\`git symbolic-ref HEAD\` failed: ${err}`);
}

/** The ticket checked out in `tree` (`branchPrefix` of its policy + `<N>-…`), else null. */
function ticketOf(tree: string, env: NodeJS.ProcessEnv): number | null {
  const path = join(tree, DEFAULT_POLICY_PATH);
  if (!existsSync(path)) throw new Error(`${DEFAULT_POLICY_PATH} is missing`);
  const read = readPolicyFile(path);
  if (!("policy" in read)) {
    throw new Error(`${DEFAULT_POLICY_PATH} cannot be used: ${read.problems.join("; ")}`);
  }
  const branch = branchOf(tree, env);
  return branch === null ? null : issueFromBranch(branch, read.policy.branchPrefix);
}

function message(error: unknown): string {
  if (error instanceof RoundsFileError) return error.issues.join("; ");
  return error instanceof Error ? error.message : String(error);
}

/**
 * Appends `{ schema: 1, at, source: "pre-push", red }` to `.aletha/evidence/<N>/rounds.jsonl` in
 * the judged `tree` when the run is red (`red` not empty) and `tree` has ticket branch `<N>`
 * checked out; a green run, another branch and a detached HEAD append nothing. Returns the stderr
 * note: "" when it recorded or had nothing to record, else `gate: rounds not recorded: <message>`.
 */
function recordPrePush(tree: string, red: readonly string[], env: NodeJS.ProcessEnv): string {
  if (red.length === 0) return "";
  try {
    const issue = ticketOf(tree, env);
    if (issue === null) return "";
    const at = new Date().toISOString();
    const line = roundsLine({ schema: 1, at, source: "pre-push", red: [...red] });
    const file = join(tree, evidenceRoundsPath(issue));
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, line);
    return "";
  } catch (error) {
    return `gate: rounds not recorded: ${message(error)}\n`;
  }
}

/**
 * Runs `run` with `--record` honoured: refuses a bad `--record` before `run` starts (so before the
 * config is read), and after a red run with `--record pre-push` records it in the judged tree
 * (`--root` against the working directory, else the working directory). `note`: the stderr text
 * of the recording, "" without `--record`; the run's own result is returned unchanged.
 */
export async function recordedRun<Result extends { readonly red: readonly string[] }>(
  flags: RecordFlags,
  run: () => Promise<Result>,
): Promise<Result & { readonly note: string }> {
  refuseRecord(flags);
  const result = await run();
  if (flags.record === undefined) return { ...result, note: "" };
  const tree = resolve(flags.root ?? ".");
  return { ...result, note: recordPrePush(tree, result.red, process.env) };
}
