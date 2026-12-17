import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { STOP_STATE_PATH, parseSessionStart, parseStopState } from "@aletha/core";
import type { SessionStart, StopState } from "@aletha/core";

/** System calls and Node's own permission, size and directory errors can all prevent file I/O. */
export function isFileError(error: unknown): boolean {
  if (!(error instanceof Error && "code" in error)) return false;
  return (
    "syscall" in error ||
    error.code === "ERR_ACCESS_DENIED" ||
    error.code === "ERR_FS_FILE_TOO_LARGE" ||
    error.code === "ERR_STRING_TOO_LONG" ||
    error.code === "ERR_FS_EISDIR"
  );
}

/** An unreadable state file supplies no evidence about the session. */
function readText(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if (isFileError(error)) return null;
    throw error;
  }
}

/** Start and stop must agree on whether this file holds a record for this session. */
export function readRecord(file: string, session: string): SessionStart | null {
  const text = readText(file);
  return text === null ? null : parseSessionStart(text, session);
}

/** The loop guard's state of the work tree at `root`; unreadable or invalid state counts as none. */
export function readStopState(root: string): StopState | null {
  const text = readText(join(root, STOP_STATE_PATH));
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  return parseStopState(value);
}

/** Report the error code rather than an absolute path, or the message for errors without a code. */
export function cause(error: unknown): string {
  if (error instanceof Error && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * Saves `next` atomically (a temp file renamed over the state file) or, for null, removes the
 * file. Returns null, or the reason it could not, naming the file relative to the work tree.
 */
export function saveStopState(root: string, next: StopState | null): string | null {
  const file = join(root, STOP_STATE_PATH);
  const temp = `${file}.${String(process.pid)}.tmp`;
  try {
    if (next === null) {
      rmSync(file, { force: true });
      return null;
    }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(temp, `${JSON.stringify(next)}\n`);
    renameSync(temp, file);
    return null;
  } catch (error) {
    removeQuietly(temp);
    return `the loop guard cannot save ${STOP_STATE_PATH} (${cause(error)})`;
  }
}

/** Removes a leftover temp file; one that cannot be reached is left alone. */
export function removeQuietly(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch (error) {
    if (!isFileError(error)) throw error;
  }
}
