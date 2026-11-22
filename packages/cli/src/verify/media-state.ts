import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { VideoChaptersError, parseMediaState } from "@trellis/core";
import type { MediaState } from "@trellis/core";
import { DriveWebError } from "./failure.ts";

// What runs in a session between two calls of `trellis drive web`: nothing but Playwright's own
// session survives a call, so the running video (name, start time, chapters so far) and trace
// (name) live in `<out>/media-state.json` (schema: `parseMediaState` in `@trellis/core`). `open`
// and `close` take it away: a fresh or ended browser records nothing.

const STATE_FILE = "media-state.json";

/** The media state of the session whose output directory is `out`; `{}` when the file is missing. */
export function readState(out: string, session: string): MediaState {
  const file = join(out, STATE_FILE);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return {};
  }
  try {
    return parseMediaState(JSON.parse(text));
  } catch (error) {
    const reason = error instanceof VideoChaptersError ? error.issues[0] : String(error);
    throw new DriveWebError(
      `cannot read ${file} (${reason ?? "invalid"}); run \`trellis drive web open <url> --session ${session}\` to start over`,
    );
  }
}

/** Writes `state` atomically (temporary file, then rename); removes the file when nothing runs. */
export function writeState(out: string, state: MediaState): void {
  const file = join(out, STATE_FILE);
  if (state.video === undefined && state.trace === undefined) {
    rmSync(file, { force: true });
    return;
  }
  const temporary = `${file}.${String(process.pid)}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(temporary, file);
}

/**
 * Removes the state file and returns what it held, `{}` when it is missing or unreadable: the
 * session restarts or ends, so whatever it recorded is gone either way.
 */
export function takeState(out: string, session: string): MediaState {
  let state: MediaState;
  try {
    state = readState(out, session);
  } catch {
    state = {};
  }
  const file = join(out, STATE_FILE);
  if (existsSync(file)) rmSync(file, { force: true });
  return state;
}
