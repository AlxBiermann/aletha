// What the readers of the harnesses' session files share (L-4, `session-turns.ts`): a message as
// each reduces its file to, and a person's text without what the harness put around it.
// Pure; nothing here prints or keeps a text. docs/architecture/correction-loop.md, "Session readers".

export type Json = Readonly<Record<string, unknown>>;

/** One message of a session file: what a person typed, or the visible text of one agent message. */
export interface SessionMessage {
  readonly role: "human" | "agent";
  /** `YYYY-MM-DD` in UTC; null when the line has no time. */
  readonly date: string | null;
  readonly text: string;
}

export const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const objectsOf = (value: unknown): Json[] =>
  Array.isArray(value) ? value.filter(isObject) : [];

/** The UTC day of an ISO 8601 `timestamp`; null for anything else. */
export function dayOf(timestamp: unknown): string | null {
  const time = typeof timestamp === "string" ? Date.parse(timestamp) : Number.NaN;
  if (Number.isNaN(time)) return null;
  // A year past 9999 has a sign and six digits, and is no date of a session.
  return /^\d{4}-\d\d-\d\d/.exec(new Date(time).toISOString())?.[0] ?? null;
}

/** The JSON objects among the lines of a session file; a line that is none is skipped. */
export function sessionLines(text: string): Json[] {
  return text.split("\n").flatMap((line) => {
    if (line.trim() === "") return [];
    try {
      const value: unknown = JSON.parse(line);
      return isObject(value) ? [value] : [];
    } catch (error) {
      if (error instanceof SyntaxError) return [];
      throw error;
    }
  });
}

/**
 * The elements a harness writes into a user message around or instead of what was typed: reminders,
 * an expanded slash command, a shell line and its output, hook output, notifications, messages of
 * other sessions, and pasted or attached files.
 */
const HARNESS_ELEMENTS = [
  "attachment",
  "bash-input",
  "bash-stderr",
  "bash-stdout",
  "channel",
  "command-args",
  "command-message",
  "command-name",
  "cross-session-message",
  "fork-boilerplate",
  "ide_[a-z_]+",
  "local-command-[a-z]+",
  "pasted_content",
  "system-reminder",
  "task-notification",
  "teammate-message",
  "user-memory-input",
  "user-prompt-submit-hook",
].join("|");
const CLOSED_ELEMENT = new RegExp(`<(${HARNESS_ELEMENTS})(?:\\s[^>]*)?>[^]*?</\\1>`, "g");
/**
 * A block that starts with an element cut before its end is the harness's. Elsewhere the name of an
 * element is a word the person wrote, and so are the bare tags of markup.
 */
const OPEN_ELEMENT = new RegExp(
  `^\\s*<(?!(?:attachment|channel)>)(?:${HARNESS_ELEMENTS})(?:\\s[^>]*)?>[^]*$`,
);
/** The line Claude Code stores when a person stops the agent. */
const INTERRUPTED = /^\[Request interrupted by user[^\]]*\]$/;

/** What a person typed of one text block of a user message; "" when all of it is the harness's. */
export function typedText(text: string): string {
  const typed = text.replace(CLOSED_ELEMENT, "").replace(OPEN_ELEMENT, "").trim();
  return INTERRUPTED.test(typed) ? "" : typed;
}
