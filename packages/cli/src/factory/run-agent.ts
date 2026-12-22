// The one place that starts an agent (docs/architecture/factory.md, "The agent runner"): in a fresh
// worktree, without a token, inside its time and token budget. The verdict comes from what this
// process observes: the exit, the meter, git and the gate; never from what the agent printed.
import type { SpawnOptions } from "node:child_process";
import {
  closeSync,
  mkdtempSync,
  openSync,
  realpathSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { humanMergeFiles, parseAgentResult } from "@aletha/core";
import type {
  AgentAutomation,
  AgentFailure,
  AgentResult,
  AgentSettings,
  Policy,
} from "@aletha/core";
import { GateRefusal, runGate } from "../gate/index.ts";
import { ProcessGroups, forwardSignals, superviseGroup } from "../process/index.ts";
import type { GroupExit, Supervised } from "../process/index.ts";
import { SYSTEM_CLOCK, runEnvironment } from "../verify-skill/index.ts";
import type { Clock } from "../verify-skill/index.ts";
import { gitOut, gitRun, headCommit } from "./config.ts";
import { meterRun, watchRun } from "./meter.ts";
import type { WatchResult } from "./meter.ts";

export interface AgentRunRequest {
  readonly automation: AgentAutomation;
  readonly subject: string;
  readonly run: string;
  readonly brief: string;
  /** The checkout of the default branch: its gate config and policy judge the agent's branch. */
  readonly checkout: string;
  /** The commit of the checkout the branch starts from. */
  readonly base: string;
  /** The new branch. */
  readonly branch: string;
  readonly agent: AgentSettings;
  /** At most this many tokens. */
  readonly limit: number;
  readonly policy: Policy;
  /** The caller's environment; only the allowed names of it reach the agent. */
  readonly env: NodeJS.ProcessEnv;
  /** The file the agent's output goes to; null: nowhere. */
  readonly log: string | null;
  readonly clock?: Clock;
  readonly now?: () => number;
}

/** What the worktree of a run needs removed; `created` once git made it and its branch. */
interface Workplace {
  /** A private folder outside the repository, removed after the run. */
  readonly dir: string;
  readonly tree: string;
  created: boolean;
}

/** Why the run failed, in the runner's words; a file name in it is the agent's. */
interface Failure {
  readonly failure: AgentFailure;
  readonly reason: string;
}

const REASON_MAX = 300;
/** Bytes of the agent's output that are kept. */
const LOG_MAX = 10 * 1024 * 1024;
const LOG_CUT = "\n[aletha: the rest of the output was dropped]\n";

/** `text` as one printable line: a file name can hold anything. */
function oneLine(text: string): string {
  return text.slice(0, REASON_MAX).replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, "?");
}

/** The environment without tokens, the variables the config names, and an identity to commit as. */
function agentEnvironment({ agent, automation, env }: AgentRunRequest): NodeJS.ProcessEnv {
  const named = (agent.env ?? []).flatMap((name) =>
    env[name] === undefined ? [] : [[name, env[name]] as const],
  );
  const name = `aletha ${automation}`;
  const email = "factory@aletha.invalid";
  return {
    ...runEnvironment(env),
    ...Object.fromEntries(named),
    GIT_AUTHOR_NAME: name,
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: name,
    GIT_COMMITTER_EMAIL: email,
  };
}

/** Removes the worktree and its folder, and the branch when nothing was committed to it. */
function removeWorkplace({ checkout, branch, base, env }: AgentRunRequest, place: Workplace): void {
  rmSync(place.dir, { recursive: true, force: true, maxRetries: 3 });
  if (!place.created) return;
  gitRun(["worktree", "prune"], checkout, env);
  const tip = gitRun(["rev-parse", "--verify", `refs/heads/${branch}`], checkout, env);
  if (tip.stdout.trim() === base) gitRun(["branch", "-D", "--", branch], checkout, env);
}

/** Starts the agent; the message instead when it cannot be spawned at all (`E2BIG`). */
function startAgent(
  request: AgentRunRequest,
  { dir, tree }: Workplace,
  scope: { readonly groups: ProcessGroups; readonly budget: AbortSignal },
): Supervised | string {
  const [program = "", ...args] = request.agent.command;
  const brief = join(dir, "brief");
  writeFileSync(brief, request.brief, { mode: 0o600 });
  const input = openSync(brief, "r");
  const output = request.log === null ? "ignore" : "pipe";
  const env = agentEnvironment(request);
  try {
    const options: SpawnOptions = { cwd: tree, env, stdio: [input, output, output] };
    return superviseGroup(program, args, options, scope);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    closeSync(input);
  }
}

