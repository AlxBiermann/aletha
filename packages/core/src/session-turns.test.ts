import { describe, expect, it } from "vitest";
import {
  TRANSCRIPT_MAX_BYTES,
  TRANSCRIPT_MAX_TURNS,
  TRANSCRIPT_TEXT_MAX_BYTES,
  normalizeSession,
  parseTranscriptSession,
  sessionMessages,
  transcriptTextBytes,
} from "./index.ts";
import type { SessionHarness } from "./index.ts";

const ID = "0f8e2c4a-7b1d-4e3f-9a2b-5c6d7e8f9a0b";
const AT = "2026-12-01T23:59:59.000Z";
const file = (lines: readonly object[]) => lines.map((line) => JSON.stringify(line)).join("\n");
const text = (value: string) => ({ type: "text", text: value });

/** Lines that follow each other: each gets an id and the one before it as its parent. */
const chain = (lines: readonly object[], id: string, parent: string) =>
  lines.map((line, i) => ({
    [id]: `n${String(i)}`,
    [parent]: i === 0 ? null : `n${String(i - 1)}`,
    timestamp: AT,
    ...line,
  }));

const claude = (...lines: object[]) =>
  sessionMessages("claude", file(chain(lines, "uuid", "parentUuid")));
const user = (content: unknown, more: object = {}) => ({
  type: "user",
  message: { content },
  ...more,
});
const agent = (id: string, content: unknown, more: object = {}) => ({
  type: "assistant",
  message: { id, content },
  ...more,
});
const omp = (...lines: object[]) => sessionMessages("omp", file(chain(lines, "id", "parentId")));
const said = (role: string, content: unknown, more: object = {}) => ({
  type: "message",
  message: { role, content, ...more },
});
const human = (value: string) => ({ role: "human" as const, date: "2026-12-01", text: value });
const answer = (value: string) => ({ role: "agent" as const, date: "2026-12-01", text: value });
const typedOf = (messages: ReturnType<typeof claude>) =>
  messages.filter((message) => message.text !== "");

