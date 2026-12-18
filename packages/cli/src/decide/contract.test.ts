import { initialPolicy, type DecisionRequest, type Policy } from "@aletha/core";
import { describe, expect, it, vi } from "vitest";
import { decide } from "../index.ts";

const policy = initialPolicy({ repo: "private/repo-marker" });
const hosted = { provider: "typesafe", model: "jev-1.14.0" } as const;
const local = {
  provider: "local",
  model: "kev-latest",
  baseUrl: "http://127.0.0.1:8009/",
} as const;
const origin = "https://api.typesafe.ai/v1/systemone";
const env = { TYPESAFE_API_KEY: "synthetic-marker", OTHER: "environment-marker" };
const request = {
  state: "explicit text",
  questions: {
    available: { type: "noul", instructions: "is there a match?" },
    select: { type: "choice", criteria: { left: "first", right: null } },
    level: { type: "score", criteria: ["low", "high"] },
  },
} satisfies Omit<DecisionRequest, "model">;
const answers = {
  level: {
    type: "score",
    score: 0.5,
    confidence: 0.7,
    legend: { 0: "low", 1: "high" },
    probabilities: { 0: 0.5, 1: 0.5 },
  },
  available: { type: "noul", noul: 0.9 },
  select: {
    type: "choice",
    choice: "left",
    confidence: 0.8,
    probabilities: { left: 0.8, right: 0.2 },
  },
};
const reply = { model: "answering-model", answers, usage: { input_tokens: 17, output_tokens: 5 } };

function stub() {
  return vi.fn<typeof fetch>().mockResolvedValue(Response.json(reply));
}

describe.each([local, hosted])("adapter contract $provider", (decisionModel) => {
  const configured = { ...policy, decisionModel };
  it("posts only policy model and explicit questions and returns matched usage and model", async () => {
    const fetcher = stub();
    await expect(decide(configured, env, request, fetcher)).resolves.toEqual({
      answers,
      model: reply.model,
      inputTokens: 17,
    });
    const isLocal = decisionModel.provider === "local";
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      isLocal ? "http://127.0.0.1:8009/v1/systemone" : origin,
      expect.objectContaining({
        method: "POST",
        redirect: "manual",
        credentials: "omit",
        headers: {
          "Content-Type": "application/json",
          ...(!isLocal && { Authorization: `Bearer ${env.TYPESAFE_API_KEY}` }),
        },
      }),
    );
    const body = fetcher.mock.calls[0]?.[1]?.body;
    const wire: unknown = await new Response(body).json();
    expect(wire).toEqual({ model: decisionModel.model, ...request });
  });

  it("discards all advice when one answer does not match", async () => {
    const mismatched = { ...answers, select: { ...answers.select, choice: "elsewhere" } };
    const fetcher = stub().mockResolvedValueOnce(Response.json({ ...reply, answers: mismatched }));
    await expect(decide(configured, env, request, fetcher)).resolves.toEqual({
      skipped: "invalid response",
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});

describe("access boundary", () => {
  const configured = { ...policy, decisionModel: hosted };
  function keyTrap() {
    const read = vi.fn(() => {
      throw new Error("key must not be read");
    });
    return { read, trapped: Object.defineProperty({}, "TYPESAFE_API_KEY", { get: read }) };
  }
  it("returns before any access or IO without configuration", async () => {
    const { read, trapped } = keyTrap();
    const fetcher = stub();
    await expect(decide(policy, trapped, request, fetcher)).resolves.toEqual({
      skipped: "not configured",
    });
    expect(read).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([undefined, "", " \t\n", "\u0085", "marker\r\nCookie: synthetic"])(
    "requires the caller's hosted credential (%j)",
    async (key) => {
      vi.stubEnv("TYPESAFE_API_KEY", "ambient-synthetic");
      try {
        const fetcher = stub();
        await expect(
          decide(configured, { TYPESAFE_API_KEY: key }, request, fetcher),
        ).resolves.toEqual({ skipped: "no access" });
        expect(fetcher).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it.each([
    { ...request, questions: {} },
    { ...request, model: "override" },
    { ...request, url: "https://elsewhere.invalid/" },
    { ...request, questions: { invalid: { type: "noul", image: "private" } } },
    { ...request, questions: { invalid: { type: "choice", criteria: {} } } },
  ] as const)("refuses an invalid request before IO: %j", async (input) => {
    const fetcher = stub();
    await expect(decide(configured, env, input, fetcher)).resolves.toEqual({
      skipped: "invalid request",
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    { ...local, baseUrl: "http://outside.invalid" },
    { ...local, baseUrl: "http://user:pass@127.0.0.1" },
    { ...local, baseUrl: "http://127.1" },
    { ...local, baseUrl: "http://localhost/other" },
    { ...hosted, baseUrl: "https://outside.invalid" },
    { ...hosted, model: "jev-preview" },
  ])("rejects invalid destinations or overrides before IO: %j", async (decisionModel) => {
    const fetcher = stub();
    const input: Policy = { ...policy, decisionModel };
    await expect(decide(input, env, request, fetcher)).resolves.toEqual({
      skipped: "invalid policy",
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("never consults a hosted key for local requests", async () => {
    const { read, trapped } = keyTrap();
    const fetcher = stub();
    await expect(
      decide({ ...policy, decisionModel: local }, trapped, request, fetcher),
    ).resolves.toMatchObject({ answers });
    expect(read).not.toHaveBeenCalled();
    expect(fetcher.mock.calls[0]?.[1]?.headers).toEqual({ "Content-Type": "application/json" });
  });

  it("sends the caller's marker only in the fixed-origin bearer header", async () => {
    const fetcher = stub();
    const caller = {
      ...env,
      TYPESAFE_BASE_URL: "https://outside.invalid",
      TYPESAFE_API_URL: "http://localhost",
    };
    await expect(decide(configured, caller, request, fetcher)).resolves.toMatchObject({ answers });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      origin,
      expect.objectContaining({
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${env.TYPESAFE_API_KEY}`,
        },
      }),
    );
    expect(JSON.stringify(fetcher.mock.calls).split(env.TYPESAFE_API_KEY)).toHaveLength(2);
    expect(await new Response(fetcher.mock.calls[0]?.[1]?.body).text()).not.toContain(
      env.TYPESAFE_API_KEY,
    );
  });
});
