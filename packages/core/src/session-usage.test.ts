import { describe, expect, it } from "vitest";
import {
  UsageFileError,
  advisoryUsageLine,
  parseUsageFile,
  parseUsageRecords,
  sessionUsage,
  usageLine,
} from "./index.ts";
import type { AdvisoryUsage, UsageLine } from "./index.ts";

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

const dispatch = {
  schema: 2,
  callId: "12345678-9abc-4def-8123-456789abcdef",
  issue: 7,
  at: AT,
  provider: "local",
} as const;
const measured = {
  ...dispatch,
  measurement: "measured",
  model: "kev-1",
  input: 6,
  output: 1,
} as const satisfies AdvisoryUsage;
const unknown = {
  ...dispatch,
  callId: "12345678-9abc-4def-8123-456789abcdee",
  measurement: "unknown",
} as const satisfies AdvisoryUsage;

describe("mixed usage identities", () => {
  it("updates only the same harness/session and treats only the same call ID as a replay", () => {
    const second = { ...measured, callId: "12345678-9abc-4def-8123-456789abcded" };
    const zero = {
      ...measured,
      callId: "12345678-9abc-4def-8123-456789abcdec",
      provider: "typesafe",
      model: "jev-1.14.0",
      input: 0,
      output: 0,
    } as const;
    const replay = Object.fromEntries(Object.entries(measured).reverse());
    const text = [
      usageLine(line("same")),
      advisoryUsageLine(measured),
      usageLine(line("same", 3, "omp")),
      advisoryUsageLine(unknown),
      advisoryUsageLine(second),
      usageLine(line("same", 9)),
      advisoryUsageLine(measured),
      advisoryUsageLine(zero),
      JSON.stringify(replay),
    ].join("");
    const sessions = [line("same", 9), line("same", 3, "omp")];
    expect(parseUsageRecords(text, 7)).toEqual({
      sessions,
      calls: [measured, unknown, second, zero],
    });
    expect(parseUsageFile(text)).toEqual(sessions);
    expect(parseUsageFile(advisoryUsageLine(unknown), 7)).toEqual([]);
  });
});

