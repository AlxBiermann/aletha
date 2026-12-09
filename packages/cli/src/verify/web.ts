import { existsSync } from "node:fs";
import { join } from "node:path";
import { DRIVE_NAME } from "@aletha/core";
import { checkEndpoint, timeoutSeconds } from "./attach-endpoint.ts";
import { attach } from "./attach.ts";
import { DriveWebError } from "./failure.ts";
import {
  discardRecordings,
  traceStart,
  traceStop,
  videoChapter,
  videoStart,
  videoStop,
} from "./media.ts";
import { artifactPath, baseDir, nextName, outDir } from "./paths.ts";
import { style } from "./page.ts";
import { metrics, parseBudgets, perfStart, perfStop } from "./perf.ts";
import { childEnv, findPlaywright, sessionConfig } from "./playwright.ts";
import { closeSession, startSession } from "./session-start.ts";
import { makeOut, removeCreated, replaceable, run } from "./session.ts";
import type { Context } from "./session.ts";

export type WebAction =
  | "open"
  | "attach"
  | "click"
  | "type"
  | "fill"
  | "press"
  | "reload"
  | "style"
  | "snapshot"
  | "screenshot"
  | "console"
  | "close"
  | "video start"
  | "video chapter"
  | "video stop"
  | "trace start"
  | "trace stop"
  | "perf start"
  | "perf stop"
  | "metrics";

/**
 * Options of every action; `allowOrigin` belongs to `open`, `timeout` to `attach`, `name` to
 * `screenshot` and the starts, `max` to `metrics`.
 */
export interface WebOptions {
  session: string;
  out?: string | undefined;
  allowOrigin?: string[] | undefined;
  timeout?: string | undefined;
  name?: string | undefined;
  max?: string[] | undefined;
}

const CONSOLE_LEVELS = ["error", "warning", "info", "debug"];

