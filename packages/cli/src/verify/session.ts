import { mkdirSync, rmSync, rmdirSync } from "node:fs";
import { dirname } from "node:path";
import { DriveWebError, failureLine } from "./failure.ts";
import { isFileError, playwright } from "./playwright.ts";
import type { Session } from "./playwright.ts";

/** Everything an action needs: the session, its arguments, the output and git top level directories. */
export interface Context {
  readonly session: Session;
  readonly args: readonly string[];
  readonly out: string;
  /** `out` when the caller chose it with `--out`, so suggested commands carry it along. */
  readonly outOption: string | undefined;
  readonly base: string;
  readonly origins: readonly string[];
  /** Seconds `attach` waits for the app's window. */
  readonly timeout: number;
  readonly name: string | undefined;
  /** Each `--max <Name>=<n>` of `metrics`, as given. */
  readonly max: readonly string[];
}

/** `aletha drive web <words>` for `ctx`'s session, with its `--out` (shell-quoted) when chosen. */
export function suggest(ctx: Context, words: string): string {
  const dir = ctx.outOption;
  const out =
    dir === undefined
      ? ""
      : ` --out ${/^[\w./-]+$/.test(dir) ? dir : `'${dir.replaceAll("'", `'\\''`)}'`}`;
  return `aletha drive web ${words} --session ${ctx.session.name}${out}`;
}

/** The message of a caught error, for a `drive web:` line. */
export function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Runs one Playwright call of `ctx`; a failure becomes its one-line explanation. */
export function run(ctx: Context, args: readonly string[]): string {
  const { code, out } = playwright(ctx.session, args);
  if (code !== 0) throw new DriveWebError(failureLine(out, ctx.session.name));
  return out;
}

/** Creates the output directory; returns the first directory it made (none when it existed). */
export function makeOut(out: string): string | undefined {
  try {
    return mkdirSync(out, { recursive: true });
  } catch (error) {
    throw new DriveWebError(
      `cannot create the output directory ${out} (${reasonOf(error)}); pass --out with a writable directory`,
    );
  }
}

/** Removes what `makeOut` created (`out` up to `created`) while it is empty. */
export function removeCreated(out: string, created: string | undefined): void {
  if (created === undefined) return;
  for (let dir = out; dir.startsWith(created); dir = dirname(dir)) {
    try {
      rmdirSync(dir);
    } catch (error) {
      // Stop at the first directory we cannot remove, including any with Playwright files.
      if (isFileError(error)) return;
      throw error;
    }
  }
}

/** Removes an older `file` of the same name, so it cannot pass for the new artifact. */
export function replaceable(file: string, shown: string): void {
  try {
    rmSync(file, { force: true });
  } catch (error) {
    throw new DriveWebError(`cannot replace ${shown} (${reasonOf(error)}); pass another --name`);
  }
}
