import { describe, expect, it } from "vitest";
import { sessionUsage, usageLine } from "./index.ts";

// Synthetic sessions in the shape Codex 0.153.4 writes; no real session is in the repository.

/** Input tokens with the cached ones, the cached ones, output tokens. */
type Counts = readonly [input: number, cached: number, output: number];

const at = (time: string) => `2026-12-05T09:${time}Z`;
const line = (time: string, type: string, payload: object) =>
  JSON.stringify({ timestamp: at(time), type, payload });
const usageOf = ([input, cached, output]: Counts) => ({
  input_tokens: input,
  cached_input_tokens: cached,
  output_tokens: output,
  reasoning_output_tokens: 0,
  total_tokens: input + output,
});
const count = (time: string, total: Counts, last: Counts) =>
  line(time, "event_msg", {
    type: "token_count",
    info: { total_token_usage: usageOf(total), last_token_usage: usageOf(last) },
  });
const turn = (time: string, model: string) => line(time, "turn_context", { model, cwd: "/w" });
const head = (time: string, source: unknown) =>
  line(time, "session_meta", { id: "s", cwd: "/w", timestamp: at(time), source });

const MAIN = [
  head("00:00.000", "cli"),
  turn("00:01.000", "gpt-a"),
  line("00:02.000", "event_msg", { type: "token_count", info: null }),
  count("00:05.000", [1000, 400, 50], [1000, 400, 50]),
  // Codex repeats an event with the same totals.
  count("00:05.100", [1000, 400, 50], [1000, 400, 50]),
  "not json",
  count("00:09.000", [2500, 1600, 90], [1500, 1200, 40]),
  turn("01:00.000", "gpt-b"),
  line("01:01.000", "a_later_kind", { type: "unknown" }),
  count("01:05.000", [3000, 1700, 100], [500, 100, 10]),
];
/** A subagent: its parent's turn copied in one write, then its own calls on its parent's total. */
const COPY = [
  head("02:00.000", { subagent: { thread_spawn: { parent_thread_id: "p" } } }),
  turn("02:00.010", "gpt-a"),
  count("02:00.010", [1000, 400, 50], [1000, 400, 50]),
  count("02:00.012", [2500, 1600, 90], [1500, 1200, 40]),
];
const CHILD = [
  ...COPY,
  turn("02:02.000", "gpt-b"),
  count("02:06.000", [3300, 1900, 120], [800, 300, 30]),
  count("02:09.000", [4000, 2300, 130], [700, 400, 10]),
];
const usage = (lines: readonly string[]) => sessionUsage("codex", lines.join("\n"));

describe("codex usage", () => {
  it("codex usage counts each rise of the cumulative total once, for the model of its turn", () => {
    const models = usage(MAIN);
    expect(models).toEqual([
      { model: "gpt-a", input: 900, output: 90, cacheRead: 1600, cacheWrite: 0, cost: null },
      { model: "gpt-b", input: 400, output: 10, cacheRead: 100, cacheWrite: 0, cost: null },
    ]);
    const written = usageLine({
      schema: 1,
      session: "s",
      harness: "codex",
      at: "2026-12-05T10:00:00Z",
      models,
    });
    expect(written).toContain('"harness":"codex"');
  });

  it("codex usage of a subagent is its own calls, not the history copied from its parent", () => {
    expect(usage(CHILD)).toEqual([
      { model: "gpt-b", input: 800, output: 40, cacheRead: 700, cacheWrite: 0, cost: null },
    ]);
  });

  it("codex usage survives a context window that ran over, which sets the totals to zero", () => {
    const over = [
      ...MAIN,
      count("01:10.000", [0, 0, 0], [0, 0, 0]),
      count("01:20.000", [700, 200, 30], [700, 200, 30]),
      count("01:30.000", [1500, 900, 50], [800, 700, 20]),
    ];
    expect(usage(over)).toEqual([
      { model: "gpt-a", input: 900, output: 90, cacheRead: 1600, cacheWrite: 0, cost: null },
      { model: "gpt-b", input: 1000, output: 60, cacheRead: 1000, cacheWrite: 0, cost: null },
    ]);
    // Any other fall still refuses the file.
    expect(() => usage([...over, count("01:40.000", [1, 0, 0], [1, 0, 0])])).toThrow("fall");
  });

  it("codex usage without a token count is none, whatever else the file holds", () => {
    expect(usage(MAIN.slice(0, 3))).toEqual([]);
    expect(usage([])).toEqual([]);
  });

  it.each([
    ["a cumulative count that falls", [...MAIN, count("02:00.000", [9, 0, 9], [9, 0, 9])], "fall"],
    [
      "more cached than input tokens",
      [...MAIN, count("02:00.000", [4000, 9000, 200], [1000, 0, 100])],
      "more cached tokens than input",
    ],
    [
      "cached tokens that grow faster than the input",
      [...MAIN, count("02:00.000", [3100, 2000, 200], [100, 0, 100])],
      "grow faster",
    ],
    ["a count before any model", [MAIN[0] ?? "", MAIN[3] ?? ""], "names its model"],
    ["a subagent's file whose lines all have one time", COPY, "cannot be told from its parent's"],
  ])("codex usage refuses %s", (_what, lines, message) => {
    expect(() => usage(lines)).toThrow(message);
  });
});
