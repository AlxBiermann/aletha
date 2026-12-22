import { z } from "zod";

export * from "./verify-skill-run-processes.ts";

/**
 * The run contract between `aletha verify doctor|drive` (the runner, in the CLI's own process)
 * and the child process that imports a skill's `app.mjs` and drivers. The child reports which step
 * runs and forwards the skill's `ctx` calls; the runner executes the calls, checks their `expect`,
 * records every failure it sees, and alone decides the verdict (`verifyVerdict`).
 */

/** The first step of every run: import `app.mjs` and the drivers, check exports, `doctor(ctx)`. */
export const VERIFY_DOCTOR_STEP = "doctor";
export const VERIFY_LAUNCH_STEP = "launch";
export const VERIFY_STOP_STEP = "stop";
/** The step a run that ran out of its budget fails in. */
const VERIFY_TIMEOUT_STEP = "timeout";
/** Seconds `ctx.start` waits for its ready line unless the call names a `timeout`. */
export const VERIFY_START_TIMEOUT_SECONDS = 60;
/** Seconds a started process group gets between SIGTERM and SIGKILL when it is stopped. */
export const VERIFY_STOP_GRACE_SECONDS = 5;

/** The steps of a run in order: `doctor` alone, or for a drive also `launch`, the feature, `stop`. */
export function verifyRunSteps(feature: string | null): string[] {
  if (feature === null) return [VERIFY_DOCTOR_STEP];
  return [VERIFY_DOCTOR_STEP, VERIFY_LAUNCH_STEP, feature, VERIFY_STOP_STEP];
}

/** The `expect` of `ctx.aletha(args, expect)` and `ctx.run(command, args, expect)`. */
const verifyExpectSchema = z.strictObject({
  /** The transcript block's title; default the command line. */
  label: z.string().optional(),
  /** The exit code the command must end with; default 0. */
  exit: z.number().int().optional(),
  /** Texts the output must contain. */
  includes: z.array(z.string()).optional(),
  /** Texts the output must not contain. */
  excludes: z.array(z.string()).optional(),
});

export type VerifyExpect = z.infer<typeof verifyExpectSchema>;

/** A `ctx` call the child forwards to the runner. */
const verifyCallSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("aletha"),
    args: z.array(z.string()),
    expect: verifyExpectSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal("run"),
    command: z.string().min(1),
    args: z.array(z.string()),
    expect: verifyExpectSchema.optional(),
  }),
  z.strictObject({ kind: z.literal("fail"), message: z.string() }),
  z.strictObject({ kind: z.literal("tempDir") }),
  z.strictObject({
    kind: z.literal("start"),
    command: z.string().min(1),
    args: z.array(z.string()),
    /** Relative to the app's root; default the root. */
    cwd: z.string().optional(),
    /** Added to the run's environment. */
    env: z.record(z.string(), z.string()).optional(),
    /** The RegExp a line of the output must match, as its `source` and `flags`. */
    ready: z.strictObject(
      { source: z.string(), flags: z.string() },
      { error: "must be a RegExp, matched against each line of the output" },
    ),
    /** Seconds to wait for the ready line; default `VERIFY_START_TIMEOUT_SECONDS`. */
    timeout: z.number().positive().max(86400).optional(),
  }),
  z.strictObject({ kind: z.literal("stop"), id: z.number().int() }),
]);

export type VerifyCall = z.infer<typeof verifyCallSchema>;

/** A message from the child process to the runner. A `call` is parsed apart (`parseVerifyCall`). */
export const verifyChildMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("output"),
    stream: z.enum(["stdout", "stderr"]),
    text: z.string(),
  }),
  z.strictObject({ type: z.literal("begin"), step: z.string() }),
  z.strictObject({
    type: z.literal("end"),
    step: z.string(),
    /** Null when the step resolved; the error's message otherwise. */
    error: z.string().nullable(),
    /** The error came from `ctx.fail` or a failed `expect`: the runner recorded it already. */
    recorded: z.boolean(),
  }),
  /** Null for an app without an address, such as a command line. */
  z.strictObject({ type: z.literal("launched"), url: z.string().nullable() }),
  z.strictObject({ type: z.literal("call"), id: z.number().int(), call: z.unknown() }),
  z.strictObject({ type: z.literal("done") }),
]);

export type VerifyChildMessage = z.infer<typeof verifyChildMessageSchema>;

/** Which `ctx` function a call kind is, for messages. */
const CALL_NAMES: Readonly<Record<string, string>> = {
  aletha: "ctx.aletha",
  run: "ctx.run",
  fail: "ctx.fail",
  tempDir: "ctx.tempDir",
  start: "ctx.start",
  stop: "stop() of ctx.start",
};

