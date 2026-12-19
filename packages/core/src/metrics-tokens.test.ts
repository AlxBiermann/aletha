import { describe, expect, it } from "vitest";
import type { AdvisoryUsage } from "./advisory-usage.ts";
import { changeTokens, tokensByModelCell, tokensLine, windowTokens } from "./metrics-tokens.ts";
import type { ModelUsage } from "./session-usage.ts";

function model(name: string, tokens: number, cost: number | null): ModelUsage {
  return { model: name, input: tokens, output: 0, cacheRead: 0, cacheWrite: 0, cost };
}

function line(session: string, models: readonly ModelUsage[], harness = "omp"): string {
  const at = "2026-12-05T10:00:00.000Z";
  return `${JSON.stringify({ schema: 1, session, harness, at, models })}\n`;
}

const files = (...texts: string[]) => texts.map((text, index) => ({ issue: index + 1, text }));

describe("the tokens of a change", () => {
  it("token sums: every count, the last line per session, every session of every file", () => {
    const counts = { model: "opus", input: 1, output: 20, cacheRead: 300, cacheWrite: 4000 };
    const first = [
      line("s1", [{ ...counts, cost: 0.5 }]),
      line("s1", [{ ...counts, input: 2, cost: 1.25 }]),
      line("s2", [model("sonnet", 10, 0.1), model("opus", 5, 0.05)], "claude"),
    ].join("");
    const second = line("s3", [model("haiku", 7, 0.001)]);
    expect(changeTokens(files(first, second))).toEqual({
      total: 4322 + 10 + 5 + 7,
      byModel: [
        { model: "opus", tokens: 4322 + 5 },
        { model: "sonnet", tokens: 10 },
        { model: "haiku", tokens: 7 },
      ],
      cost: 1.401,
    });
  });

  it("token cost is null when one model of one session has none", () => {
    const text = line("s1", [model("opus", 3, 0.2)]) + line("s2", [model("opus", 4, null)]);
    expect(changeTokens(files(text))).toEqual({
      total: 7,
      byModel: [{ model: "opus", tokens: 7 }],
      cost: null,
    });
  });

  it("no tokens without a session: no file, an empty one, an invalid one", () => {
    expect(changeTokens([])).toBeNull();
    expect(changeTokens(files(""))).toBeNull();
    expect(changeTokens(files("not json\n"))).toBeNull();
    expect(changeTokens(files("not json\n", line("s1", [model("opus", 2, null)])))).toMatchObject({
      total: 2,
    });
  });

  it("a session that used no model counts as zero tokens, not as none", () => {
    expect(changeTokens(files(line("s1", [])))).toEqual({ total: 0, byModel: [], cost: 0 });
  });

  it("token cost: summed without float noise, rounded half up to four decimals", () => {
    const cost = (...costs: number[]) =>
      changeTokens(
        files(
          line(
            "s1",
            costs.map((value, i) => model(`m${String(i)}`, 1, value)),
          ),
        ),
      )?.cost;
    expect(cost(0.1, 0.2)).toBe(0.3);
    expect(cost(0.00015)).toBe(0.0002);
    expect(cost(0.00014999)).toBe(0.0001);
    expect(cost(1.00005, 0.00004)).toBe(1.0001);
  });

  it("token cells: model=tokens joined by ;, empty without tokens", () => {
    const tokens = changeTokens(
      files(line("s1", [model("opus", 3, null), model("haiku", 1, null)])),
    );
    expect(tokensByModelCell(tokens)).toBe("opus=3;haiku=1");
    expect(tokensByModelCell(null)).toBe("");
  });
});

