import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DriveWebError, failureLine } from "./failure.ts";
import { discardRecordings } from "./media.ts";
import { isFileError, playwright } from "./playwright.ts";
import { makeOut, removeCreated } from "./session.ts";
import type { Context } from "./session.ts";

/** The Playwright CLI config `open` and `attach` write into the output directory. */
const CONFIG_FILE = "cli.config.json";

/**
 * Closes the session; true when it was open, false when it was not. Any answer but Playwright
 * 1.65.1's two close messages is refused, so a changed Playwright cannot pass for "not open".
 */
export function closeSession(ctx: Context): boolean {
  const name = ctx.session.name;
  const { code, out } = playwright(ctx.session, ["close"]);
  if (code !== 0) throw new DriveWebError(failureLine(out, name));
  const answer = out.trim();
  if (answer === `Browser '${name}' closed`) return true;
  if (answer === `Browser '${name}' is not open.`) return false;
  throw new DriveWebError(
    `unexpected answer from \`playwright cli close\`: "${answer.split("\n")[0] ?? ""}"; Aletha expects Playwright 1.65.1`,
  );
}

/**
 * Undoes a failed start: Playwright keeps the browser when only the navigation of `open` failed
 * (an unreachable URL) and the session when `attach` failed (an app without a window), so close
 * it, then remove the config and what `makeOut` created.
 */
function discardFailedStart(ctx: Context, config: string, created: string | undefined): void {
  try {
    playwright(ctx.session, ["close"]);
  } catch (error) {
    // Failure to run Playwright again must not replace the original start diagnostic.
    if (!(error instanceof DriveWebError)) throw error;
  } finally {
    try {
      rmSync(config, { force: true });
    } catch (error) {
      if (!isFileError(error)) throw error;
    }
    removeCreated(ctx.out, created);
  }
}

/**
 * What `open` and `attach` share: closes a session left open, discards what it was recording,
 * writes `config` into the output directory and calls `start(<config file>)`. When the write or
 * `start` fails, the session is closed again and the config and the directories made for it go.
 */
export function startSession(
  ctx: Context,
  config: object,
  start: (configFile: string) => void,
): void {
  if (closeSession(ctx)) {
    console.log(`drive web: closed stale session "${ctx.session.name}" before opening`);
  }
  discardRecordings(ctx);
  const created = makeOut(ctx.out);
  const file = join(ctx.out, CONFIG_FILE);
  try {
    writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  } catch (error) {
    discardFailedStart(ctx, file, created);
    if (!isFileError(error)) throw error;
    throw new DriveWebError(`cannot write ${file}: ${String(error)}`);
  }
  try {
    start(file);
  } catch (error) {
    discardFailedStart(ctx, file, created);
    throw error;
  }
}
