import { readFileSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { VideoChaptersError, parseMediaState } from "@trellis/core";
import type { MediaState } from "@trellis/core";
import { DriveWebError } from "./failure.ts";
import { reasonOf, suggest } from "./session.ts";
import type { Context } from "./session.ts";

// What runs in a session between two calls of `trellis drive web`: nothing but Playwright's own
// session survives a call, so the running video (name, start time, chapters so far) and trace
// (name) live in `<out>/media-state.json` (schema: `parseMediaState` in `@trellis/core`). `open`
// and `close` take it away: a fresh or ended browser records nothing.

const STATE_FILE = "media-state.json";

/** The media state of `ctx`'s session; `{}` when there is no state file. */
export function readState(ctx: Context): MediaState {
  const file = join(ctx.out, STATE_FILE);
  let reason: string;
  try {
    return parseMediaState(JSON.parse(readFileSync(file, "utf8")));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return {};
    reason = error instanceof VideoChaptersError ? (error.issues[0] ?? "") : reasonOf(error);
  }
  throw new DriveWebError(
    `cannot read ${file} (${reason}); run \`${suggest(ctx, "open <url>")}\` to start over`,
  );
}

/** Writes `state` atomically (temporary file, then rename); removes the file when nothing runs. */
export function writeState(ctx: Context, state: MediaState): void {
  const file = join(ctx.out, STATE_FILE);
  const temporary = `${file}.${String(process.pid)}.tmp`;
  try {
    if (state.video === undefined && state.trace === undefined) {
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
  } catch {
    state = {};
  }
  removeStateFile(join(ctx.out, STATE_FILE));
  return state;
}
