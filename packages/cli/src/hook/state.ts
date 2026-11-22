import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { STOP_STATE_PATH, parseStopState } from "@trellis/core";
import type { StopState } from "@trellis/core";

/** The loop guard's state of the work tree at `root`; unreadable or invalid state counts as none. */
export function readStopState(root: string): StopState | null {
  try {
    return parseStopState(JSON.parse(readFileSync(join(root, STOP_STATE_PATH), "utf8")));
  } catch {
    return null;
  }
}

/** A write failure as a line without the absolute path: the error code, else the message. */
function failure(error: unknown): string {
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
    return `the loop guard cannot save ${STOP_STATE_PATH} (${failure(error)})`;
  }
}

/** Removes a leftover temp file; one that cannot be reached is left alone. */
function removeQuietly(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // Its directory is what failed: nothing was written there.
  }
}
