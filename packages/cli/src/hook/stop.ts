import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_STOP_ROUNDS,
  GATE_CONFIG_PATH,
  blockedMarkerPath,
  guardStop,
  issueFromBranch,
  normalizeReport,
  parseSessionStart,
  sessionStartPath,
  stopHandoff,
  stopNext,
  stopRounds,
} from "@aletha/core";
import type { GateConfig, Policy, StopDecision, StopInput } from "@aletha/core";
import { GateRefusal, readGateConfig, runGate } from "../gate/index.ts";
import { DEFAULT_POLICY_PATH, readPolicyFile } from "../policy/index.ts";
import { CODECS } from "./codecs.ts";
import type { Harness, StopVerdict } from "./codecs.ts";
import { sha256, workTreeFingerprint } from "./fingerprint.ts";
import {
  ERROR_NEXT,
  LAST_ROUND,
  POLICY_NEXT,
  capReport,
  ticketHandoff,
  ticketNext,
  unfinishedNote,
} from "./reason.ts";
import { recordRound } from "./rounds.ts";
import { readStopState, saveStopState } from "./state.ts";
import { recordUsage } from "./usage.ts";
import type { UsageTicket } from "./usage.ts";

export interface StopHookOptions {
  readonly harness: Harness;
  /** The harness's stop-hook JSON as read from stdin. */
  readonly stdin: string;
  /** Where the harness runs the hook; the hook works from its git work tree's top level. */
  readonly cwd?: string;
  /** Environment of git and the gate's checks. Default: `process.env`. */
  readonly env?: NodeJS.ProcessEnv;
  /** Gate config, relative to the work tree's top level. Default: `.aletha/gate.json`. */
  readonly config?: string;
  /** The ref `gate run --changed` measures from. Default: the policy's `base`, else `runGate`'s. */
  readonly base?: string;
}

/** The gate runner the hook calls: `runGate`, or a fake in tests. */
export type GateRunner = typeof runGate;

export interface StopHookOutput {
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * What a block's reason ends with: `next` on every round but the hand-over round, which ends with
 * `handoff(<its round>)`; `rounds` is the guard's.
 */
interface Steps {
  readonly next: string;
  readonly handoff: (round: number) => string;
  readonly rounds: number;
}

/**
 * The session before the loop guard: not gated, untouched (it changed nothing in the work tree of
 * ticket `issue` since it started), green, red with a report, its steps and the checks that were
 * red (none for a refused gate or a failure), or cut off by the budget: red only through `checks`,
 * which did not finish, so no verdict on the change.
 */
type Outcome =
  | { readonly kind: "pass" }
  | { readonly kind: "untouched"; readonly issue: number }
  | { readonly kind: "green" }
  | {
      readonly kind: "red";
      readonly report: string;
      readonly steps: Steps;
      readonly red: readonly string[];
    }
  | { readonly kind: "unfinished"; readonly checks: readonly string[] };

/**
 * The steps of a failure without a ticket number (policy, git, an internal error): `next` on every
 * round, the last one saying that the next stop goes through; the default number of rounds.
 */
function failureSteps(next: string): Steps {
  return { next, handoff: () => `${next} ${LAST_ROUND}`, rounds: DEFAULT_STOP_ROUNDS };
}

/** A failure the hook expects (git, policy); reported as a red outcome with its next step. */
class HookFailure extends Error {
  readonly next: string;