describe("advisory usage rejection", () => {
  const marker = "private-marker";
  const invalid: [string, object][] = [
    ["unknown version", { schema: 3 }],
    ["legacy version", { schema: 1 }],
    ["fake harness", { harness: "advisory" }],
    ["bad ID", { callId: marker }],
    ["nil UUID", { callId: "00000000-0000-0000-0000-000000000000" }],
    ["noncanonical UUID", { callId: measured.callId.toUpperCase() }],
    ["zero issue", { issue: 0 }],
    ["fractional issue", { issue: 1.5 }],
    ["unsafe issue", { issue: 2 ** 53 }],
    ["local time", { at: "2026-12-04T10:00:00+01:00" }],
    ["invalid calendar date", { at: "2026-02-30T10:00:00Z" }],
    ["unbounded precision", { at: `2026-12-04T10:00:00.${"1".repeat(100)}Z` }],
    ["other provider", { provider: marker }],
    ["unknown measurement tag", { measurement: marker }],
    ["unknown with counts and model", { measurement: "unknown" }],
    ["private key", { [marker]: "value" }],
    ["private value", { state: marker }],
    ["extra cost", { cost: 0 }],
    ["extra cache field", { cacheRead: 0 }],
    ["prototype key", { ["__proto__"]: marker }],
    ["constructor key", { constructor: marker }],
  ];

  function rejects(value: object) {
    expect(issuesOf(() => advisoryUsageLine(value as AdvisoryUsage))).toEqual([
      "invalid advisory usage",
    ]);
    const text = `${usageLine(line("s"))}\n${JSON.stringify(value)}\n`;
    expect(issuesOf(() => parseUsageRecords(text))).toEqual(["line 3: invalid advisory usage"]);
    expect(issuesOf(() => parseUsageFile(text))).toEqual(["line 3: invalid advisory usage"]);
  }

  it("accepts the control on both sides of the boundary", () => {
    expect(parseUsageRecords(advisoryUsageLine(measured), 7).calls).toEqual([measured]);
  });

  it.each(invalid)("rejects %s without reflecting input", (_, patch) => {
    rejects({ ...measured, ...patch });
  });

  it.each(Object.keys(measured))("requires %s", (key) => {
    const value = { ...measured };
    Reflect.deleteProperty(value, key);
    rejects(value);
  });

  for (const key of ["input", "output"]) {
    it.each([-1, 0.1, 2 ** 53, "1", null])(`rejects invalid ${key} %s`, (value) => {
      rejects({ ...measured, [key]: value });
    });
  }

  it.each([
    "",
    "jev-latest",
    "JEV-PREVIEW",
    "kev-latest",
    "x".repeat(129),
    "do something",
    "m\nnext",
    "m\r",
    "m\u2028next",
    "m\u001b[0m",
    "=sum",
    "+formula",
    "-formula",
    "@formula",
    "m,x",
    "m=x",
    "m;x",
    "https://example.invalid",
    "example.invalid",
    "/tmp/file",
    "a\\b",
  ])("rejects unsafe model %#", (model) => {
    rejects({ ...measured, model });
  });

  it.each([{ input: 0 }, { output: 0 }, { model: "kev-1" }, { reason: marker }])(
    "forbids extra unknown-usage data %#",
    (patch) => {
      rejects({ ...unknown, ...patch });
    },
  );

  it("rejects hidden and inherited fields before serialization", () => {
    const hidden = Object.defineProperty({ ...measured }, marker, { value: 1 });
    const inherited = Object.create(measured) as AdvisoryUsage;
    for (const value of [hidden, inherited]) {
      expect(issuesOf(() => advisoryUsageLine(value))).toEqual(["invalid advisory usage"]);
    }
  });

  it.each([
    { ...measured, output: 2 },
    { ...measured, input: 7 },
    { ...measured, model: marker },
    { ...measured, issue: 8 },
    { ...measured, provider: "typesafe" },
    { ...measured, at: "2026-12-04T11:00:00Z" },
    { ...dispatch, measurement: "unknown" },
  ])("rejects conflicting reuse of the ID across intervening sessions %#", (changed) => {
    const text = advisoryUsageLine(measured) + usageLine(line("s")) + JSON.stringify(changed);
    expect(issuesOf(() => parseUsageRecords(text))).toEqual([
      "line 3: conflicting advisory call ID",
    ]);
    expect(issuesOf(() => parseUsageFile(text))).toEqual(["line 3: conflicting advisory call ID"]);
  });

  it("checks membership even for an unknown measurement after a good snapshot", () => {
    const text = usageLine(line("s")) + advisoryUsageLine(unknown);
    expect(issuesOf(() => parseUsageFile(text, 8))).toEqual([
      "line 2: advisory usage belongs to another ticket",
    ]);
  });

  it.each([
    ['"input":6', '"input":"private-marker","input":6'],
    ['"input":6', '"inpu\\u0074":4,"input":6'],
    ['"output":1', '"output":{"private-marker":true},"output":1'],
    ['"input":6', '"input":6.0000000000000001'],
    ['"output":1', '"output":1.0000000000000001'],
    ['"issue":7', '"issue":7.0000000000000001'],
    ['"schema":2', '"schema":2.0000000000000001'],
  ])("rejects lossy JSON before a replay can hide the difference %#", (original, changed) => {
    const good = advisoryUsageLine(measured);
    const bad = good.replace(original, changed);
    expect(issuesOf(() => parseUsageRecords(good + bad, 7))).toEqual([
      "line 2: invalid advisory usage",
    ]);
  });

  it("does not mistake an underflowing negative count for a reported zero", () => {
    const good = advisoryUsageLine({ ...measured, input: 0 });
    const bad = good.replace('"input":0', '"input":-1e-400');
    expect(issuesOf(() => parseUsageFile(good + bad, 7))).toEqual([
      "line 2: invalid advisory usage",
    ]);
  });

  it("accepts a single escaped field name and whitespace around integer values", () => {
    const text = advisoryUsageLine(measured).replace('"input":6', '"inpu\\u0074" :  6 ');
    expect(parseUsageRecords(text, 7).calls).toEqual([measured]);
  });

  it.each(["provider", "input", "output", "issue", "model"])(
    "keeps malformed schema-1 calls with %s out of reflective diagnostics",
    (key) => {
      rejects({ schema: 1, [key]: measured[key as keyof typeof measured], [marker]: "value" });
    },
  );

  it("bounds diagnostics for large untrusted fields and repeated invalid lines", () => {
    const raw = JSON.stringify({ ...measured, [marker.repeat(1000)]: marker });
    const problems = issuesOf(() => parseUsageFile(`${raw}\n`.repeat(1000)));
    expect(problems.join("\n")).not.toContain(marker);
    expect(problems.join("\n").length).toBeLessThan(1024);
    expect(problems.at(-1)).toMatch(/^line \d+: further problems omitted$/);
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
