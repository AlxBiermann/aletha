import { describe, expect, it } from "vitest";
import { UsageFileError, parseUsageFile, sessionUsage, usageLine } from "./index.ts";
import type { UsageLine } from "./index.ts";

/** A Claude Code transcript: one message in two lines, a synthetic error, a broken line, two models. */
const CLAUDE_TRANSCRIPT = [
  '{"type":"user","sessionId":"s-claude","message":{"role":"user","content":"probe"}}',
  '{"type":"assistant","sessionId":"s-claude","message":{"id":"msg_1","model":"claude-opus-5-5","role":"assistant","content":[{"type":"text","text":"a"}],"usage":{"input_tokens":10,"output_tokens":5,"cache_read_input_tokens":100,"cache_creation_input_tokens":40}}}',
  '{"type":"assistant","sessionId":"s-claude","message":{"id":"msg_1","model":"claude-opus-5-5","role":"assistant","content":[{"type":"tool_use","name":"Read"}],"usage":{"input_tokens":10,"output_tokens":7,"cache_read_input_tokens":100,"cache_creation_input_tokens":40}}}',
  '{"type":"assistant","sessionId":"s-claude","message":{"id":"msg_2","model":"<synthetic>","role":"assistant","content":[],"usage":{"input_tokens":0,"output_tokens":0,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}',
  "not json at all",
  '{"type":"assistant","sessionId":"s-claude","message":{"id":"msg_3","model":"claude-haiku-4-5","role":"assistant","content":[],"usage":{"input_tokens":3,"output_tokens":2,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}',
  '{"type":"assistant","sessionId":"s-claude","message":{"id":"msg_4","model":"claude-opus-5-5","role":"assistant","content":[],"usage":{"input_tokens":1,"output_tokens":20,"cache_read_input_tokens":200,"cache_creation_input_tokens":0}}}',
].join("\n");

/** An omp session file: assistant messages on two branches, a model_usage entry, a broken line, a tool result. */
const OMP_SESSION = [
  '{"type":"session","v":3,"id":"s-omp","cwd":"/workspace"}',
  '{"type":"message","id":"m1","parentId":null,"message":{"role":"user","content":[{"type":"text","text":"probe"}]}}',
  '{"type":"message","id":"m2","parentId":"m1","message":{"role":"assistant","provider":"anthropic","model":"claude-opus-5-5","content":[],"usage":{"input":4,"output":227,"cacheRead":32150,"cacheWrite":11494,"totalTokens":43875,"cost":{"input":0.000016,"output":0.00454,"cacheRead":0.00643,"cacheWrite":0.091952,"total":0.102938}}}}',
  '{"type":"model_usage","id":"u1","parentId":"m2","purpose":"title","provider":"anthropic","model":"claude-haiku-4-5","usage":{"input":911,"output":6,"cacheRead":0,"cacheWrite":0,"totalTokens":917,"cost":{"input":0.000911,"output":0.00003,"cacheRead":0,"cacheWrite":0,"total":0.000941}}}',
  '{"broken":',
  '{"type":"message","id":"m3","parentId":"m1","message":{"role":"assistant","provider":"anthropic","model":"claude-opus-5-5","content":[],"usage":{"input":6,"output":73,"cacheRead":43644,"cacheWrite":0,"totalTokens":43723,"cost":{"input":0.00003,"output":0.00146,"cacheRead":0.0087288,"cacheWrite":0,"total":0.0102188}}}}',
  '{"type":"message","id":"m4","parentId":"m3","message":{"role":"toolResult","toolName":"read","content":[],"usage":{"input":999,"output":999,"cacheRead":0,"cacheWrite":0}}}',
].join("\n");

function issuesOf(run: () => unknown): readonly string[] {
  try {
    run();
  } catch (error) {
    if (error instanceof UsageFileError) return error.issues;
    throw error;
  }
  throw new Error("expected a UsageFileError");
}

