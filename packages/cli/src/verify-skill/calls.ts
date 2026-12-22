import { stripVTControlCharacters } from "node:util";
import {
  VERIFY_DOCTOR_STEP,
  VERIFY_SESSION_DRIVERS,
  maskHttpArgs,
  parseVerifyCall,
  printedArtifacts,
  verifyCommandLine,
  verifyExpectProblems,
  verifyOneLine,
} from "@aletha/core";
import type { EvidenceArtifact, VerifyCall } from "@aletha/core";
import { killGroup } from "../process/index.ts";
import type { HostReply } from "./host.ts";
import { startGroup } from "./process.ts";
import { record } from "./scope.ts";
import type { CallScope, RunState } from "./scope.ts";
import { startCall, stopCall } from "./start.ts";

/** A command printing more than this is stopped: no transcript could hold it. */
const MAX_OUTPUT_CHARS = 64 * 1024 * 1024;

/** A command's result: exit code, signal, output in arrival order, and why it did not run. */
interface CommandResult {
  readonly code: number | null;
  readonly signal: string | null;
  readonly out: string;
  readonly error: string | null;
}

/** Runs `command` in the app's root in its own process group, until it ends or the budget. */
export async function runCommand(
  scope: CallScope,
  command: string,
  args: readonly string[],
): Promise<CommandResult> {
  const { child, ended } = startGroup(
    command,
    args,
    { cwd: scope.root, env: scope.env, stdio: ["ignore", "pipe", "pipe"] },
    scope,
  );
  let out = "";
  const cap = { overflow: false };
  const collect = (chunk: string): void => {
    if (cap.overflow) return;
    out += chunk;
    if (out.length <= MAX_OUTPUT_CHARS) return;
    cap.overflow = true;
    out = "";
    killGroup(child?.pid);
  };
  child?.stdout?.setEncoding("utf8").on("data", collect);
  child?.stderr?.setEncoding("utf8").on("data", collect);
  const exit = await ended;
  const error = cap.overflow
    ? `printed more than ${String(MAX_OUTPUT_CHARS / 1024 / 1024)} MiB`
    : exit.error;
  return { code: exit.code, signal: exit.signal, out, error };
}

/** How a command ended, as the transcript's last line. */
export function ending(result: CommandResult): string {
  if (result.error !== null) return `not run to its end: ${result.error}`;
  if (result.code === null) return `killed by ${String(result.signal)}`;
  return `exit ${String(result.code)}`;
}

/**
 * Before a `ctx.aletha` call runs a driver that keeps a session: the session is closed at the
 * run's end, and the process record names the driver from now on, so `aletha verify cleanup`
 * closes it after a killed run. The cookies and values such a run left in the HTTP session go
 * first; the others do that themselves when they start.
 */
async function beforeDrive(scope: CallScope, step: string, args: readonly string[]): Promise<void> {
  const driver = VERIFY_SESSION_DRIVERS.find((name) => args[0] === "drive" && args[1] === name);
  if (driver === undefined || scope.state.drivers.has(driver)) return;
  scope.state.drivers.add(driver);
  const problem = scope.dirs.useSession(driver);
  if (problem !== null) record(scope.state, step, problem);
  const session = scope.dirs.usedSession();
  if (driver !== "http" || session === null) return;
  const close = ["drive", "http", "close", "--session", session.name];
  await runCommand(scope, scope.cli.node, [scope.cli.script, ...close]);
}

/**
 * The kind of file a `drive web` or `drive mobile` action prints when `args` are one that writes it: `screenshot`,
 * `video stop`, `trace stop`; else null. Every other action (`snapshot`, `console` and `eval`
 * print page text) stays out, so a page cannot name an artifact.
 */
function mediaKind(args: readonly string[]): EvidenceArtifact["kind"] | null {
  if (args[0] !== "drive" || !["web", "mobile"].includes(args[1] ?? "")) return null;
  if (args[2] === "screenshot") return "screenshot";
  if (args[3] !== "stop") return null;
  return args[2] === "video" || args[2] === "trace" ? args[2] : null;
}

/** A `ctx.aletha` or `ctx.run` call. */
type CommandCall = Extract<VerifyCall, { kind: "aletha" | "run" }>;

/**
 * Keeps the `artifact:` line of a `ctx.aletha` media call that exited 0, each path once. A call
 * prints exactly one, of its own kind; output with another count or kind is no artifact line of
 * `drive web` (a path with a line break in it), so none of it is kept.
 */
function collectArtifacts(state: RunState, call: CommandCall, result: CommandResult): void {
  const kind = call.kind === "aletha" ? mediaKind(call.args) : null;
  if (kind === null || result.error !== null || result.code !== 0) return;
  const printed = printedArtifacts(result.out, stripVTControlCharacters);
  const [artifact] = printed;
  if (printed.length !== 1 || artifact?.kind !== kind) return;
  if (!state.artifacts.some(({ path }) => path === artifact.path)) state.artifacts.push(artifact);
}

/** `ctx.aletha` and `ctx.run`: runs, prints the transcript block, checks `expect`. */
async function commandCall(
  scope: CallScope,
  step: string,
  call: CommandCall,
): Promise<Omit<HostReply, "type" | "id">> {
  const isAletha = call.kind === "aletha";
  const shown = isAletha ? "aletha" : call.command;
  if (isAletha) await beforeDrive(scope, step, call.args);
  const line = verifyCommandLine(shown, isAletha ? maskHttpArgs(call.args) : call.args);
  const expect = call.expect ?? {};
  const label = verifyOneLine(expect.label ?? line);
  const result = isAletha
    ? await runCommand(scope, scope.cli.node, [scope.cli.script, ...call.args])
    : await runCommand(scope, call.command, call.args);
  collectArtifacts(scope.state, call, result);
  scope.output.block(label, line, result.out, ending(result));
  const problems =
    result.error === null
      ? verifyExpectProblems(result, expect)
      : [`${shown} did not run to its end: ${result.error}`];
  if (problems.length > 0) {
    return { ok: false, message: record(scope.state, step, `${label}: ${problems.join("; ")}`) };
  }
  return { ok: true, value: { code: result.code, out: result.out } };
}

/**
 * Executes one forwarded `ctx` call and returns the reply. Every failure (a malformed call,
 * `ctx.fail`, a command whose `expect` does not hold, a process that does not get ready) is
 * recorded here, in the current step, before the skill hears of it: catching the error in the
 * skill does not undo it.
 */
export async function answerCall(
  scope: CallScope,
  raw: unknown,
): Promise<Omit<HostReply, "type" | "id">> {
  const step = scope.state.current ?? VERIFY_DOCTOR_STEP;
  const parsed = parseVerifyCall(raw);
  if (!parsed.ok) return { ok: false, message: record(scope.state, step, parsed.message) };
  const { call } = parsed;
  switch (call.kind) {
    case "fail":
      return { ok: false, message: record(scope.state, step, call.message) };
    case "tempDir":
      return { ok: true, value: scope.dirs.make() };
    case "aletha":
    case "run":
      return commandCall(scope, step, call);
    case "start":
      return startCall(scope, step, call);
    case "stop":
      return stopCall(scope, step, call.id);
  }
}