/**
 * Writes the first `LOG_MAX` bytes the agent prints to `path` and drops the rest, which is still
 * read so that the agent never blocks. Returns how to close it after the agent's exit.
 */
function keepOutput({ child }: Supervised, path: string): () => void {
  const file = openSync(path, "w");
  let room = LOG_MAX;
  const keep = (chunk: Buffer): void => {
    if (room <= 0) return;
    const part = chunk.subarray(0, room);
    room -= part.length;
    try {
      writeSync(file, room > 0 ? part : Buffer.concat([part, Buffer.from(LOG_CUT)]));
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error)) throw error;
      // A full disk ends the log, not the run: nothing is judged by it.
      room = 0;
    }
  };
  child?.stdout?.on("data", keep);
  child?.stderr?.on("data", keep);
  return () => {
    room = 0;
    child?.stdout?.destroy();
    child?.stderr?.destroy();
    closeSync(file);
  };
}

/** What the runner saw of the agent's process. */
interface Observed {
  readonly exit: GroupExit;
  readonly watch: WatchResult;
  readonly timedOut: boolean;
}

async function supervise(
  request: AgentRunRequest,
  place: Workplace,
  groups: ProcessGroups,
): Promise<Observed> {
  const { clock = SYSTEM_CLOCK, now = Date.now, agent, env, limit } = request;
  const since = new Date(now());
  const stop = new AbortController();
  const timeout = clock.after(agent.timeoutMinutes * 60_000);
  const budget = AbortSignal.any([stop.signal, timeout]);
  const group = startAgent(request, place, { groups, budget });
  if (typeof group === "string") {
    const exit = { code: null, signal: null, error: group };
    return { exit, watch: { end: null, stopped: false, tokens: 0 }, timedOut: false };
  }
  const query = {
    home: env.HOME ?? homedir(),
    root: place.tree,
    since,
    env: agentEnvironment(request),
    limit,
  };
  const closeLog = request.log === null ? () => undefined : keepOutput(group, request.log);
  const watch = await watchRun({
    read: () => meterRun(query),
    exited: group.exited,
    stop: () => {
      stop.abort();
    },
    clock,
    now,
  });
  const exit = await group.exited;
  closeLog();
  if (exit.error !== null) return { exit, watch: { ...watch, tokens: 0 }, timedOut: false };
  // A group the timeout killed ends by a signal; one that exited just before it has its own code.
  return { exit, watch, timedOut: timeout.aborted && exit.signal !== null };
}

/** The failure the agent's process shows by itself, before anyone looks at its branch. */
function processFailure({ exit, watch, timedOut }: Observed, request: AgentRunRequest) {
  const { limit, agent } = request;
  const failed = (failure: AgentFailure, reason: string): Failure => ({ failure, reason });
  if (exit.error !== null) return failed("not-started", `the agent did not start: ${exit.error}`);
  if (watch.end === "budget-spent") {
    const used = `${String(watch.tokens)} tokens used, ${String(limit)} allowed`;
    return failed("budget-spent", used);
  }
  if (timedOut) return failed("timeout", `no end within ${String(agent.timeoutMinutes)} minutes`);
  const unmeasured = "no session file with token counts was found for the agent";
  if (watch.stopped) return failed("unmeasured", unmeasured);
  if (exit.code !== 0) {
    return failed("exit-code", `the agent ended with ${String(exit.code ?? exit.signal)}`);
  }
  return watch.end === null ? null : failed(watch.end, unmeasured);
}

/** The commits the branch has beyond the base, oldest first; null when it does not continue it. */
function branchCommits({ checkout, base, branch, env }: AgentRunRequest): string[] | null {
  const ref = `refs/heads/${branch}`;
  if (!gitRun(["merge-base", "--is-ancestor", base, ref], checkout, env).ok) return null;
  const listed = gitOut(["rev-list", "--reverse", `${base}..${ref}`], checkout, env);
  return listed.split("\n").filter((commit) => commit !== "");
}

