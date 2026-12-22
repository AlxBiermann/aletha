// The harnesses' own session files as the normalized session the local analysis reads (L-4,
// #1145): Claude Code and omp here, Codex in `session-turns-codex.ts`. Pure: the caller finds,
// opens and writes the files, and hands in what replaces a secret. No error quotes a text.
// The shapes were read from files of Claude Code 2.1.299 to 2.1.334 and of omp 19.8.7 (session
// version 3, `omp://session.md`). docs/architecture/correction-loop.md, "Session readers".
import {
  TRANSCRIPT_MAX_BYTES,
  TRANSCRIPT_MAX_TURNS,
  TRANSCRIPT_TEXT_MAX_BYTES,
  isBlankTurn,
  transcriptTextBytes,
} from "./correction-transcript.ts";
import type { TranscriptTurn } from "./correction-transcript.ts";
import { dayOf, isObject, objectsOf, sessionLines, typedText } from "./session-messages.ts";
import type { Json, SessionMessage } from "./session-messages.ts";
import { codexMessages } from "./session-turns-codex.ts";

/** The harnesses whose session files `sessionMessages` reads. */
export const SESSION_HARNESSES = ["claude", "omp", "codex"] as const;
export type SessionHarness = (typeof SESSION_HARNESSES)[number];

/** The texts of the `text` blocks of a message's content, which may be one string. */
function textBlocks(content: unknown): string[] {
  if (typeof content === "string") return [content];
  return objectsOf(content).flatMap(({ type, text }) =>
    type === "text" && typeof text === "string" ? [text] : [],
  );
}

const typed = (content: unknown): string =>
  textBlocks(content)
    .map(typedText)
    .filter((text) => text !== "")
    .join("\n\n");

/**
 * The entries that lead to the last one of `entries` with an id, by each one's parent: a
 * conversation a person went back in keeps the turns it left as a side branch, which are no part
 * of it. A parent the file does not hold is taken to be the entry before it in the file. All
 * entries in file order when none has an id.
 */
function activePath(entries: readonly Json[], id: string, parents: readonly string[]): Json[] {
  const named = entries.filter((entry) => typeof entry[id] === "string");
  if (named.length === 0) return [...entries];
  const byId = new Map(named.map((entry) => [entry[id], entry]));
  const path: Json[] = [];
  const seen = new Set<Json>();
  let entry = named.at(-1);
  while (entry !== undefined && !seen.has(entry)) {
    seen.add(entry);
    path.push(entry);
    const fields = entry;
    const parent = parents.map((key) => fields[key]).find((value) => typeof value === "string");
    entry =
      parent === undefined ? undefined : (byId.get(parent) ?? named[named.indexOf(fields) - 1]);
  }
  return path.reverse();
}

/** Whether a Claude Code user line is a person's own: no tool result, summary or other origin. */
function isClaudePerson(line: Json, content: unknown): boolean {
  const { origin } = line;
  const marked = ["isMeta", "isCompactSummary", "isVisibleInTranscriptOnly"].some(
    (key) => line[key] === true,
  );
  if (marked || (isObject(origin) && origin.kind !== "human")) return false;
  return !objectsOf(content).some(({ type }) => type === "tool_result");
}

/** What a person typed while the agent worked, which Claude Code stores as an attachment. */
function queuedMessage(attachment: Json, timestamp: unknown) {
  const { type, prompt, commandMode = "prompt" } = attachment;
  const typedIt = type === "queued_command" && commandMode === "prompt";
  if (!typedIt || !isClaudePerson(attachment, prompt)) return null;
  return { id: undefined, role: "human" as const, date: dayOf(timestamp), text: typed(prompt) };
}

/** The message of one Claude Code line, with its `id`; null for a line that is none. */
function claudeMessage(line: Json): (SessionMessage & { readonly id: unknown }) | null {
  const { type, message, attachment, timestamp } = line;
  if (type === "attachment" && isObject(attachment)) return queuedMessage(attachment, timestamp);
  if (!isObject(message)) return null;
  const { id, content } = message;
  const common = { id, date: dayOf(timestamp) };
  if (type === "user" && isClaudePerson(line, content)) {
    return { ...common, role: "human", text: typed(content) };
  }
  if (type !== "assistant" || line.isApiErrorMessage === true) return null;
  return { ...common, role: "agent", text: textBlocks(content).join("\n\n") };
}

/**
 * Claude Code writes a line per content block; the lines of one agent message share its `id`. A
 * subagent's lines (`isSidechain`) and the client's own error messages are no part of the
 * conversation.
 */
function claudeMessages(lines: readonly Json[]): SessionMessage[] {
  const talk = lines.filter((line) => line.isSidechain !== true);
  const path = activePath(talk, "uuid", ["parentUuid", "logicalParentUuid"]);
  const messages: { id: unknown; message: SessionMessage }[] = [];
  for (const line of path) {
    const read = claudeMessage(line);
    if (read === null || read.text === "") continue;
    const { id, ...message } = read;
    const last = messages.at(-1);
    if (message.role === "agent" && id !== undefined && last?.id === id) {
      last.message = { ...message, text: `${last.message.text}\n\n${message.text}` };
    } else messages.push({ id, message });
  }
  return messages.map(({ message }) => message);
}

/**
 * omp marks who a user message is from (`attribution`); what extensions and tools add are entries
 * or roles of their own.
 */