describe("sessionMessages: Claude Code", () => {
  it("keeps the words after an element's name a person mentions, and drops a block that starts with a cut one", () => {
    const mention = "No! The <channel> element of the feed must stay.";
    expect(claude(user(mention))).toEqual([human(mention)]);
    expect(typedOf(claude(user([text("<system-reminder>\ncut"), text("Mine")])))).toEqual([
      human("Mine"),
    ]);
  });

  it("reads what a person typed while the agent worked, and no other queued command", () => {
    const queued = (prompt: unknown, more: object = {}) => ({
      type: "attachment",
      attachment: { type: "queued_command", prompt, commandMode: "prompt", ...more },
    });
    expect(
      claude(
        user("One"),
        queued("No, stop.", { origin: { kind: "human" } }),
        queued([text("Never.")]),
        queued("x", { isMeta: true }),
        queued("x", { origin: { kind: "channel" } }),
        queued("x", { commandMode: "task-notification" }),
        { type: "attachment", attachment: { type: "todo", prompt: "x" } },
      ),
    ).toEqual([human("One"), human("No, stop."), human("Never.")]);
  });

  it("keeps a turn that starts with a bare tag, and gives no date past the year 9999", () => {
    const [turn] = claude(user("<channel> is missing", { timestamp: "+010000-01-01T00:00:00Z" }));
    expect(turn).toEqual({ role: "human", date: null, text: "<channel> is missing" });
  });

  it("goes on with the entry before it where a parent is not in the file", () => {
    expect(claude(user("One"), agent("m1", "A"), user("Two", { parentUuid: "gone" }))).toEqual([
      human("One"),
      answer("A"),
      human("Two"),
    ]);
  });

  it("gives the typed turns and the visible text in order, a message's blocks as one", () => {
    const messages = claude(
      user("One"),
      agent("m1", [{ type: "thinking", thinking: "x" }]),
      agent("m1", [text("A")]),
      agent("m1", [{ type: "tool_use", name: "Read" }]),
      user([{ type: "tool_result", content: "x" }, text("x")]),
      agent("m1", [text("B")]),
      user([text("Two"), { type: "image" }, text("Three")]),
    );
    expect(messages).toEqual([human("One"), answer("A\n\nB"), human("Two\n\nThree")]);
  });

  it.each([
    ["a reminder", "<system-reminder>x</system-reminder>", {}],
    ["a slash command", "<command-name>/x</command-name>\n<command-args>y</command-args>", {}],
    ["a command's output", "<local-command-stdout>x</local-command-stdout>", {}],
    ["a shell line", "<bash-input>ls</bash-input><bash-stdout>x</bash-stdout>", {}],
    ["hook output", "<user-prompt-submit-hook>x</user-prompt-submit-hook>", {}],
    ["a pasted file", '<pasted_content file="a">x</pasted_content>', {}],
    ["the open file of an editor", "<ide_opened_file>x</ide_opened_file>", {}],
    ["an element without its end", "<system-reminder>x", {}],
    ["an interruption", "[Request interrupted by user for tool use]", {}],
    ["an expanded skill", "x", { isMeta: true }],
    ["a summary", "x", { isCompactSummary: true }],
    ["a notification", "x", { origin: { kind: "task-notification" } }],
    ["a subagent's line", "x", { isSidechain: true }],
  ])("leaves out %s", (_name, content, more) => {
    expect(typedOf(claude(user("Mine"), user(content, more)))).toEqual([human("Mine")]);
  });

  it("keeps the words around what the harness added to them", () => {
    const [message] = claude(user("Do <system-reminder>x\ny</system-reminder>it for a < b."));
    expect(message?.text).toBe("Do it for a < b.");
  });

  it("follows the conversation over a compaction and leaves a branch the person went back from", () => {
    const lines = [
      { uuid: "a", parentUuid: null, ...user("One") },
      { uuid: "b", parentUuid: "a", ...user("Left") },
      { uuid: "c", parentUuid: "a", ...user("Two") },
      { uuid: "d", parentUuid: null, logicalParentUuid: "c", type: "system" },
      { uuid: "e", parentUuid: "d", ...user("Three") },
      { type: "cost-state" },
    ];
    const messages = sessionMessages("claude", `${file(lines)}\nnot json\n[1]\n`);
    expect(messages.map((message) => message.text)).toEqual(["One", "Two", "Three"]);
    expect(messages[0]?.date).toBeNull();
  });
});

describe("sessionMessages: omp", () => {
  it("gives what the person typed or steered, and the agent's text, on the active branch", () => {
    const lines = chain(
      [
        said("user", [text("One")], { attribution: "user" }),
        said("assistant", [{ type: "thinking", thinking: "x" }, text("A"), { type: "toolCall" }]),
        said("toolResult", [text("x")]),
        said("user", [text("Left")], { attribution: "user" }),
        { ...said("user", "Two", { attribution: "user", steering: true }), parentId: "n2" },
      ],
      "id",
      "parentId",
    );
    const all = [{ type: "title" }, { type: "session", id: "s", version: 3 }, ...lines];
    expect(sessionMessages("omp", file(all))).toEqual([human("One"), answer("A"), human("Two")]);
  });

  it.each([
    ["an agent's message", said("user", "x", { attribution: "agent" })],
    ["a synthetic one", said("user", "x", { synthetic: true })],
    ["a developer message", said("developer", "x")],
    ["a shell run", said("bashExecution", "x")],
    ["an extension's message", { type: "custom_message", content: "x", attribution: "user" }],
    ["an attachment", said("user", [text('<attachment name="a">x</attachment>')])],
  ])("leaves out %s", (_name, line) => {
    expect(typedOf(omp(said("user", "Mine"), line))).toEqual([human("Mine")]);
  });
});

/** The normalized session of `messages`, parsed by the reader of the analysis. */
function normalized(
  messages: Parameters<typeof normalizeSession>[0]["messages"],
  redact = (value: string) => ({ text: value, count: 0 }),
  harness: SessionHarness = "omp",
) {
  const session = normalizeSession({ harness, session: ID, messages, redact });
  if (session === null) throw new Error("no session");
  return { ...session, parsed: parseTranscriptSession(session.json) };
}