const AT = "2026-12-04T10:00:00.000Z";
const line = (session: string, input = 1, harness: UsageLine["harness"] = "claude"): UsageLine => ({
  schema: 1,
  session,
  harness,
  at: AT,
  models: [{ model: "m", input, output: 2, cacheRead: 3, cacheWrite: 4, cost: null }],
});

describe("sessionUsage: Claude Code transcript", () => {
  it("sums each message once (its last line), per model in order of first use, without cost", () => {
    expect(sessionUsage("claude", CLAUDE_TRANSCRIPT)).toEqual([
      {
        model: "claude-opus-5-5",
        input: 11,
        output: 27,
        cacheRead: 300,
        cacheWrite: 40,
        cost: null,
      },
      { model: "claude-haiku-4-5", input: 3, output: 2, cacheRead: 0, cacheWrite: 0, cost: null },
    ]);
  });

  it("skips calls without tokens, lines of another shape and lines that are no JSON", () => {
    const text = [
      '{"type":"assistant","message":{"id":"a","model":"<synthetic>","usage":{"input_tokens":0,"output_tokens":0}}}',
      '{"type":"assistant","message":{"id":"b","usage":{"input_tokens":5}}}',
      '{"type":"assistant","message":{"id":"c","model":"x","usage":"many"}}',
      '{"type":"user","message":{"model":"x","usage":{"input_tokens":5}}}',
      "[1,2]",
      "{",
      "",
    ].join("\n");
    expect(sessionUsage("claude", text)).toEqual([]);
  });

  it("reads a count that is no non-negative integer as 0", () => {
    const text =
      '{"type":"assistant","message":{"id":"a","model":"x","usage":{"input_tokens":-3,"output_tokens":2.5,"cache_read_input_tokens":"9","cache_creation_input_tokens":4}}}';
    expect(sessionUsage("claude", text)).toEqual([
      { model: "x", input: 0, output: 0, cacheRead: 0, cacheWrite: 4, cost: null },
    ]);
  });

  it("takes Claude Code's own totals and costs from a cost-state line after the last call", () => {
    const state = JSON.stringify({
      type: "cost-state",
      hasUnknownModelCost: false,
      modelUsage: {
        "claude-opus-5-5": {
          inputTokens: 11,
          outputTokens: 27,
          cacheReadInputTokens: 300,
          cacheCreationInputTokens: 40,
          thinkingTokens: 9,
          costUSD: 0.25,
        },
        "claude-haiku-5-5": { inputTokens: 3542, outputTokens: 1205, costUSD: 0.0009567 },
        "claude-unused": { inputTokens: 0, outputTokens: 0, costUSD: 0 },
      },
    });
    expect(sessionUsage("claude", `${CLAUDE_TRANSCRIPT}\n${state}\n`)).toEqual([
      {
        model: "claude-opus-5-5",
        input: 11,
        output: 27,
        cacheRead: 300,
        cacheWrite: 40,
        cost: 0.25,
      },
      {
        model: "claude-haiku-5-5",
        input: 3542,
        output: 1205,
        cacheRead: 0,
        cacheWrite: 0,
        cost: 0.0009567,
      },
    ]);
    const unknown = state.replace('"hasUnknownModelCost":false', '"hasUnknownModelCost":true');
    expect(sessionUsage("claude", `${CLAUDE_TRANSCRIPT}\n${unknown}`)[0]?.cost).toBeNull();
  });

  it("ignores a cost-state line that a later call follows: the session went on after it", () => {
    const state = '{"type":"cost-state","modelUsage":{"old-model":{"inputTokens":5,"costUSD":1}}}';
    expect(sessionUsage("claude", `${state}\n${CLAUDE_TRANSCRIPT}`)).toEqual(
      sessionUsage("claude", CLAUDE_TRANSCRIPT),
    );
  });
});