describe("advisory accounting", () => {
  const call = {
    schema: 2,
    callId: "12345678-9abc-4def-8123-456789abcdef",
    issue: 1,
    provider: "typesafe",
    at: "2026-12-05T10:00:00Z",
    measurement: "measured",
    model: "kev-1",
    input: 6,
    output: 1,
  };
  const first = `${JSON.stringify(call)}\n`;
  const session = line("s1", [model("opus", 1, 0.5)]);

  it("orders all sessions first, then merges calls with existing models and keeps distinct IDs", () => {
    const other = { ...call, callId: "12345678-9abc-4def-8123-456789abcdee", model: "opus" };
    const next = line("s2", [model("haiku", 3, 0.25)]);
    expect(changeTokens(files(first + session + JSON.stringify(other), next))).toEqual({
      total: 18,
      byModel: [
        { model: "opus", tokens: 8 },
        { model: "haiku", tokens: 3 },
        { model: "kev-1", tokens: 7 },
      ],
      cost: null,
      advisory: "measured",
    });
  });

  it("accepts reordered keys on replay but rejects reuse under another ticket or provider", () => {
    const seen = new Map<string, AdvisoryUsage>();
    const reordered = Object.fromEntries(Object.entries(call).reverse());
    expect(changeTokens(files(first), seen)?.total).toBe(7);
    expect(changeTokens(files(session + JSON.stringify(reordered)), seen)?.cost).toBe(0.5);
    const foreign = JSON.stringify({ ...call, issue: 2 });
    expect(changeTokens(files("", session + foreign), seen)).toBeNull();
    const changed = JSON.stringify({ ...call, provider: "local" });
    expect(changeTokens(files(session + changed), seen)).toBeNull();
    const replay = changeTokens(files(first), seen);
    expect(replay?.total).toBeNull();
    expect(tokensLine([replay])).toBe(
      "tokens: 0 of 1 changes (not measured: advisory calls already counted)",
    );
    expect(tokensLine([replay, changeTokens(files(session))])).toBe(
      "tokens: 1 of 2 changes, 1 tokens, 0.5000 USD",
    );
  });

  it("an unknown dispatch with no counts blocks a priced total but is not in the denominator", () => {
    const unknown = JSON.stringify({
      schema: 2,
      callId: call.callId,
      issue: 1,
      provider: "local",
      at: call.at,
      measurement: "unknown",
    });
    const seen = new Map<string, AdvisoryUsage>();
    const missing = changeTokens(files(unknown), seen);
    expect(tokensLine([missing])).toBe(
      "tokens: 0 of 1 changes (not measured: unknown advisory usage)",
    );
    expect(changeTokens(files(first), seen)).toBeNull();
    const priced = changeTokens(files(session + unknown), seen);
    expect(priced?.cost).toBe(0.5);
    expect(tokensLine([missing, priced])).toBe(
      "tokens: 1 of 2 changes, 1 tokens (incomplete: unknown advisory usage), cost not measured (advisory calls have no price)",
    );
    expect(windowTokens([missing, priced], 1)).toMatchObject({
      token_changes: 1,
      tokens_per_change: 1,
      cost_per_change_usd: null,
    });
  });
});

describe("tokens over many changes", () => {
  const priced = (total: number, cost: number | null) => ({ total, byModel: [], cost });

  it("tokens line: the changes with a usage file, their sum and their cost", () => {
    expect(tokensLine([priced(100, 0.5), null, priced(50, 0.25)])).toBe(
      "tokens: 2 of 3 changes, 150 tokens, 0.7500 USD",
    );
    expect(tokensLine([priced(100, 0.5), priced(50, null)])).toBe(
      "tokens: 2 of 2 changes, 150 tokens, cost not measured (a session without one)",
    );
    expect(tokensLine([null, null])).toBe(
      "tokens: 0 of 2 changes (none has a valid usage file in a passing bundle)",
    );
  });

  it("window tokens: per change over the changes with tokens, null below the minimum sample", () => {
    const tokens = [priced(100, 0.5), null, priced(51, 0.25)];
    expect(windowTokens(tokens, 2)).toEqual({
      token_changes: 2,
      tokens_per_change: 76,
      cost_per_change_usd: 0.375,
    });
    expect(windowTokens(tokens, 3)).toEqual({
      token_changes: 2,
      tokens_per_change: null,
      cost_per_change_usd: null,
    });
    expect(windowTokens([priced(10, 1), priced(20, null)], 1)).toEqual({
      token_changes: 2,
      tokens_per_change: 15,
      cost_per_change_usd: null,
    });
    expect(windowTokens([null], 0)).toEqual({
      token_changes: 0,
      tokens_per_change: null,
      cost_per_change_usd: null,
    });
    expect(windowTokens([priced(1, 0.0001), priced(2, 0.0002)], 1)).toEqual({
      token_changes: 2,
      tokens_per_change: 2,
      cost_per_change_usd: 0.0002,
    });
    expect(
      windowTokens([priced(1, 0.1), priced(1, 0.2), priced(1, 0)], 1).cost_per_change_usd,
    ).toBe(0.1);
  });
});