function ompMessages(lines: readonly Json[]): SessionMessage[] {
  const entries = lines.filter(({ type }) => type !== "session" && type !== "title");
  return activePath(entries, "id", ["parentId"]).flatMap((entry): SessionMessage[] => {
    const { type, message, timestamp } = entry;
    if (type !== "message" || !isObject(message)) return [];
    const { role, content, attribution = "user", synthetic } = message;
    const date = dayOf(timestamp);
    if (role === "assistant") {
      return [{ role: "agent", date, text: textBlocks(content).join("\n\n") }];
    }
    const person = role === "user" && attribution === "user" && synthetic !== true;
    return person ? [{ role: "human", date, text: typed(content) }] : [];
  });
}

const READERS: Readonly<Record<SessionHarness, (lines: readonly Json[]) => SessionMessage[]>> = {
  claude: claudeMessages,
  omp: ompMessages,
  codex: codexMessages,
};

/** The messages of the session file `text` in order: what the person typed, and the agent's text. */
export function sessionMessages(harness: SessionHarness, text: string): SessionMessage[] {
  return READERS[harness](sessionLines(text));
}

/** What replaces the secrets of a text, how many it replaced, and whether it left out its end. */
export type Redact = (text: string) => {
  readonly text: string;
  readonly count: number;
  readonly cut?: boolean;
};

/** A normalized session as JSON text, and what was changed on the way. */
export interface NormalizedSession {
  readonly json: string;
  readonly turns: number;
  readonly humanTurns: number;
  /** Turns over the text limit, cut with `CUT_MARK`. */
  readonly cut: number;
  /** Turns left out at the start, over the turn or the size limit. */
  readonly dropped: number;
  /** Matches replaced. */
  readonly redacted: number;
}

/** What ends a turn that was cut. */
const CUT_MARK = " […]";

/** `text` within the limit of one turn: cut after its last whole word that fits, and marked. */
function withinLimit(text: string): string {
  if (transcriptTextBytes(text) <= TRANSCRIPT_TEXT_MAX_BYTES) return text;
  // Two quotes are counted with each text, so the mark's are not needed twice.
  let room = TRANSCRIPT_TEXT_MAX_BYTES - transcriptTextBytes(CUT_MARK);
  let end = 0;
  for (const char of text) {
    room -= transcriptTextBytes(char) - 2;
    if (room < 0) break;
    end += char.length;
  }
  const kept = text.slice(0, end);
  const word = /\s/.test(text.charAt(end)) ? kept : kept.replace(/\s\S*$/, "");
  return `${word.trimEnd()}${CUT_MARK}`;
}

/**
 * The messages as turns: a person's each, and of the agent's messages in a row only the last, the
 * one the person answered; the analysis reads no other. A message without text is no turn.
 */
function turnsOf(messages: readonly SessionMessage[]): SessionMessage[] {
  const turns: SessionMessage[] = [];
  for (const message of messages) {
    if (isBlankTurn(message.text)) continue;
    if (message.role === "agent" && turns.at(-1)?.role === "agent") turns.pop();
    turns.push(message);
  }
  return turns;
}

/** Where the last of `turns` that keep within both limits of a session, envelope included, start. */
function firstWithin(turns: readonly TranscriptTurn[]): number {
  let bytes = 256;
  let start = turns.length;
  while (start > 0 && turns.length - start < TRANSCRIPT_MAX_TURNS) {
    const turn = turns[start - 1];
    // The other keys and values of a turn are ASCII.
    bytes += JSON.stringify({ ...turn, text: "" }).length + transcriptTextBytes(turn?.text ?? "");
    if (bytes > TRANSCRIPT_MAX_BYTES) break;
    start -= 1;
  }
  return start;
}

/** What `normalizeSession` writes a session from. */
export interface SessionSource {
  readonly harness: SessionHarness;
  /** A fresh random UUID, never the harness's own session id. */
  readonly session: string;
  readonly messages: readonly SessionMessage[];
  readonly redact: Redact;
}

/**
 * The normalized session of `messages`: secrets replaced before anything is cut, each turn within
 * the text limit, the last turns within the session's limits, numbered as they stand in the whole
 * conversation. Null when no turn a person typed is left.
 */
export function normalizeSession(source: SessionSource): NormalizedSession | null {
  const { harness, session, messages, redact } = source;
  let date = "1970-01-01";
  const all = turnsOf(messages).map((message, index) => {
    const safe = redact(message.text.replaceAll("\0", "").replace(/\p{Cs}/gu, "\uFFFD"));
    const text = withinLimit(safe.cut === true ? `${safe.text}${CUT_MARK}` : safe.text);
    date = message.date ?? date;
    const turn: TranscriptTurn = { turn: index + 1, date, role: message.role, text };
    return { turn, cut: text !== safe.text, redacted: safe.count };
  });
  const kept = all.slice(firstWithin(all.map(({ turn }) => turn)));
  const turns = kept.map(({ turn }) => turn);
  const humanTurns = turns.filter(({ role }) => role === "human").length;
  if (humanTurns === 0) return null;
  return {
    json: `${JSON.stringify({ schema: 1, harness, session, turns })}\n`,
    turns: turns.length,
    humanTurns,
    cut: kept.filter(({ cut }) => cut).length,
    dropped: all.length - kept.length,
    redacted: kept.reduce((sum, { redacted }) => sum + redacted, 0),
  };
}
