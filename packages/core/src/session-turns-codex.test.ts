import { describe, expect, it } from "vitest";
import { sessionMessages } from "./index.ts";

const AT = "2026-12-03T08:00:00.000Z";
const line = (type: string, payload: object) => ({ timestamp: AT, type, payload });
const item = (value: object) => line("event_msg", { type: "item_completed", item: value });
const typed = (text: string) => item({ type: "UserMessage", content: [{ type: "text", text }] });
const answered = (text: string) =>
  item({ type: "AgentMessage", content: [{ type: "Text", text }], phase: "final_answer" });
const forModel = (role: string, ...texts: string[]) =>
  line("response_item", {
    type: "message",
    role,
    content: texts.map((text) => ({ type: "input_text", text })),
  });

const read = (lines: readonly object[], source: unknown = "cli") =>
  sessionMessages(
    "codex",
    [line("session_meta", { id: "x", source }), ...lines]
      .map((each) => JSON.stringify(each))
      .join("\n"),
  )
    .filter(({ text }) => text !== "")
    .map(({ role, date, text }) => [role, date, text]);

describe("sessionMessages: Codex", () => {
  it("gives the typed turns and the agent's text without the context Codex adds", () => {
    expect(
      read([
        forModel("developer", "permissions"),
        forModel(
          "user",
          "# AGENTS.md instructions",
          "<environment_context>x</environment_context>",
        ),
        forModel("user", "Sort it"),
        typed("Sort it"),
        item({ type: "Reasoning", summary_text: ["x"] }),
        item({ type: "CommandExecution", aggregated_output: "x" }),
        line("event_msg", { type: "token_count" }),
        answered("Sorted"),
        forModel("assistant", "Sorted"),
        typed("Again"),
      ]),
    ).toEqual([
      ["human", "2026-12-03", "Sort it"],
      ["agent", "2026-12-03", "Sorted"],
      ["human", "2026-12-03", "Again"],
    ]);
  });

  it("takes only the request of a message Codex's apps wrapped with files or an editor's context", () => {
    const wrap = (heading: string) =>
      `# ${heading}:\n\n## a.png: /x/a.png\n\n## My request for Codex:\nMake it blue\n`;
    expect(
      read([
        typed(wrap("Files mentioned by the user")),
        typed(wrap("Context from my IDE setup")),
        typed("# Files mentioned by the user:\n\n## a.png: /x/a.png\n"),
        typed("# My own heading\n\ntext"),
      ]).map(([, , text]) => text),
    ).toEqual(["Make it blue", "Make it blue", "# My own heading\n\ntext"]);
  });

  it("reads nothing of a subagent's file, whose user is the agent that started it", () => {
    expect(read([typed("Do it")], { subagent: { thread_spawn: {} } })).toEqual([]);
  });
});