/** The failure of the branch itself: what was committed, and to which files. */
function branchFailure(request: AgentRunRequest, commits: readonly string[] | null) {
  const { checkout, base, branch, env, policy } = request;
  const moved = headCommit(checkout, env) !== base;
  const status = ["status", "--porcelain", "--untracked-files=no"];
  const failed = (failure: AgentFailure, reason: string): Failure => ({ failure, reason });
  if (moved || gitOut(status, checkout, env) !== "") {
    return failed("checkout-changed", "the checkout that judges the branch was changed");
  }
  if (commits === null) return failed("rewritten", "the branch does not continue its base commit");
  if (commits.length === 0) return failed("no-commit", "the agent committed nothing");
  // Plumbing, so that no diff setting the agent wrote into the shared config leaves a file out.
  const diff = ["diff-tree", "-r", "--name-only", "-z", "--no-renames", "--ignore-submodules=none"];
  const listed = gitOut([...diff, base, `refs/heads/${branch}`, "--"], checkout, env);
  const files = listed.split("\0").filter((file) => file !== "");
  const [first, ...more] = humanMergeFiles(files, policy);
  if (first === undefined) return null;
  const others = more.length === 0 ? "" : ` and ${String(more.length)} more`;
  return failed("protected-path", `changed ${first.pattern}: ${first.file}${others}`);
}

/**
 * The gate over the branch as committed: what the agent left uncommitted is removed first, files
 * git ignores (an install) stay. The config is the checkout's, the environment has no key.
 */
async function gateFailure(request: AgentRunRequest, tree: string): Promise<Failure | null> {
  const { checkout, branch, env } = request;
  gitOut(["checkout", "-q", "--force", branch, "--"], tree, env);
  gitOut(["clean", "-ffdq"], tree, env);
  try {
    const options = {
      cwd: checkout,
      root: tree,
      env: { ...runEnvironment(env), GIT_NO_REPLACE_OBJECTS: "1" },
    };
    const { green, red } = await runGate(undefined, options);
    return green ? null : { failure: "gate-red", reason: `the gate is red: ${red.join(", ")}` };
  } catch (error) {
    if (!(error instanceof GateRefusal)) throw error;
    return { failure: "gate-red", reason: `the gate refused to run: ${error.message}` };
  }
}

/** The verdict on a run that ended: the first failure found; the gate runs only without one. */
async function verdictOf(request: AgentRunRequest, observed: Observed, tree: string) {
  const commits = branchCommits(request);
  const early = processFailure(observed, request) ?? branchFailure(request, commits);
  if (early !== null) return { commits: commits ?? [], gate: "not-run", ...early };
  const red = await gateFailure(request, tree);
  if (red !== null) return { commits, gate: "red", ...red };
  const reason = `the gate is green over ${String(commits?.length)} commit(s)`;
  return { commits, gate: "green", failure: null, reason };
}

/** Runs the agent and judges what it left; see `AGENT_FAILURES` for every way to fail. */
async function runIn(request: AgentRunRequest, place: Workplace, groups: ProcessGroups) {
  const { checkout, base, branch, env, automation, subject, run, now = Date.now } = request;
  const started = now();
  gitOut(["worktree", "add", "-q", "-b", branch, place.tree, base], checkout, env);
  place.created = true;
  const observed = await supervise(request, place, groups);
  const { reason, ...verdict } = await verdictOf(request, observed, place.tree);
  return parseAgentResult({
    schema: 1,
    automation,
    subject,
    run,
    base,
    branch,
    ...verdict,
    tokens: observed.watch.tokens,
    minutes: Math.round((now() - started) / 6000) / 10,
    reason: oneLine(reason),
  });
}

/**
 * Runs the agent of `request` in a fresh worktree on its new branch and returns the result. SIGINT,
 * SIGTERM and SIGHUP kill the agent's whole process group and remove the worktree; the branch
 * stays when it has commits. Throws a `FactoryFailure` when git cannot make the worktree.
 */
export async function runAgent(request: AgentRunRequest): Promise<AgentResult> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-factory-")));
  const place = { dir, tree: join(dir, "tree"), created: false };
  const groups = new ProcessGroups();
  const release = forwardSignals(() => {
    groups.killAll();
    removeWorkplace(request, place);
  });
  try {
    return await runIn(request, place, groups);
  } finally {
    // Whatever ended the run, an exception too: no agent goes on without its budget.
    groups.killAll();
    removeWorkplace(request, place);
    release();
  }
}
