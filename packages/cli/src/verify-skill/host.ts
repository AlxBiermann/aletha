import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Command } from "commander";
import { VERIFY_DOCTOR_STEP, VERIFY_LAUNCH_STEP, VERIFY_STOP_STEP } from "@aletha/core";
import type { VerifyCall, VerifyChildMessage } from "@aletha/core";

/**
 * The child side of a run (`aletha verify host`, hidden): it imports the skill's `app.mjs` and
 * drivers, gives them `ctx`, and runs the steps. It decides nothing: it reports each step's begin
 * and end and forwards every `ctx` call to the runner, which executes it and records failures.
 */

/** The run the runner starts the child with, as its first message. */
export interface HostSpec {
  readonly type: "start";
  /** Real path of the skill folder. */
  readonly skill: string;
  /** Real path of the app's repository root. */
  readonly root: string;
  /** The feature to drive; null for `doctor`. */
  readonly feature: string | null;
  /** `<skill name>-<feature>-<8 hex>` (`runSession` in `run.ts`); null for `doctor`. */
  readonly session: string | null;
  /** Every feature with its driver path relative to the skill folder. */
  readonly drivers: readonly { readonly id: string; readonly file: string }[];
}

/** The runner's answer to a forwarded call. */
export interface HostReply {
  readonly type: "reply";
  readonly id: number;
  readonly ok: boolean;
  readonly value?: unknown;
  readonly message?: string;
}

/** A failure the runner recorded already: `ctx.fail`, a failed `expect`, a malformed call. */
class RecordedFailure extends Error {}

type Send = (message: VerifyChildMessage, callback?: () => void) => void;

/** The IPC channel to the runner: posts messages, forwards calls and waits for their replies. */
class Channel {
  readonly #send: Send;
  readonly #pending = new Map<number, (reply: HostReply) => void>();
  #nextId = 1;

  constructor(send: Send) {
    this.#send = send;
  }

  post(message: VerifyChildMessage, callback?: () => void): void {
    this.#send(message, callback);
  }

  receive(reply: HostReply): void {
    this.#pending.get(reply.id)?.(reply);
    this.#pending.delete(reply.id);
  }

  /** Forwards `call`; resolves to the reply's value, or throws its message as recorded. */
  async call(call: VerifyCall | { kind: string; [key: string]: unknown }): Promise<unknown> {
    const id = this.#nextId++;
    const reply = await new Promise<HostReply>((resolve) => {
      this.#pending.set(id, resolve);
      this.post({ type: "call", id, call });
    });
    if (!reply.ok) throw new RecordedFailure(reply.message ?? "failed");
    return reply.value;
  }

