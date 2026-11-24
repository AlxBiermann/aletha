import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  VERIFY_DOCTOR_STEP,
  parseVerifyCall,
  verifyCommandLine,
  verifyExpectProblems,
  verifyOneLine,
  verifyShowUrl,
} from "@trellis/core";
import type { VerifyCall, VerifyRunFailure } from "@trellis/core";
import type { HostReply } from "./host.ts";
import type { RunOutput } from "./output.ts";
import { killGroup, superviseGroup } from "./process.ts";
import type { RunResources } from "./process.ts";

/** The CLI that runs the runner: `node` with its entry script, also for `ctx.trellis`. */
export interface TrellisCli {
  readonly node: string;
  readonly script: string;
}

/** What the runner observed so far; the verdict is computed from it alone. */
export interface RunState {
  readonly steps: readonly string[];
  readonly resolved: string[];
  readonly failures: VerifyRunFailure[];
  current: string | null;
  done: boolean;
  /** The URL `launch` resolved to, shown as `<url>`. */
  url: string | null;
  /** A `ctx.trellis` call ran `drive web`: the session is closed at the end. */
  usedDriveWeb: boolean;
}

/** Everything a call needs: where and how commands run, what to record into, where to print. */
export interface CallScope {
  readonly cli: TrellisCli;
  readonly root: string;
  readonly env: NodeJS.ProcessEnv;
  readonly state: RunState;
  readonly resources: RunResources;
  readonly budget: AbortSignal;
  readonly output: RunOutput;
}

/** The prefix of every temp dir of a run; `drive.mjs cleanup` and #369 find them by it. */
export const TEMP_PREFIX = "trellis-verify-";
/** File in each temp dir holding the PID of the process that owns it (as in `drive.mjs`). */
export const OWNER_MARKER = ".trellis-verify-pid";
/** A command printing more than this is stopped: no transcript could hold it. */
const MAX_OUTPUT_CHARS = 64 * 1024 * 1024;

/** Records a failure in `step`, on one line and with the launched URL shown as `<url>`. */
export function record(state: RunState, step: string, message: string): string {
  const shown = verifyShowUrl(verifyOneLine(message), state.url);
  state.failures.push({ step, message: shown });
  return shown;
}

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
  const { child, ended } = superviseGroup(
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

/** `ctx.trellis` and `ctx.run`: runs, prints the transcript block, checks `expect`. */
async function commandCall(
  scope: CallScope,
  step: string,
  call: Extract<VerifyCall, { kind: "trellis" | "run" }>,
): Promise<Omit<HostReply, "type" | "id">> {
  const isTrellis = call.kind === "trellis";
  const shown = isTrellis ? "trellis" : call.command;
  if (isTrellis && call.args[0] === "drive" && call.args[1] === "web") {
    scope.state.usedDriveWeb = true;
  }
  const line = verifyCommandLine(shown, call.args);
  const expect = call.expect ?? {};
  const label = verifyOneLine(expect.label ?? line);
  const result = isTrellis
    ? await runCommand(scope, scope.cli.node, [scope.cli.script, ...call.args])
    : await runCommand(scope, call.command, call.args);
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

/** Creates a `trellis-verify-*` temp dir with an owner marker; removed when the run ends. */
function tempDir(scope: CallScope): string {
  const dir = mkdtempSync(join(tmpdir(), TEMP_PREFIX));
  scope.resources.tempDirs.push(dir);
  writeFileSync(join(dir, OWNER_MARKER), String(process.pid));
  return dir;
}

/**
 * Executes one forwarded `ctx` call and returns the reply. Every failure (a malformed call,
 * `ctx.fail`, a command whose `expect` does not hold) is recorded here, in the current step,
 * before the skill hears of it: catching the error in the skill does not undo it.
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
      return { ok: true, value: tempDir(scope) };
    case "trellis":
    case "run":
      return commandCall(scope, step, call);
  }
}
