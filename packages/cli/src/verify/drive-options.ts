import type { Command } from "commander";
import { DRIVE_NAME } from "@aletha/core";
import { DriveError } from "./failure.ts";
import { baseDir, outDir } from "./paths.ts";

// What every driver of `aletha drive` shares (docs/architecture/drive.md, "The shape of a
// driver"): `--session` and `--out`, their checks, and one line `drive <driver>: …` per refusal.

/** The options every action of every driver takes. */
export interface DriveOptions {
  session: string;
  out?: string | undefined;
}

/** Collects a repeatable option. */
export const collect = (value: string, previous: string[]): string[] => [...previous, value];

/** Adds `--session` and `--out` to a driver's action. */
export function sessionOptions(command: Command): Command {
  return command
    .option("--session <name>", "session name", "aletha")
    .option(
      "--out <dir>",
      "output directory (default: <git top level>/.aletha/.cache/drive/<session>)",
    );
}

export function checkName(value: string, option: string): void {
  if (!DRIVE_NAME.test(value)) {
    throw new DriveError(`${option} "${value}" does not match ${DRIVE_NAME.source}`);
  }
}

/**
 * Refuses an `--out` holding a control character: the paths below it are printed one per line
 * (`artifact: <kind> <path>`), so a line break in it could print a second line of its own.
 */
export function checkOut(value: string): void {
  if (/\p{Cc}/u.test(value)) {
    throw new DriveError(
      `--out takes a path without control characters, got ${JSON.stringify(value)}`,
    );
  }
}

/** The output directory of the call, its options checked; nothing is created. */
export function sessionDir({ session, out }: DriveOptions): string {
  checkName(session, "--session");
  if (out !== undefined) checkOut(out);
  const cwd = process.cwd();
  return outDir(baseDir(cwd, out), cwd, session, out);
}

/** Parses `value` as an http(s) URL or throws naming `what`. */
export function httpUrl(value: string, what: string): URL {
  if (!URL.canParse(value)) {
    throw new DriveError(`${what} "${value}" is not a URL; pass an http or https URL`);
  }
  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new DriveError(`${what} takes an http or https URL, got "${url.protocol}"`);
  }
  return url;
}

/** One `--allow-origin`: an origin and nothing after it. */
export function allowedOrigin(value: string): string {
  const { origin } = httpUrl(value, "--allow-origin");
  if (origin === value) return origin;
  throw new DriveError(`--allow-origin takes an origin only, e.g. "${origin}"`);
}

/** A whole number option from `min` to `max`. */
export function wholeNumber(value: string, option: string, [min, max]: [number, number]): number {
  const number = /^\d{1,9}$/.test(value) ? Number(value) : NaN;
  if (number >= min && number <= max) return number;
  throw new DriveError(
    `${option} takes a whole number from ${String(min)} to ${String(max)}, got "${value}"`,
  );
}

/**
 * Runs one action of `driver`; resolves to its exit code. A refusal prints one line
 * `drive <driver>: …` and resolves to 1. The lines `action` returns are expectations that did not
 * hold: each is printed the same way.
 */
export async function runDrive(
  driver: string,
  action: () => Promise<readonly string[]> | readonly string[],
): Promise<number> {
  const print = (message: string): void => {
    console.error(`drive ${driver}: ${message.replace(/\s*\n\s*/g, " ")}`);
  };
  try {
    const problems = await action();
    problems.forEach(print);
    return problems.length === 0 ? 0 : 1;
  } catch (error) {
    if (!(error instanceof DriveError)) throw error;
    print(error.message);
    return 1;
  }
}
