// The turns of a Codex session file (`$CODEX_HOME/sessions/<yyyy>/<mm>/<dd>/rollout-….jsonl`), read
// for `sessionMessages` (L-4). Codex writes one of two shapes, its history modes: `paginated` was read
// from files of 0.155.0-alpha.9.2, `legacy`, the only one up to 0.140.0, from the source of
// 0.118.0, 0.140.0 and 0.154.0 (`rollout/src/policy.rs`). It calls neither stable. Pure. docs/architecture/correction-loop.md, "Session readers".
import { dayOf, isObject, objectsOf, typedText } from "./session-messages.ts";
import type { Json, SessionMessage } from "./session-messages.ts";

/** The headings of the text Codex's apps put before a message with files or an editor's context. */
const WRAPPED = /^\s*# (?:Files mentioned by the user|Context from my IDE setup):/;
/** The line after which the wrapped message holds what the person typed. */
const REQUEST = /^## My request for Codex:[ \t]*$/m;

/** The person's own words of a message Codex's apps wrapped; "" when it holds none. */
function unwrapped(text: string): string {
  if (!WRAPPED.test(text)) return text;
  const request = REQUEST.exec(text);
  return request === null ? "" : text.slice(request.index + request[0].length);
}

/**
 * Whether the file is an agent's by its `source`; a person's session names the program it was
 * started in, a program of its own as `custom`. What an agent's file calls the user is the agent that started it.
 */
const isSubagent = (lines: readonly Json[]): boolean => {
  const header = lines.find(({ type }) => type === "session_meta")?.payload;
  const source = isObject(header) ? header.source : null;
  return isObject(source) && ("subagent" in source || "internal" in source);
};

/** A message as Codex stores it: the person's text blocks, or the agent's text. */
interface Stored {
  readonly role: "human" | "agent";
  readonly texts: readonly string[];
}

/** The message of an `item_completed` event, the paginated shape. */
function itemMessage({ type, item }: Json): Stored | null {
  if (type !== "item_completed" || !isObject(item)) return null;
  if (item.type !== "UserMessage" && item.type !== "AgentMessage") return null;
  const texts = objectsOf(item.content).flatMap(({ text }) =>
    typeof text === "string" ? [text] : [],
  );
  return { role: item.type === "UserMessage" ? "human" : "agent", texts };
}

/** The message of a `user_message` or `agent_message` event, the legacy shape. */
function legacyMessage({ type, message }: Json): Stored | null {
  if (typeof message !== "string") return null;
  if (type === "user_message") return { role: "human", texts: [message] };
  return type === "agent_message" ? { role: "agent", texts: [message] } : null;
}

/** `messages` without its last `turns` messages of the person and all that followed each. */
function rolledBack(messages: readonly SessionMessage[], turns: unknown): SessionMessage[] {
  const typed = messages.flatMap(({ role }, index) => (role === "human" ? [index] : []));
  const count = typeof turns === "number" ? turns : 0;
  return count < 1 ? [...messages] : messages.slice(0, typed.at(-count) ?? 0);
}

/**
 * The messages of a Codex session, which hold the text as the app shows it: the items of a
 * paginated file, else the events of a legacy one, never both. Turns the person took back are left
 * out. The model's own view of the conversation, the `response_item` lines, is not read: there
 * Codex adds its instructions and the environment as further user messages.
 */
export function codexMessages(lines: readonly Json[]): SessionMessage[] {
  if (isSubagent(lines)) return [];
  const events = lines.flatMap(({ type, timestamp, payload }) =>
    type === "event_msg" && isObject(payload) ? [{ timestamp, payload }] : [],
  );
  const paginated = events.some(({ payload }) => itemMessage(payload) !== null);
  const stored = paginated ? itemMessage : legacyMessage;
  let messages: SessionMessage[] = [];
  for (const { timestamp, payload } of events) {
    if (payload.type === "thread_rolled_back") messages = rolledBack(messages, payload.num_turns);
    const message = stored(payload);
    if (message === null) continue;
    const { role, texts } = message;
    const shown = role === "agent" ? texts : texts.map((text) => typedText(unwrapped(text)));
    const text = shown.filter((part) => part !== "").join("\n\n");
    messages.push({ role, date: dayOf(timestamp), text });
  }
  return messages;
}