  /** Forwards `ctx.fail` without waiting: the record is posted before the step's end. */
  fail(message: string): never {
    this.post({ type: "call", id: this.#nextId++, call: { kind: "fail", message } });
    throw new RecordedFailure(message);
  }
}

/** What the runner replies to a `start` call once the process printed its ready line. */
interface StartedReply {
  readonly id: number;
  readonly match: readonly (string | null)[];
  readonly groups: Readonly<Record<string, string | null>> | null;
  readonly output: string;
}

/**
 * `ctx.start(command, args, { cwd, env, ready, timeout })`: forwarded to the runner, which spawns
 * and owns the process; resolves to `{ match, output, stop }` once a line matched `ready`.
 * `stop()` is idempotent: every call shares the first one's promise.
 */
async function start(
  channel: Channel,
  command: unknown,
  args: unknown,
  options: unknown,
): Promise<object> {
  const given = (typeof options === "object" && options !== null ? options : {}) as Record<
    string,
    unknown
  >;
  const { cwd, env, ready, timeout } = given;
  const pattern = ready instanceof RegExp ? { source: ready.source, flags: ready.flags } : ready;
  const call = { kind: "start", command, args, cwd, env, ready: pattern, timeout };
  const reply = (await channel.call(call)) as StartedReply;
  const match = Object.assign(
    reply.match.map((part) => part ?? undefined),
    { groups: reply.groups ?? undefined },
  );
  let stopped: Promise<undefined> | null = null;
  const stop = (): Promise<undefined> =>
    (stopped ??= channel.call({ kind: "stop", id: reply.id }).then(() => undefined));
  return Object.freeze({ match, output: reply.output, stop });
}

/** The `ctx` every skill function gets; its functions forward to the runner. */
function makeCtx(spec: HostSpec, channel: Channel): object {
  return Object.freeze({
    root: spec.root,
    skill: spec.skill,
    feature: spec.feature,
    session: spec.session,
    fail: (message: unknown) => channel.fail(String(message)),
    tempDir: () => channel.call({ kind: "tempDir" }),
    aletha: (args: unknown, expect?: unknown) => channel.call({ kind: "aletha", args, expect }),
    run: (command: unknown, args: unknown, expect?: unknown) =>
      channel.call({ kind: "run", command, args, expect }),
    start: (command: unknown, args: unknown, options?: unknown) =>
      start(channel, command, args, options),
  });
}

/** The message of a thrown value, with the first place in the skill folder it came from. */
function errorMessage(error: unknown, skill: string): string {
  if (!(error instanceof Error)) return String(error);
  for (const frame of error.stack?.split("\n") ?? []) {
    const match = /(?:file:\/\/)?(\/[^()]*?):(\d+):\d+\)?$/.exec(frame);
    const file = match?.[1];
    if (file?.startsWith(`${skill}/`)) {
      return `${error.message} (${file.slice(skill.length + 1)}:${match?.[2] ?? ""})`;
    }
  }
  return error.message;
}

/** Runs one step between its `begin` and `end` messages; the step's value, or `null` on failure. */
async function step<T>(
  channel: Channel,
  spec: HostSpec,
  name: string,
  run: () => Promise<T>,
): Promise<{ value: T } | null> {
  channel.post({ type: "begin", step: name });
  try {
    const value = await run();
    channel.post({ type: "end", step: name, error: null, recorded: false });
    return { value };
  } catch (error) {
    const recorded = error instanceof RecordedFailure;
    channel.post({ type: "end", step: name, error: errorMessage(error, spec.skill), recorded });
    return null;
  }
}

type SkillFunction = (ctx: object, app?: unknown) => unknown;

/** The module `file` of the skill, or null after recording why it cannot be imported. */
async function importFile(
  spec: HostSpec,
  file: string,
  problems: string[],
): Promise<Record<string, unknown> | null> {
  try {
    return (await import(pathToFileURL(join(spec.skill, file)).href)) as Record<string, unknown>;
  } catch (error) {
    problems.push(`${file}: cannot be imported: ${errorMessage(error, spec.skill)}`);
    return null;
  }
}

/** The function `module[name]`, or null after recording that it is missing. */
function exported(
  module: Record<string, unknown> | null,
  name: string,
  problem: string,
  problems: string[],
): SkillFunction | null {
  if (module === null) return null;
  const value = module[name];
  if (typeof value === "function") return value as SkillFunction;
  problems.push(problem);
  return null;
}

/** What the doctor step loaded: `launch` and the drivers by feature id. */
interface Loaded {
  readonly launch: SkillFunction;
  readonly drivers: ReadonlyMap<string, SkillFunction>;
}

/**
 * Imports `app.mjs` and every driver and checks their exports, recording each problem with its
 * fix, then calls `doctor(ctx)` if it exists: every precondition is reported in one run.
 */
async function doctorStep(spec: HostSpec, ctx: object, channel: Channel): Promise<Loaded> {
  const problems: string[] = [];
  const app = await importFile(spec, "app.mjs", problems);
  const need = (name: string, signature: string): SkillFunction | null =>
    exported(app, name, `app.mjs: no exported function "${name}"; export ${signature}`, problems);
  const doctor = need("doctor", "async function doctor(ctx), which only reads");
  const launch = need("launch", "async function launch(ctx) that resolves to { url, stop }");
  const drivers = new Map<string, SkillFunction>();
  for (const { id, file } of spec.drivers) {
    const fix = `${file}: no default export function; export default async function drive(ctx, app)`;
    const drive = exported(await importFile(spec, file, problems), "default", fix, problems);
    if (drive !== null) drivers.set(id, drive);
  }
  for (const problem of problems)
    await channel.call({ kind: "fail", message: problem }).catch(() => undefined);
  if (doctor !== null) await doctor(ctx);
  if (problems.length > 0 || launch === null) throw new RecordedFailure(problems.join("; "));
  return { launch, drivers };
}

/**
 * The `{ url, stop }` `launch` resolved to; throws naming what is missing. An app without an
 * address says so with `url: null`, so a forgotten `url` is still refused.
 */
function launched(value: unknown): { url: string | null; stop: () => unknown } {
  const shape = "it must resolve to { url, stop }, url null for an app without an address";
  if (typeof value !== "object" || value === null) {
    throw new Error(`launch() resolved to ${String(value)}; ${shape}`);
  }
  const { url, stop } = value as { url?: unknown; stop?: unknown };
  if (typeof stop !== "function")
    throw new Error(`launch() resolved without a stop function; ${shape}`);
  if (url === null) return { url, stop: stop as () => unknown };
  if (typeof url !== "string" || !/^https?:\/\/[^/\s]/.test(url)) {
    throw new Error(`launch() resolved without an http(s) url; ${shape}`);
  }
  return { url, stop: stop as () => unknown };
}

/** `stop` of whatever `launch` resolved to, so a malformed result is still stopped. */
function stopOf(value: unknown): (() => unknown) | null {
  const stop: unknown =
    typeof value === "object" && value !== null && "stop" in value ? value.stop : null;
  return typeof stop === "function" ? (stop as () => unknown) : null;
}

/** Runs doctor, and for a drive launch, the driver and stop; true when a step failed. */
async function runSteps(spec: HostSpec, channel: Channel): Promise<boolean> {
  const ctx = makeCtx(spec, channel);
  const loaded = await step(channel, spec, VERIFY_DOCTOR_STEP, () =>
    doctorStep(spec, ctx, channel),
  );
  if (loaded === null || spec.feature === null) return loaded === null;
  const { feature } = spec;
  const started: { stop: (() => unknown) | null } = { stop: null };
  const app = await step(channel, spec, VERIFY_LAUNCH_STEP, async () => {
    const value = await loaded.value.launch(ctx);
    started.stop = stopOf(value);
    const result = launched(value);
    channel.post({ type: "launched", url: result.url });
    return value;
  });
  const drive = loaded.value.drivers.get(feature);
  let failed = app === null;
  if (app !== null && drive !== undefined) {
    const run = (): Promise<unknown> => Promise.resolve(drive(ctx, app.value));
    failed = (await step(channel, spec, feature, run)) === null;
  }
  const { stop } = started;
  if (stop === null) return true;
  const stopped = await step(channel, spec, VERIFY_STOP_STEP, () => Promise.resolve(stop()));
  return stopped === null || failed;
}

/** Sends what the skill writes to stdout and stderr through the channel, in order with the rest. */
function forwardOutput(channel: Channel): void {
  for (const stream of ["stdout", "stderr"] as const) {
    const write = (chunk: string | Uint8Array, ...rest: unknown[]): boolean => {
      const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      channel.post({ type: "output", stream, text });
      const callback = rest.find((arg) => typeof arg === "function") as (() => void) | undefined;
      callback?.();
      return true;
    };
    process[stream].write = write;
  }
}

/** Node's internal IPC writer behind `process.send` (`lib/internal/child_process.js`). */
type InternalSend = (
  message: unknown,
  handle: undefined,
  options: object,
  callback?: () => void,
) => boolean;

/**
 * `aletha verify host`: waits for the runner's `start`, runs the steps, reports `done` and exits
 * 1 when a step failed. Ends with the runner: a lost channel ends the process.
 */
async function runHost(): Promise<number> {
  const internalSend: unknown = Reflect.get(process, "_send");
  if (process.send === undefined || typeof internalSend !== "function") {
    console.error("verify host: started only by aletha verify doctor|drive");
    return 2;
  }
  // `process.send` calls `this._send` when called, so the channel keeps Node's `_send` itself.
  const send = (internalSend as InternalSend).bind(process);
  const channel = new Channel((message, callback) => {
    send(message, undefined, {}, callback);
  });
  const spec = await new Promise<HostSpec>((resolve) => {
    process.on("message", (message: HostSpec | HostReply) => {
      if (message.type === "start") resolve(message);
      else channel.receive(message);
    });
  });
  process.on("disconnect", () => process.exit(1));
  // Only the bound `_send` above reports steps: the skill's code, imported next, finds neither
  // `process.send` nor `process._send`. `process.channel` stays; Node delivers replies through it.
  Reflect.deleteProperty(process, "send");
  Reflect.deleteProperty(process, "_send");
  forwardOutput(channel);
  const failed = await runSteps(spec, channel);
  return new Promise<number>((resolve) => {
    channel.post({ type: "done" }, () => {
      resolve(failed ? 1 : 0);
    });
  });
}

/**
 * `aletha verify host` (hidden). Exits as soon as the runner has the `done` message, so nothing
 * the skill left running keeps the process alive; the runner kills the rest of its group.
 */
export function hostCommand(): Command {
  return new Command("host")
    .description("the child process of aletha verify doctor|drive; not for direct use")
    .action(async () => {
      process.exit(await runHost());
    });
}
