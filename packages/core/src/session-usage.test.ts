import { describe, expect, it } from "vitest";
import {
  UsageFileError,
  parseUsageFile,
  sessionUsage,
  usageLine,
  withSessionLine,
} from "./index.ts";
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
});

describe("usage file", () => {
  it("writes one valid line per session and reads it back", () => {
    const text = usageLine(line("s1"));
    expect(text.endsWith("}\n")).toBe(true);
    expect(parseUsageFile(text)).toEqual([line("s1")]);
  });

  it("replaces a session's line in its place, appends a new session, keeps the others", () => {
    const first = withSessionLine(null, line("s1"));
    const both = withSessionLine(first, line("s2"));
    const again = withSessionLine(both, line("s1", 9));
    expect(parseUsageFile(again)).toEqual([line("s1", 9), line("s2")]);
    expect(parseUsageFile(withSessionLine(again, line("s1", 9, "omp")))).toHaveLength(3);
  });

  it("refuses a line that is no JSON, breaks the schema, or repeats a session, by line number", () => {
    const good = usageLine(line("s1"));
    const bad = JSON.stringify({ ...line("s2"), harness: "cursor", extra: 1 });
    expect(issuesOf(() => parseUsageFile(`${good}{\n${bad}\n\n${good}`))).toEqual([
      "line 2: not JSON",
      expect.stringMatching(/^line 3: harness: /),
      "line 3: extra: unknown key",
      "line 5: session s1 is listed twice",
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
    expect(issuesOf(() => withSessionLine("not json\n", line("s1")))).toEqual(["line 1: not JSON"]);
  });
});
