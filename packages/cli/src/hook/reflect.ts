import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sessionStartPath } from "@aletha/core";
import { sha256 } from "./fingerprint.ts";
import { isFileError, readRecord } from "./state.ts";

// The reminder to reflect at the end of a long session (`stop.reflect`, PRD module Loop, J3). Once
// per session, on a green gate, the stop hook answers with one follow-up instead of letting the
// session end; the next stop is judged as if the reminder had never been. It reads no transcript
// and writes nothing into the correction queue.

/** Where session `session` stands: never asked, asked at its last stop, or asked before that. */
type Asked = "no" | "just now" | "before";

/**
 * The marker beside the session's start record. One file per session, not a field of the loop
 * guard's state: that is one file per work tree, which every other session's stop overwrites.
 */
function markerPath(state: string, session: string): string {
  return join(state, sessionStartPath(session, sha256).replace(/\.json$/, ".reflect"));
}

/** Runs `action` on the file system; `fallback` when it refuses (a file that is not there too). */
function attempt<T>(action: () => T, fallback: T): T {
  try {
    return action();
  } catch (error) {
    if (isFileError(error)) return fallback;
    throw error;
  }
}

/**
 * Whether the stop of `session` answers the reminder, which then counts as answered: such a stop
 * follows a continuation of the hook, but no red round, so the loop guard must see a fresh stop.
 */
export function answersReminder(state: string, session: string | undefined): boolean {
  if (session === undefined) return false;
  const marker = markerPath(state, session);
  if (askedAt(marker) !== "just now") return false;
  attempt(() => {
    writeFileSync(marker, "answered\n");
  }, undefined);
  return true;
}

function askedAt(marker: string): Asked {
  const text = attempt(() => readFileSync(marker, "utf8"), null);
  if (text === null) return "no";
  return text === "asked\n" ? "just now" : "before";
}

/** The minutes since `aletha hook start` recorded `session`; null without a valid record. */
function ageMinutes(state: string, session: string, now: number): number | null {
  const record = join(state, sessionStartPath(session, sha256));
  // The first record of a session is kept, so the file's time is when the session began.
  if (readRecord(record, session) === null) return null;
  const started = attempt(() => statSync(record).mtimeMs, null);
  return started === null ? null : Math.floor((now - started) / 60_000);
}

/**
 * The follow-up for `session`, whose gate is green, or null: when it was asked before, has no
 * start record (Cursor and Codex write none) or is younger than `afterMinutes`. The marker is
 * written first: when it cannot be, the session is not asked, since it would be asked again at
 * every stop.
 */
export function reminder(
  state: string,
  session: string | undefined,
  afterMinutes: number,
  now: number = Date.now(),
): string | null {
  if (session === undefined) return null;
  const age = ageMinutes(state, session, now);
  if (age === null || age < afterMinutes) return null;
  const marked = attempt(() => {
    writeFileSync(markerPath(state, session), "asked\n", { flag: "wx" });
    return true;
  }, false);
  if (!marked) return null;
  return [
    `The gate is green and nothing is wrong. This session is ${String(age)} minutes old, so look back once before it ends, as the \`correct\` skill says under "Reflect":`,
    "which mistake did a human correct, or a check refuse, twice?",
    'Record each with `aletha correct add --class <class> --source <url> --note "<one sentence>"`; a new entry changes the branch, so run `aletha evidence rerun` after it.',
    "Nothing was corrected twice: record nothing, invent nothing, and stop. You are asked only once.",
  ].join("\n");
}
