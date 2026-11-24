import { resolve } from "node:path";
import {
  VERIFY_START_TIMEOUT_SECONDS,
  VERIFY_STOP_GRACE_SECONDS,
  verifyCommandLine,
  verifyOneLine,
} from "@trellis/core";
import type { VerifyCall } from "@trellis/core";
import type { HostReply } from "./host.ts";
import { killGroup, settlesBefore, superviseGroup } from "./process.ts";
import type { GroupExit, Supervised } from "./process.ts";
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
  ready: boolean;
  stopping: Promise<StopResult> | null;
}

/** How a stop went: the exit, whether SIGKILL was needed, whether the pipes were still held. */
interface StopResult {
  readonly end: GroupExit;
  readonly escalated: boolean;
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

/**
 * Stops the group: SIGTERM, SIGKILL when the leader still runs after the grace, then waits for
 * the pipes, closing them from this side when a process outside the group still holds them after
 * another grace. Never signals a leader whose exit was seen: its PID may be another's by then.
 */
async function stopGroup(scope: CallScope, started: Started): Promise<StopResult> {
  const { group } = started;
  const pid = group.child?.pid;
  if (!group.hasExited()) killGroup(pid, "SIGTERM");
  const termed = await settlesBefore(group.exited, scope.clock.after(GRACE_MS));
  if (!termed && !group.hasExited()) killGroup(pid);
  await group.exited;
  const closed = await settlesBefore(group.ended, scope.clock.after(GRACE_MS));
  if (!closed) {
    group.child?.stdout?.destroy();
    group.child?.stderr?.destroy();
  }
  const end = await group.ended;
  started.lines.flush();
  return { end, escalated: !termed, held: !closed };
}

/** The ending line of a stop block. */
function stopText(result: StopResult): string {
  const grace = String(VERIFY_STOP_GRACE_SECONDS);
  const ended = result.escalated
    ? `${exitText(result.end)}: still running ${grace} s after SIGTERM`
    : exitText(result.end);
  if (!result.held) return ended;
  return `${ended}; a process that left its process group still holds its output and runs on: trellis cannot stop it`;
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
function spawnStarted(scope: CallScope, call: StartCall, timeoutSeconds: number): Started {
  const group = superviseGroup(
    call.command,
    call.args,
    {
      cwd: resolve(scope.root, call.cwd ?? "."),
      env: { ...scope.env, ...call.env },
      stdio: ["ignore", "pipe", "pipe"],
    },
    scope,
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
    timeoutSeconds,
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

/** `ctx.start`: spawns, waits for the ready line, and replies with the match or the failure. */
export async function startCall(scope: CallScope, step: string, call: StartCall): Promise<Reply> {
  const ready = readyPattern(call.ready);
  if (typeof ready === "string") {
    return { ok: false, message: record(scope.state, step, `ctx.start: ready: ${ready}`) };
  }
  const seconds = call.timeout ?? VERIFY_START_TIMEOUT_SECONDS;
  const timeout = scope.clock.after(seconds * 1000);
  const started = spawnStarted(scope, call, seconds);
  const outcome = await waitReady(scope, started, ready, timeout);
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
