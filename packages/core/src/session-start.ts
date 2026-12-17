import { z } from "zod";

// The session-start record (#731, docs/architecture/session-start.md): the fingerprint of the work
// tree a harness session started on, written by `aletha hook start` once per session id, so the
// stop hook can tell whether that session changed anything. Pure: sha256 is handed in.

/** Where the records live, relative to the git work tree's top level (git-ignored). */
const SESSION_START_DIR = ".aletha/.cache/sessions";

/** sha256 of `text` (UTF-8) as 64 lowercase hex characters; injected so `core` needs no builtins. */
type Sha256 = (text: string) => string;

/**
 * The record of session `session`, relative to the work tree's top level: the file is named by the
 * sha256 of the id, so any id (slashes, dots, a very long one) gives one safe file name.
 */
export function sessionStartPath(session: string, sha256: Sha256): string {
  return `${SESSION_START_DIR}/${sha256(session)}.json`;
}

const sessionStartSchema = z.object({
  session: z.string().min(1),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
});

/** A session's record: its id and the work tree's fingerprint when it first started. */
export type SessionStart = z.infer<typeof sessionStartSchema>;

/**
 * The record of session `session` in `text`, or null when it is none: not JSON, a field missing,
 * an empty session id, a fingerprint that is not 64 lowercase hex characters, or the record of
 * another session id. Invalid content counts as no record.
 */
export function parseSessionStart(text: string, session: string): SessionStart | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  const parsed = sessionStartSchema.safeParse(value);
  return parsed.success && parsed.data.session === session ? parsed.data : null;
}
