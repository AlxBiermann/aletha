import { readFileSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { VideoChaptersError, parseMediaState } from "@aletha/core";
import type { MediaState } from "@aletha/core";
import { DriveWebError } from "./failure.ts";
import { isFileError } from "./playwright.ts";
import { reasonOf, suggest } from "./session.ts";
import type { Context } from "./session.ts";

// What runs in a session between two calls of `aletha drive web`: nothing but Playwright's own
// session survives a call, so the running video (name, start time, chapters so far), trace (name)
// and performance trace (name) live in `<out>/media-state.json` (schema: `parseMediaState` in
// `@aletha/core`). `open`, `attach` and `close` take it away: a fresh or ended session records
// nothing.

/** The state file's name in the output directory; no recording may be written over it. */
export const STATE_FILE = "media-state.json";

function unreadable(ctx: Context, file: string, reason: string): DriveWebError {
  return new DriveWebError(
    `cannot read ${file} (${reason}); run \`${suggest(ctx, "open <url>")}\` to start over`,
  );
}

/** The media state of `ctx`'s session; `{}` when there is no state file. */
export function readState(ctx: Context): MediaState {
  const file = join(ctx.out, STATE_FILE);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (hasCode(error, "ENOENT")) return {};
    if (!isFileError(error)) throw error;
    throw unreadable(ctx, file, reasonOf(error));
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw unreadable(ctx, file, error.message);
  }
  try {
    return parseMediaState(value);
  } catch (error) {
    if (!(error instanceof VideoChaptersError)) throw error;
    throw unreadable(ctx, file, error.issues[0] ?? "");
  }
}

/** Writes `state` atomically (temporary file, then rename); removes the file when nothing runs. */
export function writeState(ctx: Context, state: MediaState): void {
  const file = join(ctx.out, STATE_FILE);
  const temporary = `${file}.${String(process.pid)}.tmp`;
  try {
    if (Object.keys(state).length === 0) {
      rmSync(file, { force: true });
      return;
    }
    writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`);
    renameSync(temporary, file);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw new DriveWebError(
      `cannot write ${file} (${reasonOf(error)}); run \`${suggest(ctx, "close")}\` to discard the recording`,
    );
  }
}

/** Whether `error` is a Node error with `code`. */
const hasCode = (error: unknown, code: string) =>
  error instanceof Error && "code" in error && error.code === code;

/** Removes the file at `file`, or the directory there while it is empty; anything else refuses. */
function removeStateFile(file: string): void {
  try {
    rmSync(file, { force: true });
    return;
  } catch (error) {
    // ENOTDIR: the output directory is a file, so there is no state; `open` refuses it next.
    if (hasCode(error, "ENOTDIR")) return;
    if (!isFileError(error)) throw error;
  }
  try {
    rmdirSync(file);
  } catch (error) {
    throw new DriveWebError(`cannot remove ${file} (${reasonOf(error)}); remove it by hand`);
  }
}

/**
 * Removes the state file and returns what it held, `{}` when it is missing or unreadable: the
 * session restarts or ends, so whatever it recorded is gone either way. A non-empty directory at
 * its path is never deleted (with `--out` it may be the user's): that refuses, naming the path.
 */
export function takeState(ctx: Context): MediaState {
  let state: MediaState;
  try {
    state = readState(ctx);
  } catch (error) {
    if (!(error instanceof DriveWebError)) throw error;
    state = {};
  }
  removeStateFile(join(ctx.out, STATE_FILE));
  return state;
}