describe("normalizeSession", () => {
  it("writes a session the parser accepts, of the agent's messages in a row only the last", () => {
    const messages = [
      human("One"),
      answer("A"),
      human(" \n"),
      answer("B"),
      human("Two"),
      answer("C"),
    ];
    const { parsed, turns, humanTurns } = normalized(messages);
    expect(parsed).toMatchObject({ schema: 1, harness: "omp", session: ID });
    expect(parsed.turns.map(({ turn, text: said_ }) => [turn, said_])).toEqual([
      [1, "One"],
      [2, "B"],
      [3, "Two"],
      [4, "C"],
    ]);
    expect([turns, humanTurns]).toEqual([4, 2]);
  });

  it("cuts a long turn after a whole word, with a mark, at the encoded length", () => {
    for (const word of ["word ", 'quote" ', "\u00fcber\n", "\u{1F600}\u{1F600} ", "\u0001x "]) {
      const { parsed, cut } = normalized([human(word.repeat(2_000)), human("short")]);
      const [long, short] = parsed.turns.map((turn) => turn.text);
      expect(cut).toBe(1);
      expect(short).toBe("short");
      expect(long?.endsWith(`${word.trim()} […]`)).toBe(true);
      const size = transcriptTextBytes(long ?? "");
      expect(size).toBeLessThanOrEqual(TRANSCRIPT_TEXT_MAX_BYTES);
      expect(size).toBeGreaterThan(TRANSCRIPT_TEXT_MAX_BYTES - 32);
    }
    const [turn] = normalized([human("x".repeat(5_000))]).parsed.turns;
    expect(turn?.text).toMatch(/^x{2000,} \[…\]$/);
  });

  it("keeps the last turns of a long session under their own numbers", () => {
    const messages = Array.from({ length: 600 }, (_, i) => human(`turn ${String(i + 1)}`));
    const { parsed, dropped } = normalized(messages);
    expect(parsed.turns).toHaveLength(TRANSCRIPT_MAX_TURNS);
    expect(parsed.turns.at(-1)).toMatchObject({ turn: 600, text: "turn 600" });
    expect(dropped).toBe(600 - TRANSCRIPT_MAX_TURNS);
  });

  it("stays within the size of a session when every turn is at its limit", () => {
    const messages = Array.from({ length: 600 }, () => human("x".repeat(3_000)));
    const { json, parsed, dropped, cut } = normalized(messages);
    expect(json.length).toBeLessThanOrEqual(TRANSCRIPT_MAX_BYTES);
    expect(parsed.turns.length + dropped).toBe(600);
    expect(cut).toBe(parsed.turns.length);
  });

  it("replaces secrets before it cuts, so no part of one is left", () => {
    const secret = `key-${"s".repeat(400)}`;
    const redact = (value: string) => ({
      text: value.replaceAll(secret, "[redacted]"),
      count: value.split(secret).length - 1,
    });
    const messages = [human(`${"a ".repeat(900)}${secret} ${"b ".repeat(900)}`), answer(secret)];
    const { json, redacted } = normalized(messages, redact);
    expect(json).not.toContain("key-s");
    expect(json).toContain("[redacted]");
    expect(redacted).toBe(2);
  });

  it("takes characters the format refuses, and a line without a time", () => {
    const { parsed } = normalized([human("a\0b\uD800c"), { ...human("next"), date: null }]);
    expect(parsed.turns.map((turn) => [turn.date, turn.text])).toEqual([
      ["2026-12-01", "ab\uFFFDc"],
      ["2026-12-01", "next"],
    ]);
  });

  it("gives none without a turn a person typed", () => {
    const messages = [answer("A"), human(" ")];
    const redact = (value: string) => ({ text: value, count: 0 });
    expect(normalizeSession({ harness: "omp", session: ID, messages, redact })).toBeNull();
  });
});