/** Parses `value` as an http(s) URL or throws naming `what`. */
function httpUrl(value: string, what: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new DriveWebError(`${what} "${value}" is not a URL; pass an http or https URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new DriveWebError(`${what} takes an http or https URL, got "${url.protocol}"`);
  }
  return url;
}

/** The origins `open <url>` allows: the URL's own, then each `--allow-origin`. */
function openOrigins(url: string, extra: readonly string[]): string[] {
  const origins = [httpUrl(url, "open").origin];
  for (const value of extra) {
    const origin = httpUrl(value, "--allow-origin").origin;
    if (origin !== value) {
      throw new DriveWebError(`--allow-origin takes an origin only, e.g. "${origin}"`);
    }
    origins.push(origin);
  }
  return origins;
}

function checkName(value: string, option: string): void {
  if (!DRIVE_NAME.test(value)) {
    throw new DriveWebError(`${option} "${value}" does not match ${DRIVE_NAME.source}`);
  }
}

/**
 * Refuses an `--out` holding a control character: the paths below it are printed one per line
 * (`artifact: <kind> <path>`), so a line break in it could print a second line of its own.
 */
function checkOut(value: string): void {
  if (/\p{Cc}/u.test(value)) {
    throw new DriveWebError(
      `--out takes a path without control characters, got ${JSON.stringify(value)}`,
    );
  }
}

/** Refuses a `console` level Playwright does not know; no level lists every message. */
function checkLevel(level: string | undefined): void {
  if (level !== undefined && !CONSOLE_LEVELS.includes(level)) {
    throw new DriveWebError(`console level "${level}" is not one of ${CONSOLE_LEVELS.join(", ")}`);
  }
}

/** Refuses a chapter title that is blank or more than one line: it is printed as one line. */
function checkTitle(title: string): void {
  if (!/\S/.test(title) || /[\n\r]/.test(title)) {
    throw new DriveWebError(
      `video chapter takes a non-blank title on one line, got ${JSON.stringify(title)}`,
    );
  }
}

/** What an action checks in its own arguments and options. */
type Check = (args: readonly string[], options: WebOptions) => void;

const CHECKS: Partial<Record<WebAction, Check>> = {
  console: ([level]) => {
    checkLevel(level);
  },
  "video chapter": ([title = ""]) => {
    checkTitle(title);
  },
  attach: ([endpoint = ""]) => {
    checkEndpoint(endpoint);
  },
  metrics: (_args, options) => {
    parseBudgets(options.max ?? []);
  },
};

/** Every check that needs no Playwright; returns the origins `open` allows. */
function validate(action: WebAction, args: readonly string[], options: WebOptions): string[] {
  checkName(options.session, "--session");
  if (options.name !== undefined) checkName(options.name, "--name");
  if (options.out !== undefined) checkOut(options.out);
  CHECKS[action]?.(args, options);
  return action === "open" ? openOrigins(args[0] ?? "", options.allowOrigin ?? []) : [];
}

/**
 * Closes a session left open, discards what it was recording, writes the config and opens the
 * browser at the URL.
 */
function open(ctx: Context): void {
  const url = ctx.args[0] ?? "";
  startSession(ctx, sessionConfig(ctx.out, ctx.origins), (config) => {
    run(ctx, ["open", url, `--config=${config}`]);
  });
  console.log(`opened: ${url} (session ${ctx.session.name})`);
}

/** Saves a PNG through an absolute path; refuses when Playwright wrote no file. */
function screenshot(ctx: Context): void {
  const created = makeOut(ctx.out);
  const file = join(ctx.out, `${ctx.name ?? nextName(ctx.out, "screenshot", ".png")}.png`);
  const shown = artifactPath(ctx.base, file);
  try {
    replaceable(file, shown);
    run(ctx, ["screenshot", `--filename=${file}`]);
    if (!existsSync(file))
      throw new DriveWebError(`Playwright reported ${shown} but wrote no file`);
  } catch (error) {
    removeCreated(ctx.out, created);
    throw error;
  }
  console.log(`artifact: screenshot ${shown}`);
}

/** Closes the session, then discards what it was recording (Playwright drops it on close). */
function close(ctx: Context): void {
  const name = ctx.session.name;
  const wasOpen = closeSession(ctx);
  console.log(wasOpen ? `closed: session ${name}` : `closed: session ${name} was not open`);
  discardRecordings(ctx);
}

/** An action that changes the page and prints `ok: <action> <args>`. */
const step = (action: WebAction) => (ctx: Context) => {
  run(ctx, [action, ...ctx.args]);
  console.log(`ok: ${[action, ...ctx.args].join(" ")}`);
};

/** An action that prints Playwright's raw result. */
const read = (action: WebAction) => (ctx: Context) => {
  const text = run(ctx, [action, ...ctx.args]);
  process.stdout.write(text === "" || text.endsWith("\n") ? text : `${text}\n`);
};

const HANDLERS: Record<WebAction, (ctx: Context) => void | Promise<void>> = {
  open,
  attach,
  click: step("click"),
  type: step("type"),
  fill: step("fill"),
  press: step("press"),
  reload: step("reload"),
  style,
  snapshot: read("snapshot"),
  screenshot,
  console: read("console"),
  close,
  "video start": videoStart,
  "video chapter": videoChapter,
  "video stop": videoStop,
  "trace start": traceStart,
  "trace stop": traceStop,
  "perf start": perfStart,
  "perf stop": perfStop,
  metrics,
};

/**
 * `aletha drive web <action> <args…>`: validates, finds Playwright (`cliDir` is the CLI's own
 * directory), and runs the action; `attach` is the one that waits on an event. A refusal prints
 * one line `drive web: …` and resolves to 1.
 */
export async function runWebAction(
  action: WebAction,
  args: readonly string[],
  options: WebOptions,
  cliDir: string,
): Promise<number> {
  try {
    const origins = validate(action, args, options);
    const timeout = timeoutSeconds(options.timeout);
    const cwd = process.cwd();
    const exe = findPlaywright(cwd, process.env, cliDir);
    const base = baseDir(cwd, options.out);
    const out = outDir(base, cwd, options.session, options.out);
    const session = { exe, name: options.session, env: childEnv(process.env, out) };
    const outOption = options.out === undefined ? undefined : out;
    const { name, max = [] } = options;
    await HANDLERS[action]({ session, args, out, outOption, base, origins, timeout, name, max });
    return 0;
  } catch (error) {
    if (!(error instanceof DriveWebError)) throw error;
    console.error(`drive web: ${error.message.replace(/\s*\n\s*/g, " ")}`);
    return 1;
  }
}