  constructor(message: string, next: string = ERROR_NEXT) {
    super(message);
    this.next = next;
  }
}

function git(args: readonly string[], cwd: string, env: NodeJS.ProcessEnv) {
  const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  // @types/node types both as strings, but they are null when git could not be spawned.
  const streams: { stdout: string | null; stderr: string | null } = result;
  const err = result.error?.message ?? streams.stderr ?? "";
  return { status: result.status, out: (streams.stdout ?? "").trim(), err: err.trim() };
}

/** The top level of the git work tree at `cwd`. */
function workTree(cwd: string, env: NodeJS.ProcessEnv): string {
  const top = git(["rev-parse", "--show-toplevel"], cwd, env);
  if (top.status === 0 && top.out !== "") return top.out;
  const cause = top.err.split("\n")[0] ?? "";
  throw new HookFailure(`hook stop: the working directory is not in a git work tree (${cause})`);
}

/** The checked-out branch, or null on a detached HEAD. */
function currentBranch(root: string, env: NodeJS.ProcessEnv): string | null {
  const head = git(["symbolic-ref", "--quiet", "--short", "HEAD"], root, env);
  if (head.status === 0) return head.out;
  // `--quiet`: exit 1 without a message means HEAD is detached, not a failure.
  if (head.status === 1 && head.err === "") return null;
  throw new HookFailure(`hook stop: \`git symbolic-ref HEAD\` failed: ${head.err}`);
}

/** The work tree's policy; a missing or invalid policy fails with its problems. */
function policyOf(root: string): Policy {
  const path = join(root, DEFAULT_POLICY_PATH);
  if (!existsSync(path)) {
    throw new HookFailure(`hook stop: ${DEFAULT_POLICY_PATH} is missing`, POLICY_NEXT);
  }
  const read = readPolicyFile(path);
  if ("policy" in read) return read.policy;
  const problems = read.problems.map((problem) => `  ${problem}`);
  throw new HookFailure(
    [`hook stop: ${DEFAULT_POLICY_PATH} cannot be used:`, ...problems].join("\n"),
    POLICY_NEXT,
  );
}

/**
 * What the hook takes from the gate config before the checks run: the steps after a red gate of
 * issue `issue` (the config's `stop.next`, `stop.handoff` and `stop.rounds`, else `ticketNext`,
 * `ticketHandoff` and the default rounds) and, with `stop.skip`, the checks the stop gate runs
 * (`only`: every check but those). The config is read as `gate run` reads it (`readGateConfig`,
 * from `root`, the directory the gate runs from); one it refuses has none of them here, and
 * `runGate` reports why.
 */
function ticketPlan(root: string, configPath: string, issue: number) {
  let config: GateConfig | undefined;
  try {
    config = readGateConfig(configPath, root);
  } catch (error) {
    if (!(error instanceof GateRefusal)) throw error;
  }
  const stop = config?.stop;
  const steps: Steps = {
    next: stopNext({ stop }, issue) ?? ticketNext(issue),
    handoff: (round) => stopHandoff({ stop }, issue, round) ?? ticketHandoff(issue, round),
    rounds: stopRounds({ stop }),
  };
  const skip = stop?.skip;
  if (config === undefined || skip === undefined) return { steps };
  return { steps, only: config.checks.map(({ id }) => id).filter((id) => !skip.includes(id)) };
}

/**
 * Runs `gate run --changed` over the checks of `ticketPlan` and reads its result: green, cut off
 * by the budget with nothing that finished red (`unfinished`), or red; a gate refusal is a red
 * report. The steps come from the config as it was before the checks ran.
 */
async function gateOutcome(
  root: string,
  issue: number,
  options: StopHookOptions,
  runner: GateRunner,
): Promise<Outcome> {
  const config = options.config ?? GATE_CONFIG_PATH;
  const { steps, only } = ticketPlan(root, config, issue);
  const selected = {
    ...(options.base === undefined ? {} : { base: options.base }),
    ...(only === undefined ? {} : { only }),
  };
  const env = options.env ?? process.env;
  try {
    const gate = await runner(config, { cwd: root, env, changed: true, ...selected });
    if (gate.green) return { kind: "green" };
    if (gate.outOfBudget !== undefined) return { kind: "unfinished", checks: gate.outOfBudget };
    return { kind: "red", report: gate.report, steps, red: gate.red };
  } catch (error) {
    if (!(error instanceof GateRefusal)) throw error;
    return { kind: "red", report: error.message, steps, red: [] };
  }
}

/**
 * Whether session `session` changed nothing in the work tree at `root` since it started: the
 * record `aletha hook start` wrote for it (`sessionStartPath`) is there and valid for that id, and
 * the work tree's fingerprint equals the recorded one (docs/architecture/session-start.md). No
 * session id, no record, an invalid one, any difference, and any failure (git, a file that cannot
 * be read) answer false: the session is gated.
 */
function untouched(root: string, session: string | undefined, env: NodeJS.ProcessEnv): boolean {
  if (session === undefined) return false;
  try {
    const text = readFileSync(join(root, sessionStartPath(session, sha256)), "utf8");
    const record = parseSessionStart(text, session);
    return record !== null && record.fingerprint === workTreeFingerprint(root, env);
  } catch {
    return false;
  }
}

/**
 * Gates a ticket branch (`branchPrefix` + `<N>-…`) without a `blocked-<N>` marker
 * (`gateOutcome`) unless the stop's session `session` left the work tree untouched; any other
 * branch passes. `ticket`: the checked-out ticket, where its token usage goes (`recordUsage`) and
 * whose rounds file a judged stop adds to (`recordRound`), null off a ticket branch and for an
 * untouched session, which did not work on the ticket. The fingerprint is taken before anything
 * is recorded: the usage and rounds files are in the work tree.
 */
async function judge(
  root: string,
  options: StopHookOptions,
  runner: GateRunner,
  session: string | undefined,
) {
  const env = options.env ?? process.env;
  const policy = policyOf(root);
  const branch = currentBranch(root, env);
  const issue = branch === null ? null : issueFromBranch(branch, policy.branchPrefix);
  if (issue === null) return { outcome: { kind: "pass" } as const, ticket: null };
  const ticket: UsageTicket = { issue, local: policy.usage === "local" };
  if (existsSync(join(root, blockedMarkerPath(issue)))) {
    return { outcome: { kind: "pass" } as const, ticket };
  }
  if (untouched(root, session, env)) {
    return { outcome: { kind: "untouched", issue } as const, ticket: null };
  }
  // Without `--base` the run measures from the policy's `base`, read here with the branch prefix.
  const base = options.base ?? policy.base;
  const gated = base === undefined ? options : { ...options, base };
  return { outcome: await gateOutcome(root, issue, gated, runner), ticket };
}

/** Any failure as a red outcome: an expected one with its message, anything else as internal. */
function failed(error: unknown): Outcome {
  if (error instanceof HookFailure) {
    return { kind: "red", report: error.message, steps: failureSteps(error.next), red: [] };
  }
  const message = error instanceof Error ? error.message : String(error);
  const report = `hook stop: internal error: ${message}`;
  return { kind: "red", report, steps: failureSteps(ERROR_NEXT), red: [] };
}

/**
 * The work tree (the cwd when there is none, for the state file), the outcome of the stop of
 * session `session`, and the ticket whose usage and round it records (null after a failure).
 */
async function locate(
  options: StopHookOptions,
  runner: GateRunner,
  session: string | undefined,
): Promise<{ root: string; outcome: Outcome; ticket: UsageTicket | null }> {
  let root = options.cwd ?? process.cwd();
  try {
    root = workTree(root, options.env ?? process.env);
    return { root, ...(await judge(root, options, runner, session)) };
  } catch (error) {
    return { root, outcome: failed(error), ticket: null };
  }
}

/** The reason of a block: the capped report, a blank line, then the round's step. */
function reasonOf(report: string, steps: Steps, saved: StopDecision["next"]): string {
  const step = saved?.handoff === true ? steps.handoff(saved.blocks) : steps.next;
  return `${capReport(report)}\n\n${step}`;
}

/**
 * The verdict after the loop guard. When the state cannot be saved, nothing counts the blocks:
 * only a stop the harness marks fresh is held (with the write error), any other is allowed with
 * the error on stderr, so the session is never trapped: the one release without a hand-over round.
 */
function verdictOf(
  outcome: Outcome,
  decision: StopDecision,
  unsaved: string | null,
  stop: StopInput,
): { verdict: StopVerdict; stderr: string } {
  if (!decision.block || outcome.kind !== "red") {
    return { verdict: { block: false }, stderr: unsaved === null ? "" : `hook stop: ${unsaved}\n` };
  }
  const reason = reasonOf(outcome.report, outcome.steps, decision.next);
  if (unsaved === null) return { verdict: { block: true, reason }, stderr: "" };
  if (stop.active === false) {
    const note = `The stop hook holds only this fresh stop: ${unsaved}.`;
    return { verdict: { block: true, reason: `${reason}\n\n${note}` }, stderr: "" };
  }
  const stderr = `hook stop: the gate is red, but ${unsaved}, so the session may stop\n`;
  return { verdict: { block: false }, stderr };
}

/**
 * A stop the user aborted ends the loop: the guard's state is removed without running the gate, so
 * the next turn's first red stop is blocked whether or not the harness resets its own counter.
 * Outside a git work tree the state lives under the working directory, as in `locate`. Returns the
 * note for stderr when the state cannot be removed.
 */
function endLoop(options: StopHookOptions): string {
  let root = options.cwd ?? process.cwd();
  try {
    root = workTree(root, options.env ?? process.env);
  } catch {
    // Not in a git work tree: the state, if any, is under the working directory.
  }
  const unsaved = saveStopState(root, null);
  return unsaved === null ? "" : `hook stop: ${unsaved}\n`;
}

/**
 * The stderr note of an outcome the loop guard never sees, which allows the stop: none for a
 * session that is not gated, one for a session that changed nothing, `unfinishedNote` for a gate
 * the budget cut off with nothing that finished red; null for green and red, which go through the
 * guard.
 */
function unguardedNote(outcome: Outcome): string | null {
  if (outcome.kind === "pass") return "";
  if (outcome.kind === "untouched") {
    return (
      "hook stop: this session changed nothing in the work tree since it started, so the gate of " +
      `#${String(outcome.issue)} is left to the session working on it; the stop goes through.\n`
    );
  }
  if (outcome.kind === "unfinished") return unfinishedNote(outcome.checks);
  return null;
}

/**
 * `aletha hook stop`: reads the harness's stop JSON, gates a ticket branch, runs the loop guard
 * and returns the harness's stdout and a note for stderr. A stop the user aborted is allowed before
 * anything is judged and clears the guard's state. A session whose work tree is unchanged since
 * its recorded start (`aletha hook start`) is allowed with a note: the gate does not run, the
 * guard's state (maybe the working session's) is left alone and no usage is recorded. A gate the
 * budget cut off before any check that finished was red is no verdict on the change: the stop is
 * allowed with a note naming the checks that did not finish, and the guard's state stays as it was
 * (no round counted, none cleared). On a ticket branch the session's token usage is appended to
 * the ticket's usage file too (`recordUsage`, #635), whatever the verdict, and a stop the gate
 * judged green or red adds its line to the ticket's rounds file after the guard's state is saved
 * (`recordRound`, #865). Never rejects: any failure becomes a red report that the loop guard
 * releases after its hand-over round, like a red gate.
 */
export async function stopHook(
  options: StopHookOptions,
  runner: GateRunner = runGate,
): Promise<StopHookOutput> {
  const codec = CODECS[options.harness];
  const stop = codec.parse(options.stdin);
  if (stop.aborted === true) {
    return { stdout: codec.render({ block: false }), stderr: endLoop(options) };
  }
  const { root, outcome, ticket } = await locate(options, runner, stop.session);
  const cwd = options.cwd ?? process.cwd();
  const usage = ticket === null ? "" : recordUsage({ ...options, cwd, root, ticket });
  const note = unguardedNote(outcome);
  if (note !== null) return { stdout: codec.render({ block: false }), stderr: `${usage}${note}` };
  const red = outcome.kind === "red";
  const hash = red ? sha256(normalizeReport(outcome.report)) : "";
  const rounds = red ? outcome.steps.rounds : DEFAULT_STOP_ROUNDS;
  const decision = guardStop(stop, { green: !red, hash }, readStopState(root), rounds);
  const unsaved = saveStopState(root, decision.next);
  const { verdict, stderr } = verdictOf(outcome, decision, unsaved, stop);
  const round =
    ticket === null
      ? ""
      : recordRound({
          root,
          issue: ticket.issue,
          session: stop.session,
          red: red ? outcome.red : null,
          decision,
          verdict,
        });
  return { stdout: codec.render(verdict), stderr: `${usage}${stderr}${round}` };
}