/** A forwarded call, or the one-line reason it is malformed, naming the `ctx` function. */
export function parseVerifyCall(
  call: unknown,
): { ok: true; call: VerifyCall } | { ok: false; message: string } {
  const parsed = verifyCallSchema.safeParse(call);
  if (parsed.success) return { ok: true, call: parsed.data };
  const kind =
    typeof call === "object" && call !== null && "kind" in call ? String(call.kind) : "unknown";
  const name = CALL_NAMES[kind] ?? "a ctx call";
  const issue = parsed.error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? "" : `${issue.path.join(".")}: `;
  return { ok: false, message: `${name}: ${where}${issue?.message ?? "malformed"}` };
}

/** How a command ended, as the runner saw it. */
export interface VerifyCommandResult {
  code: number | null;
  signal: string | null;
  out: string;
}

/** What is wrong with a command's result under `expect`; none when it holds. */
export function verifyExpectProblems(result: VerifyCommandResult, expect: VerifyExpect): string[] {
  const problems: string[] = [];
  const exit = expect.exit ?? 0;
  if (result.code !== exit) {
    const got = result.code === null ? `killed by ${String(result.signal)}` : String(result.code);
    problems.push(`expected exit ${String(exit)}, got ${got}`);
  }
  for (const text of expect.includes ?? []) {
    if (!result.out.includes(text)) problems.push(`expected output to contain ${quote(text)}`);
  }
  for (const text of expect.excludes ?? []) {
    if (result.out.includes(text)) problems.push(`expected output not to contain ${quote(text)}`);
  }
  return problems;
}

const quote = (text: string): string => JSON.stringify(text);

/**
 * `text` on one line: every line break with the blanks around it becomes one space, other control
 * characters are dropped. Everything the runner prints from a skill's text goes through it, so a
 * label or message cannot start a line of its own (a forged verdict).
 */
export function verifyOneLine(text: string): string {
  return text
    .replace(/\s*[\r\n\u2028\u2029]+\s*/g, " ")
    .replace(/\p{Cc}/gu, "")
    .trim();
}

/** A command line for a transcript: words with blanks, quotes or controls are JSON-quoted. */
export function verifyCommandLine(command: string, args: readonly string[]): string {
  return [command, ...args]
    .map((word) => (word === "" || /[\s"'\\$`\p{Cc}]/u.test(word) ? quote(word) : word))
    .join(" ");
}

/** `text` with the launched `url` shown as `<url>` (also without its trailing slash). */
export function verifyShowUrl(text: string, url: string | null): string {
  if (url === null || url === "") return text;
  const bare = url.replace(/\/+$/, "");
  const shown = text.replaceAll(url, "<url>");
  return bare === "" ? shown : shown.replaceAll(bare, "<url>");
}

/** A failure the runner recorded, in the step it happened in. */
export interface VerifyRunFailure {
  step: string;
  message: string;
}

/** Everything the runner observed of one run; the verdict depends on nothing else. */
export interface VerifyRunObservation {
  /** `verifyRunSteps` of the run. */
  steps: readonly string[];
  /** Steps the child reported as resolved. */
  resolved: readonly string[];
  /** Failures the runner recorded, in order. */
  failures: readonly VerifyRunFailure[];
  /** The step the child began last; null before the first. */
  current: string | null;
  /** The child reported the end of its sequence. */
  done: boolean;
  exit: { code: number | null; signal: string | null };
  /** The budget in seconds when it ran out; null otherwise. */
  timedOutAfter: number | null;
}

/** The runner's verdict: a pass only without any failure. */
export interface VerifyVerdict {
  pass: boolean;
  failures: VerifyRunFailure[];
}

function exitText(exit: VerifyRunObservation["exit"]): string {
  return exit.code === null ? `killed by ${String(exit.signal)}` : `exit ${String(exit.code)}`;
}

/**
 * The verdict of a run, decided from what the runner observed and never from the skill's output:
 * a pass needs no recorded failure, the child's report of every step resolved, its end-of-run
 * message and exit code 0, and no timeout. Whatever is missing becomes a failure that names the
 * step, so a run that ends early or is cut off can never pass.
 */
export function verifyVerdict(run: VerifyRunObservation): VerifyVerdict {
  const failures = [...run.failures];
  const step = run.current ?? run.steps[0] ?? VERIFY_DOCTOR_STEP;
  if (run.timedOutAfter !== null) {
    const message = `no verdict after ${String(run.timedOutAfter)} s`;
    failures.push({ step: VERIFY_TIMEOUT_STEP, message });
  } else if (!run.done) {
    const message = `the skill's process ended (${exitText(run.exit)}) before ${step} finished; a skill must not end the process`;
    failures.push({ step, message });
  } else if (run.exit.code !== 0 && failures.length === 0) {
    failures.push({ step, message: `the skill's process ended with ${exitText(run.exit)}` });
  }
  const missing = run.steps.find((expected) => !run.resolved.includes(expected));
  if (failures.length === 0 && missing !== undefined) {
    failures.push({ step: missing, message: `${missing} never ran` });
  }
  return { pass: failures.length === 0, failures };
}