describe("sessionUsage: omp session file", () => {
  it("sums assistant messages and model_usage entries per model, with the reported cost", () => {
    const [opus, haiku] = sessionUsage("omp", OMP_SESSION);
    expect(opus).toMatchObject({
      model: "claude-opus-5-5",
      input: 10,
      output: 300,
      cacheRead: 75794,
      cacheWrite: 11494,
    });
    expect(opus?.cost).toBeCloseTo(0.1131568, 10);
    expect(haiku).toEqual({
      model: "claude-haiku-4-5",
      input: 911,
      output: 6,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0.000941,
    });
  });

  it("gives a model no cost when one of its calls reported none, and ignores other roles", () => {
    const text = [
      '{"type":"message","message":{"role":"assistant","model":"x","usage":{"input":1,"output":1,"cost":{"total":0.5}}}}',
      '{"type":"model_usage","model":"x","usage":{"input":1,"output":1}}',
      '{"type":"message","message":{"role":"user","model":"y","usage":{"input":7}}}',
      '{"type":"custom","model":"z","usage":{"input":7}}',
    ].join("\n");
    expect(sessionUsage("omp", text)).toEqual([
      { model: "x", input: 2, output: 2, cacheRead: 0, cacheWrite: 0, cost: null },
    ]);
  });

  it("leaves out what a forked or moved file copied from its parent session", () => {
    const fork = [
      '{"type":"session","id":"s-fork","parentSession":"s-omp","timestamp":"2026-12-04T10:00:00.000Z"}',
      '{"type":"message","timestamp":"2026-12-04T09:59:00.000Z","message":{"role":"assistant","model":"x","usage":{"input":100,"output":100,"cost":{"total":1}}}}',
      '{"type":"model_usage","timestamp":"2026-12-04T09:58:00.000Z","model":"x","usage":{"input":100,"cost":{"total":1}}}',
      '{"type":"message","timestamp":"2026-12-04T10:01:00.000Z","message":{"role":"assistant","model":"x","usage":{"input":3,"output":4,"cost":{"total":0.5}}}}',
    ].join("\n");
    expect(sessionUsage("omp", fork)).toEqual([
      { model: "x", input: 3, output: 4, cacheRead: 0, cacheWrite: 0, cost: 0.5 },
    ]);
    const own = fork.replace(',"parentSession":"s-omp"', "");
    expect(sessionUsage("omp", own)[0]?.input).toBe(203);
  });
});

describe("usage file", () => {
  it("writes one valid line per session and reads it back", () => {
    const text = usageLine(line("s1"));
    expect(text.endsWith("}\n")).toBe(true);
    expect(parseUsageFile(text)).toEqual([line("s1")]);
  });

  it("keeps the last line of each session, in the order of its first line, across harnesses", () => {
    const text = [line("s1"), line("s2"), line("s1", 9), line("s1", 5, "omp")]
      .map(usageLine)
      .join("");
    expect(parseUsageFile(text)).toEqual([line("s1", 9), line("s2"), line("s1", 5, "omp")]);
  });

  it("refuses a line that is no JSON or breaks the schema, by line number", () => {
    const good = usageLine(line("s1"));
    const bad = JSON.stringify({ ...line("s2"), harness: "cursor", extra: 1 });
    expect(issuesOf(() => parseUsageFile(`${good}{\n${bad}\n\n${good}`))).toEqual([
      "line 2: not JSON",
      expect.stringMatching(/^line 3: harness: /),
      "line 3: extra: unknown key",
    ]);
  });

  it("refuses to write a negative count or a time that is no ISO date-time", () => {
    const model = { model: "m", input: 1, output: -1, cacheRead: 0, cacheWrite: 0, cost: null };
    const negative = { ...line("s1"), models: [model] };
    expect(issuesOf(() => usageLine(negative))).toEqual([
      expect.stringMatching(/^models\.0\.output: /),
    ]);
    expect(issuesOf(() => usageLine({ ...line("s1"), at: "yesterday" }))).toEqual([
      expect.stringMatching(/^at: /),
    ]);
    expect(issuesOf(() => parseUsageFile("not json\n"))).toEqual(["line 1: not JSON"]);
  });
});
