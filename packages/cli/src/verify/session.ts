import { mkdirSync, rmSync, rmdirSync } from "node:fs";
import { dirname } from "node:path";
import { DriveWebError, failureLine } from "./failure.ts";
import { playwright } from "./playwright.ts";
import type { Session } from "./playwright.ts";

/** Everything an action needs: the session, its arguments, the output and git top level directories. */
export interface Context {
  readonly session: Session;
  readonly args: readonly string[];
  readonly out: string;
  readonly base: string;
  readonly origins: readonly string[];
  readonly name: string | undefined;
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
    const reason = error instanceof Error ? error.message : String(error);
    throw new DriveWebError(
      `cannot create the output directory ${out} (${reason}); pass --out with a writable directory`,
    );
  }
}

/** Removes what `makeOut` created (`out` up to `created`) while it is empty. */
export function removeCreated(out: string, created: string | undefined): void {
  if (created === undefined) return;
  for (let dir = out; dir.startsWith(created); dir = dirname(dir)) {
    try {
      rmdirSync(dir);
    } catch {
      return; // Not empty: Playwright wrote files there before it failed; they stay.
    }
  }
}

/** Removes an older `file` of the same name, so it cannot pass for the new artifact. */
export function replaceable(file: string, shown: string): void {
  try {
    rmSync(file, { force: true });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new DriveWebError(`cannot replace ${shown} (${reason}); pass another --name`);
  }
}
