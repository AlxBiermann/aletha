import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DriveError } from "./failure.ts";
import { isFileError, parseReply } from "./playwright.ts";

// The JSON files a driver keeps in a session's output directory between two calls. They can hold
// cookies, rows and screens, so only the user can read them.

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The file's text; null when there is none. */
function readText(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    if (isFileError(error)) throw new DriveError(`cannot read ${file}: ${reason(error)}`);
    throw error;
  }
}

/** The state `name` of the session in `out`, null when there is none; `repair` ends a refusal. */
export function readState<T>(
  out: string,
  name: string,
  parse: (value: unknown) => T | null,
  repair: string,
): T | null {
  const file = join(out, name);
  const text = readText(file);
  if (text === null) return null;
  const state = parse(parseReply(text));
  if (state !== null) return state;
  throw new DriveError(`${file} is not what this version of aletha wrote; ${repair}`);
}

/** Creates the session's output directory. */
export function makeOutDir(out: string): void {
  try {
    mkdirSync(out, { recursive: true });
  } catch (error) {
    if (!isFileError(error)) throw error;
    throw new DriveError(
      `cannot create the output directory ${out} (${reason(error)}); pass --out with a writable directory`,
    );
  }
}

/** Writes the state by a rename, so a reader never sees half of it. */
export function writeState(out: string, name: string, state: object): void {
  makeOutDir(out);
  const file = join(out, name);
  try {
    writeFileSync(`${file}.next`, `${JSON.stringify(state)}\n`, { mode: 0o600 });
    renameSync(`${file}.next`, file);
  } catch (error) {
    if (!isFileError(error)) throw error;
    throw new DriveError(`cannot write ${file}: ${reason(error)}`);
  }
}

/** Removes the state; true when there was one. */
export function removeState(out: string, name: string): boolean {
  const file = join(out, name);
  const existed = readText(file) !== null;
  rmSync(file, { force: true });
  return existed;
}
