// The turns of a Codex session file (`$CODEX_HOME/sessions/<yyyy>/<mm>/<dd>/rollout-….jsonl`), read
// for `sessionMessages` (L-4). The shape was read from files of Codex 0.118.0 to 0.155.0-alpha.9.2;
// Codex calls it no stable interface. Pure. docs/architecture/correction-loop.md, "Session readers".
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
 * Whether the file is an agent's: a subagent's `source` is an object, a person's session names the
 * program it was started in. What an agent's file calls the user is the agent that started it.
 */
const isSubagent = (lines: readonly Json[]): boolean => {
  const header = lines.find(({ type }) => type === "session_meta")?.payload;
  return isObject(header) && isObject(header.source);
};

/**
 * The messages of a Codex session: its `UserMessage` and `AgentMessage` items, which hold the text
 * as the app shows it. The model's own view of the conversation, the `response_item` lines, is not
 * read: there Codex adds its instructions and the environment as further user messages.
 */
export function codexMessages(lines: readonly Json[]): SessionMessage[] {
  if (isSubagent(lines)) return [];
  return lines.flatMap(({ type, timestamp, payload }): SessionMessage[] => {
    if (type !== "event_msg" || !isObject(payload) || payload.type !== "item_completed") return [];
    const { item } = payload;
    if (!isObject(item)) return [];
    const texts = objectsOf(item.content).flatMap(({ text }) =>
      typeof text === "string" ? [text] : [],
    );
    const date = dayOf(timestamp);
    if (item.type === "AgentMessage") return [{ role: "agent", date, text: texts.join("\n\n") }];
    if (item.type !== "UserMessage") return [];
    const typed = texts.map((text) => typedText(unwrapped(text))).filter((text) => text !== "");
    return [{ role: "human", date, text: typed.join("\n\n") }];
  });
}
