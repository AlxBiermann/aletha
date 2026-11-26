import { statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import {
  VERIFY_START_TIMEOUT_SECONDS,
  VERIFY_STOP_GRACE_SECONDS,
  verifyCommandLine,
  verifyOneLine,
} from "@aletha/core";
import type { VerifyCall } from "@aletha/core";
import { killGroup } from "../process/index.ts";
import type { GroupExit, Supervised } from "../process/index.ts";
import type { HostReply } from "./host.ts";
import { settlesBefore, startGroup } from "./process.ts";
import { processTable } from "./ps.ts";
import { record } from "./scope.ts";
import type { CallScope } from "./scope.ts";

/**
 * `ctx.start(command, args, { cwd, env, ready, timeout })`: a process the run starts and owns. It
 * leads a process group of its own, registered (and named in the run's process record) before
 * the call returns; the runner waits for a line of its output to match `ready`, never for a
 * guessed time, and stops the whole group at `stop()` or at the run's end: SIGTERM, then SIGKILL
 * after `VERIFY_STOP_GRACE_SECONDS`, both waits on the run's clock.
 */

type StartCall = Extract<VerifyCall, { kind: "start" }>;
type Reply = Omit<HostReply, "type" | "id">;

/** Lines of output a start that failed shows, and a stop shows of what came after ready. */
const TAIL_LINES = 20;
/** Lines kept of the output until ready, the `output` `ctx.start` resolves with. */
const MAX_READY_LINES = 1000;
const GRACE_MS = VERIFY_STOP_GRACE_SECONDS * 1000;

/** The output of a started process line by line, both pipes; until ready, then a tail. */
class Lines {
  readonly before: string[] = [];
  readonly after: string[] = [];
  readonly #partial = { stdout: "", stderr: "" };
  #ready = false;
  #listener: ((line: string) => void) | null = null;

  push(stream: "stdout" | "stderr", text: string): void {
    const lines = (this.#partial[stream] + text).split("\n");
    this.#partial[stream] = lines.pop() ?? "";
    for (const line of lines) this.#add(line.replace(/\r$/, ""));
  }

  /** Ends the partial lines once the pipes are closed. */
  flush(): void {
    for (const stream of ["stdout", "stderr"] as const) {
      const rest = this.#partial[stream];
      this.#partial[stream] = "";
      if (rest !== "") this.#add(rest);
    }
  }

  listen(listener: ((line: string) => void) | null): void {
    this.#listener = listener;
  }

  markReady(): void {
    this.#ready = true;
  }

  #add(line: string): void {
    const into = this.#ready ? this.after : this.before;
    into.push(line);
    if (into.length > (this.#ready ? TAIL_LINES : MAX_READY_LINES)) into.shift();
    this.#listener?.(line);
  }
}

/** A process `ctx.start` started. */
interface Started {
  readonly id: number;
  /** `<command>` on one line, as messages name it. */
  readonly name: string;
  /** The transcript's command line. */
  readonly line: string;
  readonly group: Supervised;
  readonly lines: Lines;
  /** Seconds it may take to print its ready line. */
  readonly timeoutSeconds: number;
  /** Set once a stop began: the group then keeps its grace when the leader exits first. */
  readonly hold: { active: boolean };
  ready: boolean;
  stopping: Promise<StopResult> | null;
}

/**
 * How a stop went: the exit; what SIGKILL had to end once the grace was over (the leader, or the
 * rest of its group after the leader had exited), if anything; whether the pipes were still held.
 */
interface StopResult {
  readonly end: GroupExit;
  readonly killed: "leader" | "group" | null;
  readonly held: boolean;
}

/** How the wait for the ready line can end without it. */
type NotReady = "exited" | "timeout" | "budget" | "stopped";

type Outcome = { kind: "ready"; match: RegExpExecArray } | { kind: NotReady };

/** How a process ended, as a transcript's last line. */
function exitText(end: GroupExit): string {
  if (end.error !== null) return `not started: ${end.error}`;
  return end.code === null ? `killed by ${String(end.signal)}` : `exit ${String(end.code)}`;
}

/** `ready` as a RegExp without the stateful `g` and `y` flags, or why it is none. */
function readyPattern(ready: StartCall["ready"]): RegExp | string {
  try {
    return new RegExp(ready.source, ready.flags.replace(/[gy]/g, ""));
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Resolves once `signal` aborts. */
function aborted(signal: AbortSignal): Promise<void> {
  return new Promise<void>((done) => {
    if (signal.aborted) done();
    else
      signal.addEventListener(
        "abort",
        () => {
          done();
        },
        { once: true },
      );
  });
}

/**
 * Which processes of the group `pgid` still run, zombies aside (Linux counts an unreaped zombie
 * in `kill(-pgid, 0)`, macOS does not): its leader, and any other member. Without `ps`, the
 * signal-0 probe stands in for both.
 */
function liveMembers(pgid: number | undefined): { leader: boolean; others: boolean } {
  if (pgid === undefined) return { leader: false, others: false };
  const table = processTable();
  if (table === null) {
    const probed = killGroup(pgid, 0);
    return { leader: probed, others: probed };
  }
  const live = [...table.values()].filter((entry) => entry.pgid === pgid && !entry.zombie);
  return {
    leader: live.some((entry) => entry.pid === pgid),
    others: live.some((entry) => entry.pid !== pgid),
  };
}

/** Whether anything of the group `pgid` still runs. */
function groupRuns(pgid: number | undefined): boolean {
  const live = liveMembers(pgid);
  return live.leader || live.others;
}

/**
 * SIGKILL to whatever of the group still runs once the grace is over; a group with nothing
 * running is not signalled. Returns what it ended: the leader, or only the rest of its group.
 */
async function killWhatIsLeft(group: Supervised): Promise<StopResult["killed"]> {
  const pid = group.child?.pid;
  const left = liveMembers(pid);
  if ((!left.leader && !left.others) || !killGroup(pid)) return null;
  const exit = await group.exited;
  if (exit.signal === "SIGKILL") return "leader";
  return left.others ? "group" : null;
}

/**
 * SIGTERM to the whole group (unless the budget killed it already), then the grace: it ends early
 * only when the group has ended (pipes closed) and no process of it runs any more. Whatever still
 * runs after the grace gets SIGKILL (`killWhatIsLeft`), also members that outlived a leader which
 * exited at SIGTERM. Returns what SIGKILL ended, and whether the stop was graceful.
 */
async function graceOver(
  scope: CallScope,
  started: Started,
): Promise<{ killed: StopResult["killed"]; graceful: boolean }> {
  const { group } = started;
  const grace = scope.clock.after(GRACE_MS);
  if (!group.hasExited() && !scope.budget.aborted) killGroup(group.child?.pid, "SIGTERM");
  const ended = await settlesBefore(group.ended, grace);
  if (ended && !groupRuns(group.child?.pid)) return { killed: null, graceful: true };
  await aborted(grace);
  return { killed: await killWhatIsLeft(group), graceful: false };
}

/**
 * Stops the group (`graceOver`), then waits for the pipes, closing them from this side when a
 * process outside the group still holds them after another grace.
 */
async function stopGroup(scope: CallScope, started: Started): Promise<StopResult> {
  const { group } = started;
  started.hold.active = true;
  const { killed, graceful } = await graceOver(scope, started);
  await group.exited;
  const closed = graceful || (await settlesBefore(group.ended, scope.clock.after(GRACE_MS)));
  if (!closed) {
    group.child?.stdout?.destroy();
    group.child?.stderr?.destroy();
  }
  const end = await group.ended;
  started.lines.flush();
  return { end, killed, held: !closed };
}

/** The ending line of a stop block. */
function stopText(result: StopResult): string {
  const after = `still running ${String(VERIFY_STOP_GRACE_SECONDS)} s after SIGTERM`;
  const texts = {
    leader: `${exitText(result.end)}: ${after}`,
    group: `${exitText(result.end)}; the rest of its process group was ${after} and was killed`,
  };
  const ended = result.killed === null ? exitText(result.end) : texts[result.killed];
  if (!result.held) return ended;
  return `${ended}; a process that left its process group still holds its output and runs on: aletha cannot stop it`;
}

/** Stops `started` once; a ready process gets a transcript block `## stop <command>`. */
function stop(scope: CallScope, started: Started): Promise<StopResult> {
  started.stopping ??= stopGroup(scope, started).then((result) => {
    if (started.ready) {
      const output = started.lines.after.join("\n");
      scope.output.block(`stop ${started.name}`, started.line, output, stopText(result));
    }
    return result;
  });
  return started.stopping;
}

/** Spawns the process in its own group with its output collected; registered at once. */
function spawnStarted(
  scope: CallScope,
  call: StartCall,
  where: { cwd: string; timeoutSeconds: number },
): Started {
  const hold = { active: false };
  const group = startGroup(
    call.command,
    call.args,
    { cwd: where.cwd, env: { ...scope.env, ...call.env }, stdio: ["ignore", "pipe", "pipe"] },
    { ...scope, keepGroup: () => hold.active },
  );
  const lines = new Lines();
  group.child?.stdout?.setEncoding("utf8").on("data", (text: string) => {
    lines.push("stdout", text);
  });
  group.child?.stderr?.setEncoding("utf8").on("data", (text: string) => {
    lines.push("stderr", text);
  });
  const started: Started = {
    id: scope.resources.stoppers.size + 1,
    name: verifyOneLine(call.command),
    line: verifyCommandLine(call.command, call.args),
    group,
    lines,
    timeoutSeconds: where.timeoutSeconds,
    hold,
    ready: false,
    stopping: null,
  };
  scope.resources.stoppers.set(started.id, () => stop(scope, started).then(() => undefined));
  return started;
}

/**
 * Waits for the first of: a line matching `ready`, the end of the process (pipes closed), the
 * start's timeout on the run's clock, the run's budget. A process being stopped meanwhile ends
 * the wait as `stopped`.
 */
function waitReady(
  scope: CallScope,
  started: Started,
  ready: RegExp,
  timeout: AbortSignal,
): Promise<Outcome> {
  return new Promise<Outcome>((resolveOutcome) => {
    const finish = (outcome: Outcome): void => {
      started.lines.listen(null);
      timeout.removeEventListener("abort", onTimeout);
      scope.budget.removeEventListener("abort", onBudget);
      resolveOutcome(outcome);
    };
    const onTimeout = (): void => {
      finish({ kind: "timeout" });
    };
    const onBudget = (): void => {
      finish({ kind: "budget" });
    };
    started.lines.listen((line) => {
      const match = ready.exec(line);
      if (match !== null) finish({ kind: "ready", match });
    });
    timeout.addEventListener("abort", onTimeout, { once: true });
    scope.budget.addEventListener("abort", onBudget, { once: true });
    void started.group.ended.then(() => {
      finish({ kind: started.stopping === null ? "exited" : "stopped" });
    });
    if (scope.budget.aborted) onBudget();
    else if (timeout.aborted) onTimeout();
  });
}

/**
 * The reply for a process that got ready: the match and output, and its transcript block, printed
 * before the run's next output so the URL `launch` resolves to shows as `<url>` there too.
 */
function readyReply(scope: CallScope, started: Started, match: RegExpExecArray): Reply {
  started.ready = true;
  started.lines.markReady();
  const output = started.lines.before.join("\n");
  scope.output.defer(() => {
    scope.output.block(`start ${started.name}`, started.line, output, "ready");
  });
  const value = { id: started.id, match: [...match], groups: match.groups ?? null, output };
  return { ok: true, value };
}

/** Why a process that ended before it was ready failed, naming the command. */
function endedMessage(name: string, end: GroupExit): string {
  if (end.error !== null) return `${name} could not be started: ${end.error}`;
  if (end.code === null) return `${name} was killed by ${String(end.signal)} before it was ready`;
  return `${name} exited ${String(end.code)} before it was ready`;
}

/** Why a start that did not get ready failed; `recorded` when the verdict learns it only here. */
function notReadyReason(
  started: Started,
  outcome: NotReady,
  end: GroupExit,
): { reason: string; recorded: boolean } {
  switch (outcome) {
    case "exited":
      return { reason: endedMessage(started.name, end), recorded: true };
    case "timeout": {
      const seconds = String(started.timeoutSeconds);
      return { reason: `${started.name} not ready after ${seconds} s`, recorded: true };
    }
    case "budget":
      return { reason: "stopped: the run's time ran out", recorded: false };
    case "stopped":
      return { reason: "stopped before it was ready: the run ended", recorded: false };
  }
}

/**
 * The reply for a process that did not get ready: stopped unless it ended by itself, its
 * transcript block with the last lines of its output, and a failure recorded unless the run's
 * budget or the run's end stopped it, which the verdict reports itself.
 */
async function failedReply(
  scope: CallScope,
  step: string,
  started: Started,
  outcome: NotReady,
): Promise<Reply> {
  const { end } = await stop(scope, started);
  const output = started.lines.before.slice(-TAIL_LINES).join("\n");
  const { reason, recorded } = notReadyReason(started, outcome, end);
  const ending = outcome === "exited" ? exitText(end) : `${reason}; ${exitText(end)}`;
  scope.output.block(`start ${started.name}`, started.line, output, ending);
  return { ok: false, message: recorded ? record(scope.state, step, reason) : reason };
}

/**
 * The call's `ready` as a RegExp and its working folder, or why the call is refused: a `ready`
 * that does not compile, a `cwd` outside the app's root or not a folder there.
 */
function checked(root: string, call: StartCall): { ready: RegExp; cwd: string } | string {
  const ready = readyPattern(call.ready);
  if (typeof ready === "string") return `ctx.start: ready: ${ready}`;
  const cwd = resolve(root, call.cwd ?? ".");
  const inRoot = relative(root, cwd);
  if (inRoot === ".." || inRoot.startsWith(`..${sep}`) || isAbsolute(inRoot)) {
    return `ctx.start: cwd: ${String(call.cwd)} is outside the app's root`;
  }
  if (statSync(cwd, { throwIfNoEntry: false })?.isDirectory() !== true) {
    return `ctx.start: cwd: ${String(call.cwd)} is no folder in the app's root`;
  }
  return { ready, cwd };
}

/** `ctx.start`: spawns, waits for the ready line, and replies with the match or the failure. */
export async function startCall(scope: CallScope, step: string, call: StartCall): Promise<Reply> {
  const valid = checked(scope.root, call);
  if (typeof valid === "string") return { ok: false, message: record(scope.state, step, valid) };
  const timeoutSeconds = call.timeout ?? VERIFY_START_TIMEOUT_SECONDS;
  const timeout = scope.clock.after(timeoutSeconds * 1000);
  const started = spawnStarted(scope, call, { cwd: valid.cwd, timeoutSeconds });
  const outcome = await waitReady(scope, started, valid.ready, timeout);
  if (outcome.kind === "ready") return readyReply(scope, started, outcome.match);
  return failedReply(scope, step, started, outcome.kind);
}

/** `stop()` of a `ctx.start` result: stops that process; resolves once its group is gone. */
export async function stopCall(scope: CallScope, step: string, id: number): Promise<Reply> {
  const stopper = scope.resources.stoppers.get(id);
  if (stopper === undefined) {
    const message = `stop() of ctx.start: no process was started as ${String(id)}`;
    return { ok: false, message: record(scope.state, step, message) };
  }
  await stopper();
  return { ok: true, value: null };
}
