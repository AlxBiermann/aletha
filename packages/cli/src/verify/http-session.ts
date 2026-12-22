import { parseHttpState } from "@aletha/core";
import type { Cookie } from "@aletha/core";
import { readState, removeState, writeState } from "./drive-state.ts";

/** The session's file in its output directory: cookies and saved values, for the user only. */
const STATE_FILE = "http-session.json";

/** What a session keeps between two calls of `drive http`. */
export interface HttpSession {
  readonly cookies: readonly Cookie[];
  /** By name; a secret value never reaches the output. */
  readonly saved: ReadonlyMap<string, { readonly value: unknown; readonly secret: boolean }>;
}

export function readSession(out: string, session: string): HttpSession {
  const repair = `run \`aletha drive http close --session ${session}\``;
  const state = readState(out, STATE_FILE, parseHttpState, repair);
  if (state === null) return { cookies: [], saved: new Map() };
  const saved = state.saved.map(({ name, value, secret }) => [name, { value, secret }] as const);
  return { cookies: state.cookies, saved: new Map(saved) };
}

/** Writes what the session keeps; a session that never kept anything leaves no file. */
export function writeSession(out: string, before: HttpSession, after: HttpSession): void {
  const held = [before, after].some(({ cookies, saved }) => cookies.length + saved.size > 0);
  if (!held) return;
  const saved = [...after.saved].map(([name, entry]) => ({ name, ...entry }));
  writeState(out, STATE_FILE, { schema: 1, cookies: after.cookies, saved });
}

/** Forgets the session; true when it held something. */
export function closeSession(out: string): boolean {
  return removeState(out, STATE_FILE);
}
