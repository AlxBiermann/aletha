import { existsSync, mkdirSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DriveWebError, failureLine } from "./failure.ts";
import { artifactPath, baseDir, nextScreenshotName, outDir } from "./paths.ts";
import { childEnv, findPlaywright, playwright, sessionConfig } from "./playwright.ts";
import type { Session } from "./playwright.ts";

export type WebAction =
  "open" | "click" | "type" | "fill" | "press" | "snapshot" | "screenshot" | "console" | "close";

/** Options of every action; `allowOrigin` belongs to `open`, `name` to `screenshot`. */
export interface WebOptions {
  session: string;
  out?: string | undefined;
  allowOrigin?: string[] | undefined;
  name?: string | undefined;
}

/** A session name and a screenshot name: lower-case letters, digits and inner dashes. */
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
const CONSOLE_LEVELS = ["error", "warning", "info", "debug"];
/** The Playwright CLI config `open` writes into the output directory. */
const CONFIG_FILE = "cli.config.json";

interface Context {
  readonly session: Session;
  readonly args: readonly string[];
  readonly out: string;
  readonly base: string;
  readonly origins: readonly string[];
  readonly name: string | undefined;
}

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
  if (!NAME_PATTERN.test(value)) {
    throw new DriveWebError(`${option} "${value}" does not match ${NAME_PATTERN.source}`);
  }
}

/** Every check that needs no Playwright; returns the origins `open` allows. */
function validate(action: WebAction, args: readonly string[], options: WebOptions): string[] {
  checkName(options.session, "--session");
  if (options.name !== undefined) checkName(options.name, "--name");
  const [level] = args;
  if (action === "console" && level !== undefined && !CONSOLE_LEVELS.includes(level)) {
    throw new DriveWebError(`console level "${level}" is not one of ${CONSOLE_LEVELS.join(", ")}`);
  }
  return action === "open" ? openOrigins(args[0] ?? "", options.allowOrigin ?? []) : [];
}

/** Runs one Playwright call of `ctx`; a failure becomes its one-line explanation. */
function run(ctx: Context, args: readonly string[]): string {
  const { code, out } = playwright(ctx.session, args);
  if (code !== 0) throw new DriveWebError(failureLine(out, ctx.session.name));
  return out;
}

/** Creates the output directory; returns the first directory it made (none when it existed). */
function makeOut(out: string): string | undefined {
  try {
    return mkdirSync(out, { recursive: true });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new DriveWebError(
      `cannot create the output directory ${out} (${reason}); pass --out with a writable directory`,
    );
  }
}

/** Removes what `makeOut` created (`out` up to `created`) while it is empty. */
function removeCreated(out: string, created: string | undefined): void {
  if (created === undefined) return;
  for (let dir = out; dir.startsWith(created); dir = dirname(dir)) {
    try {
      rmdirSync(dir);
    } catch {
      return; // Not empty: Playwright wrote files there before it failed; they stay.
    }
  }
}

/**
 * Closes the session; true when it was open, false when it was not. Any answer but Playwright
 * 1.65.1's two close messages is refused, so a changed Playwright cannot pass for "not open".
 */
function closeSession(ctx: Context): boolean {
  const name = ctx.session.name;
  const { code, out } = playwright(ctx.session, ["close"]);
  if (code !== 0) throw new DriveWebError(failureLine(out, name));
  const answer = out.trim();
  if (answer === `Browser '${name}' closed`) return true;
  if (answer === `Browser '${name}' is not open.`) return false;
  throw new DriveWebError(
    `unexpected answer from \`playwright cli close\`: "${answer.split("\n")[0] ?? ""}"; Trellis expects Playwright 1.65.1`,
  );
}

/**
 * Undoes a failed `open`: Playwright keeps the browser when only the navigation failed (an
 * unreachable URL), so close it, then remove the config and what `makeOut` created.
 */
function discardFailedOpen(ctx: Context, config: string, created: string | undefined): void {
  try {
    playwright(ctx.session, ["close"]);
  } catch {
    // Reported by the failure of `open` itself; the cleanup below still runs.
  }
  rmSync(config, { force: true });
  removeCreated(ctx.out, created);
}

/** Closes a session left open, writes the config and opens the browser at the URL. */
function open(ctx: Context): void {
  const url = ctx.args[0] ?? "";
  if (closeSession(ctx)) {
    console.log(`drive web: closed stale session "${ctx.session.name}" before opening`);
  }
  const created = makeOut(ctx.out);
  const config = join(ctx.out, CONFIG_FILE);
  try {
    writeFileSync(config, `${JSON.stringify(sessionConfig(ctx.out, ctx.origins), null, 2)}\n`);
    run(ctx, ["open", url, `--config=${config}`]);
  } catch (error) {
    discardFailedOpen(ctx, config, created);
    if (error instanceof DriveWebError) throw error;
    throw new DriveWebError(`cannot write ${config}: ${String(error)}`);
  }
  console.log(`opened: ${url} (session ${ctx.session.name})`);
}

/** Removes an older `file` of the same name, so it cannot pass for the new screenshot. */
function replaceable(file: string, shown: string): void {
  try {
    rmSync(file, { force: true });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new DriveWebError(`cannot replace ${shown} (${reason}); pass another --name`);
  }
}

/** Saves a PNG through an absolute path; refuses when Playwright wrote no file. */
function screenshot(ctx: Context): void {
  const created = makeOut(ctx.out);
  const file = join(ctx.out, `${ctx.name ?? nextScreenshotName(ctx.out)}.png`);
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

function close(ctx: Context): void {
  const name = ctx.session.name;
  console.log(
    closeSession(ctx) ? `closed: session ${name}` : `closed: session ${name} was not open`,
  );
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

const HANDLERS: Record<WebAction, (ctx: Context) => void> = {
  open,
  click: step("click"),
  type: step("type"),
  fill: step("fill"),
  press: step("press"),
  snapshot: read("snapshot"),
  screenshot,
  console: read("console"),
  close,
};

/**
 * `trellis drive web <action> <args…>`: validates, finds Playwright (`cliDir` is the CLI's own
 * directory), and runs the action. A refusal prints one line `drive web: …` and returns 1.
 */
export function runWebAction(
  action: WebAction,
  args: readonly string[],
  options: WebOptions,
  cliDir: string,
): number {
  try {
    const origins = validate(action, args, options);
    const cwd = process.cwd();
    const exe = findPlaywright(cwd, process.env, cliDir);
    const out = outDir(cwd, options.session, options.out);
    const session = { exe, name: options.session, env: childEnv(process.env, out) };
    HANDLERS[action]({ session, args, out, base: baseDir(cwd), origins, name: options.name });
    return 0;
  } catch (error) {
    if (!(error instanceof DriveWebError)) throw error;
    console.error(`drive web: ${error.message.replace(/\s*\n\s*/g, " ")}`);
    return 1;
  }
}
