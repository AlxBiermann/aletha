import { scheduler } from "node:timers/promises";
import { initialPolicy, readChoice, type Policy } from "@aletha/core";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { decide, decider } from "./index.ts";
import { lettersOf } from "./usage.ts";
import type { DispatchUsage } from "./usage.ts";

// Synthetic, inline and offline: no server, no key, no model. Every marker is inert text.
const NOW = "2026-12-19T10:00:00.000Z";
const KEY = "synthetic-key-marker";
const STATE = "private-state-marker";
// Apart from `marker`, no two share a part long enough to be compared.
const NAME = "asked-name-marker";
const TEXT = "wording-text-marker";
const OPTION = "choice-label-marker";
const MEANING = "describes-pick-marker";
const MODEL = "kev-1.0.3";
const env = { TYPESAFE_API_KEY: KEY };
const policy = initialPolicy({ repo: "private/repo-marker" });
const hosted: Policy = { ...policy, decisionModel: { provider: "typesafe", model: "jev-1.14.0" } };
const local: Policy = {
  ...policy,
  decisionModel: { provider: "local", model: "kev-latest", baseUrl: "http://127.0.0.1:8009/" },
};
const paths = [
  ["typesafe", hosted],
  ["local", local],
] as const;

// One batch: both orders of a Choice and its companion, which here says that nothing fits.
const request = {
  state: STATE,
  questions: {
    [NAME]: { type: "noul", instructions: `Does Any Class Fit? ${TEXT}` },
    forward: { type: "choice", criteria: { [OPTION]: MEANING, other: null } },
    reverse: { type: "choice", criteria: { other: null, [OPTION]: MEANING } },
  },
} as const;
const answers = {
  [NAME]: { type: "noul", noul: 0.5 },
  forward: {
    type: "choice",
    choice: OPTION,
    confidence: 0.5,
    probabilities: { [OPTION]: 0.5, other: 0.5 },
  },
  reverse: {
    type: "choice",
    choice: "other",
    confidence: 0.5,
    probabilities: { other: 0.5, [OPTION]: 0.5 },
  },
};
const reply = { model: MODEL, answers, usage: { input_tokens: 321, output_tokens: 7 } };
const advice = { model: MODEL, answers, inputTokens: 321 };

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const unknown = (provider: string) => ({
  callId: expect.stringMatching(ID) as unknown,
  at: NOW,
  provider,
  measurement: "unknown",
});
const measured = (provider: string, input = 321, output = 7) => ({
  ...unknown(provider),
  measurement: "measured",
  model: MODEL,
  input,
  output,
});

function observing() {
  const seen: DispatchUsage[] = [];
  return { seen, ask: decider((usage) => seen.push(usage)) };
}

const json = (body: unknown) => () => Promise.resolve(Response.json(body));
const status = (code: number) => () => Promise.resolve(new Response(null, { status: code }));
const stub = (respond: () => Promise<Response> = json(reply)) =>
  vi.fn<typeof fetch>().mockImplementation(respond);

/** Everything a POST carried, the one-shot body as text. */
function sent(fetcher: Mock<typeof fetch>) {
  return Promise.all(
    fetcher.mock.calls.map(async ([url, init]) => ({
      url,
      fields: Object.keys(init ?? {}).sort(),
      method: init?.method,
      redirect: init?.redirect,
      credentials: init?.credentials,
      headers: init?.headers,
      body: await new Response(init?.body).text(),
    })),
  );
}

function held<T>() {
  let release: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    release = resolve;
  });
  return {
    promise,
    release(value: T) {
      release(value);
    },
  };
}

// A virtual clock for the scheduler, as in transport.test.ts: release only deadlines now due.
function clock() {
  let now = 0;
  const pending = new Map<number, () => void>();
  vi.spyOn(scheduler, "wait").mockImplementation(
    (ms, { signal } = {}) =>
      new Promise<void>((resolve, reject) => {
        const due = now + ms;
        pending.set(due, resolve);
        signal?.addEventListener(
          "abort",
          () => {
            pending.delete(due);
            reject(new Error("cancelled"));
          },
          { once: true },
        );
      }),
  );
  return async (ms: number) => {
    await scheduler.yield();
    now += ms;
    for (const [due, resolve] of pending) {
      if (due <= now) {
        pending.delete(due);
        resolve();
      }
    }
    await scheduler.yield();
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe.each(paths)("reported dispatch: %s", (provider, configured) => {
  it("sends the unobserved wire and reports one measurement for a batch that abstains", async () => {
    const plain = stub();
    const fetcher = stub();
    const { seen, ask } = observing();
    const expected = await decide(configured, env, request, plain);
    const result = await ask(configured, env, request, fetcher);
    expect(result).toEqual(advice);
    expect(result).toEqual(expected);
    if ("skipped" in result) throw new Error("expected advice");
    const { forward, [NAME]: fits } = result.answers;
    if (forward?.type !== "choice" || fits?.type !== "noul") throw new Error("expected answers");
    expect(readChoice(forward, fits)).toBeNull();

    expect(fetcher).toHaveBeenCalledOnce();
    const [post] = await sent(fetcher);
    expect([post]).toStrictEqual(await sent(plain));
    expect(JSON.parse(post?.body ?? "")).toStrictEqual({
      model: configured.decisionModel?.model,
      ...request,
    });
    expect(seen).toStrictEqual([measured(provider)]);
    expect(Object.keys(seen[0] ?? {})).toStrictEqual([
      "callId",
      "at",
      "provider",
      "measurement",
      "model",
      "input",
      "output",
    ]);
    expect(JSON.stringify(seen)).not.toContain(configured.decisionModel?.model);
  });

  it("gives the same bytes sent again at the same clock instant a second ID", async () => {
    const fetcher = stub();
    const { seen, ask } = observing();
    await expect(ask(configured, env, request, fetcher)).resolves.toEqual(advice);
    await expect(ask(configured, env, request, fetcher)).resolves.toEqual(advice);
    const [first, second] = await sent(fetcher);
    expect(second).toStrictEqual(first);
    expect(seen).toStrictEqual([measured(provider), measured(provider)]);
    expect(seen[1]?.at).toBe(seen[0]?.at);
    expect(seen[1]?.callId).not.toBe(seen[0]?.callId);
  });
});

const COUNTS = ["input_tokens", "output_tokens"] as const;
const failures: (readonly [string, () => Promise<Response>, string])[] = [
  ["a network rejection", () => Promise.reject(new Error("refused")), "network error"],
  ["an HTTP failure", status(500), "HTTP 500"],
  ["invalid JSON", () => Promise.resolve(new Response("{")), "invalid JSON"],
  ["missing usage", json({ model: MODEL, answers }), "invalid response"],
  [
    "an extra usage field",
    json({ ...reply, usage: { ...reply.usage, cached: 1 } }),
    "invalid response",
  ],
  ...COUNTS.flatMap((count) =>
    [-1, 1.5, "7", null, 2 ** 53, undefined].map(
      (value) =>
        [
          `${count} ${value === undefined ? "missing" : JSON.stringify(value)}`,
          json({ ...reply, usage: { ...reply.usage, [count]: value } }),
          "invalid response",
        ] as const,
    ),
  ),
];

type Asked = Parameters<typeof decide>;
const overridden = { ...request, model: "override" };
const skips: (readonly [string, Asked[0], Asked[1], Asked[2], string])[] = [
  ["absent configuration", policy, env, request, "not configured"],
  ["unavailable access", hosted, {}, request, "no access"],
  ["an invalid policy", { ...hosted, branchPrefix: "" }, env, request, "invalid policy"],
  ["invalid input", hosted, env, { ...request, questions: {} }, "invalid request"],
  ["invalid local input", local, env, overridden, "invalid request"],
];

describe("dispatch versus skip", () => {
  it.each(skips)("makes no request and no observation for %s", async (_name, ...given) => {
    const [configured, access, input, skipped] = given;
    const fetcher = stub();
    const { seen, ask } = observing();
    await expect(ask(configured, access, input, fetcher)).resolves.toStrictEqual({ skipped });
    expect(fetcher).not.toHaveBeenCalled();
    expect(seen).toStrictEqual([]);
  });

  describe.each(paths)("%s", (provider, configured) => {
    it.each(failures)("reports one unknown for %s", async (_name, respond, skipped) => {
      const fetcher = stub(respond);
      const { seen, ask } = observing();
      await expect(ask(configured, env, request, fetcher)).resolves.toStrictEqual({ skipped });
      expect(fetcher).toHaveBeenCalledOnce();
      expect(seen).toStrictEqual([unknown(provider)]);
      expect(Object.keys(seen[0] ?? {})).toHaveLength(4);
    });

    it("reports one unknown for a timeout", async () => {
      const advance = clock();
      const fetcher = stub(() => new Promise(() => undefined));
      const { seen, ask } = observing();
      const result = ask(configured, env, request, fetcher);
      await advance(9999);
      expect(seen).toStrictEqual([]);
      await advance(1);
      await expect(result).resolves.toStrictEqual({ skipped: "timeout" });
      expect(fetcher).toHaveBeenCalledOnce();
      expect(seen).toStrictEqual([unknown(provider)]);
    });

    it("skips the whole advice for a mismatched answer, yet keeps its measurement", async () => {
      const mismatched = { ...answers, forward: { ...answers.forward, choice: "elsewhere" } };
      const fetcher = stub(json({ ...reply, answers: mismatched }));
      const { seen, ask } = observing();
      await expect(ask(configured, env, request, fetcher)).resolves.toStrictEqual({
        skipped: "invalid response",
      });
      expect(fetcher).toHaveBeenCalledOnce();
      expect(seen).toStrictEqual([measured(provider)]);
    });

    it("keeps two reported zeros as a measurement", async () => {
      const usage = { input_tokens: 0, output_tokens: 0 };
      const { seen, ask } = observing();
      await expect(ask(configured, env, request, stub(json({ ...reply, usage })))).resolves.toEqual(
        { ...advice, inputTokens: 0 },
      );
      expect(seen).toStrictEqual([measured(provider, 0, 0)]);
    });
  });
});

describe.each(paths)("dispatch races: %s", (provider, configured) => {
  it("reports a 429, a 529 and the success as three dispatches with one count", async () => {
    const advance = clock();
    const fetcher = stub().mockImplementationOnce(status(429)).mockImplementationOnce(status(529));
    const { seen, ask } = observing();
    const result = ask(configured, env, request, fetcher);
    await advance(999);
    expect(seen).toStrictEqual([unknown(provider)]);
    await advance(1);
    expect(seen).toStrictEqual([unknown(provider), unknown(provider)]);
    await advance(2000);
    await expect(result).resolves.toEqual(advice);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(seen).toStrictEqual([unknown(provider), unknown(provider), measured(provider)]);
    expect(new Set(seen.map((usage) => usage.callId)).size).toBe(3);
  });

  it("reports every attempt of an exhausted retry as unknown, and no more", async () => {
    const advance = clock();
    const fetcher = stub(status(429));
    const { seen, ask } = observing();
    const result = ask(configured, env, request, fetcher);
    await advance(1000);
    await advance(2000);
    await expect(result).resolves.toStrictEqual({ skipped: "HTTP 429" });
    await advance(60_000);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(seen).toStrictEqual([unknown(provider), unknown(provider), unknown(provider)]);
    expect(new Set(seen.map((usage) => usage.callId)).size).toBe(3);
  });

  it.each(["request", "body"])(
    "finalizes a stalled %s once, before its late reply",
    async (phase) => {
      const advance = clock();
      const late = held<unknown>();
      const response = new Response();
      vi.spyOn(response, "json").mockReturnValue(late.promise);
      const fetcher = stub(() =>
        phase === "body"
          ? Promise.resolve(response)
          : late.promise.then((body) => Response.json(body)),
      );
      const { seen, ask } = observing();
      const result = ask(configured, env, request, fetcher);
      await advance(10_000);
      await expect(result).resolves.toStrictEqual({ skipped: "timeout" });
      expect(seen).toStrictEqual([unknown(provider)]);
      const [finalized] = seen;
      late.release(reply);
      await advance(60_000);
      expect(fetcher).toHaveBeenCalledOnce();
      expect(seen).toStrictEqual([finalized]);
    },
  );

  it.each([
    [
      "throws",
      () => {
        throw new Error("observer-error-marker");
      },
    ],
    ["rejects", () => Promise.reject(new Error("observer-error-marker"))],
  ] as const)("keeps attempts, backoff and advice when the observer %s", async (_name, fail) => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const advance = clock();
      const observer = vi.fn(fail);
      const fetcher = stub().mockImplementationOnce(status(429));
      const result = decider(observer)(configured, env, request, fetcher);
      await advance(999);
      expect(fetcher).toHaveBeenCalledOnce();
      await advance(1);
      await expect(result).resolves.toEqual(advice);
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(observer).toHaveBeenCalledTimes(2);

      const stalled = stub(() => new Promise(() => undefined));
      const timeout = decider(observer)(configured, env, request, stalled);
      await advance(9999);
      expect(observer).toHaveBeenCalledTimes(2);
      await advance(1);
      await expect(timeout).resolves.toStrictEqual({ skipped: "timeout" });
      expect(observer).toHaveBeenCalledTimes(3);
      await scheduler.yield();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});

describe.each(paths)("private text of the invocation: %s", (provider, configured) => {
  const withheld = ["An Earlier sentence of a turn.", ""].map(lettersOf);
  const said = "kev-earlier-sentence";

  /** What is recorded of a reply that names `model`, and that the advice stays. */
  async function recorded(model: string, texts: readonly string[], asked = configured) {
    const seen: DispatchUsage[] = [];
    const ask = decider((usage) => seen.push(usage), texts);
    const result = await ask(asked, env, request, stub(json({ ...reply, model })));
    if (provider === "local") expect(result).toMatchObject({ answers, model });
    return seen;
  }

  it("a model ID that repeats an earlier request of the invocation is unknown", async () => {
    expect(await recorded(said, [])).toStrictEqual([{ ...measured(provider), model: said }]);
    expect(await recorded(said, withheld)).toStrictEqual([unknown(provider)]);
    expect(await recorded(MODEL, withheld)).toStrictEqual([measured(provider)]);
  });

  it("an earlier request that quotes the policy's model name hides nothing", async () => {
    const { decisionModel } = configured;
    if (decisionModel === undefined) throw new Error("expected a model");
    const named = { ...configured, decisionModel: { ...decisionModel, model: said } } as Policy;
    expect(await recorded(said, withheld, named)).toStrictEqual([
      { ...measured(provider), model: said },
    ]);
  });
});

const unsafe = [
  ["the state", STATE],
  ["the state inside an ID", `kev-${STATE}`],
  ["a piece of the state", "state-marker"],
  ["a piece of the state inside an ID", "kev-state-marker"],
  ["a piece of the state between letters", "kev-xprivate-statex"],
  ["seven characters of the state", "kev-privatex-1.0"],
  ["the state in another case", "Private-State-MARKER"],
  ["the state without its separators", "privatestatemarker"],
  ["a question name", NAME],
  ["a question name inside an ID", `kev-${NAME}-2`],
  ["a question's text", TEXT],
  ["a piece of a question's text", "text-marker"],
  ["a piece of a question's text inside an ID", "kev-text-marker"],
  ["the start of a question's text with a suffix", "wording-text-v2"],
  ["a piece of a question's text between letters", "kev-xwording-textx"],
  ["a question's short words with dashes for spaces", "does-any-class-fit"],
  ["a question's short words with underscores for spaces", "does_any_class_fit"],
  ["a question's short words run together", "doesanyclassfit"],
  ["an option name", OPTION],
  ["an option name inside an ID", `kev-${OPTION}`],
  ["a cut-off option name inside an ID", "kev-choice-labe"],
  ["a short option name and nothing else", "other"],
  ["an option's description", MEANING],
  ["a piece of an option's description inside an ID", "kev-pick-marker"],
  ["a URL", "https://private.invalid/kev-1"],
  ["a host and a path", "private.invalid/kev-1"],
  ["a ; delimiter", "kev-1;input=9"],
  ["a = delimiter", "kev=1"],
  ["a , delimiter", "kev-1,kev-2"],
  ["a : delimiter", "kev:1"],
  ["a space", "kev 1"],
  ["a line break", "kev-1\nkev-2"],
  ["a tab", "kev-1\tkev-2"],
  ["a NUL", "kev\u0000-1"],
  ["a moving alias", "kev-latest"],
  ["129 characters", `k${"0".repeat(128)}`],
] as const;
const credentials = [
  ["the credential", KEY],
  ["the credential inside an ID", `kev-${KEY}`],
  ["a piece of the credential", "key-marker"],
  ["a piece of the credential inside an ID", "kev-key-marker"],
  ["the start of the credential with a suffix", "synthetic-key-v2"],
  ["the start of the credential and a letter", "kev-syntheticq"],
  ["a letter and the start of the credential", "qsynthetic-key"],
] as const;

// What a caller could print: the public result is the only diagnostic, and nothing is written.
function silence() {
  const output = [
    ...(["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level),
    ),
    vi.spyOn(process.stdout, "write"),
    vi.spyOn(process.stderr, "write"),
  ];
  return () => output.flatMap((spy) => spy.mock.calls as unknown[]);
}

describe("dispatch privacy: a hosted credential without separators", () => {
  const key = "tsk0123456789abcdefABCDEF0123";
  it.each([
    ["its first character changed", `k${key.slice(1)}`],
    ["its last character changed", `${key.slice(0, -1)}q`],
    ["a piece of it after a letter", `kev-x${key.slice(3, 20)}`],
  ])("reports unknown for a model that is the key with %s", async (_name, model) => {
    const { seen, ask } = observing();
    const fetcher = stub(json({ ...reply, model }));
    await expect(ask(hosted, { TYPESAFE_API_KEY: key }, request, fetcher)).resolves.toEqual({
      ...advice,
      model,
    });
    expect(seen).toStrictEqual([unknown("typesafe")]);
  });
});

const ECHO = `reply-echo-marker ${KEY} ${STATE} ${TEXT} https://private.invalid/reply-url-marker`;
const THROWN = `thrown-error-marker ${KEY} ${STATE}`;
const MARKERS = /marker|private|https?:|invalid\//;
const OBSERVATION = new RegExp(
  String.raw`^\{"callId":"[0-9a-f-]{36}","at":"${NOW.replaceAll(".", String.raw`\.`)}",` +
    String.raw`"provider":"(?:local|typesafe)","measurement":` +
    String.raw`(?:"unknown"|"measured","model":"kev-1\.0\.3","input":321,"output":7)\}$`,
);
const rejected: (readonly [string, () => Promise<Response>, string])[] = [
  ["a rejected request", () => Promise.reject(new Error(THROWN)), "network error"],
  [
    "a transport that throws",
    () => {
      throw new Error(THROWN);
    },
    "network error",
  ],
  [
    "an error page",
    () =>
      Promise.resolve(
        new Response(ECHO, { status: 403, statusText: ECHO, headers: { "X-Error": ECHO } }),
      ),
    "HTTP 403",
  ],
  ["text that is no JSON", () => Promise.resolve(new Response(ECHO)), "invalid JSON"],
  [
    "a body that fails",
    () =>
      Promise.resolve(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new Error(THROWN));
            },
          }),
        ),
      ),
    "body read failed",
  ],
  ["an echoing model", json({ ...reply, model: ECHO }), "invalid response"],
  ["an extra reply field", json({ ...reply, note: ECHO }), "invalid response"],
  [
    "an extra answer",
    json({ ...reply, answers: { ...answers, [ECHO]: ECHO } }),
    "invalid response",
  ],
  [
    "an extra usage field",
    json({ ...reply, usage: { ...reply.usage, [ECHO]: ECHO } }),
    "invalid response",
  ],
];

describe.each(paths)("dispatch privacy: %s", (provider, configured) => {
  it.each(provider === "typesafe" ? [...credentials, ...unsafe] : unsafe)(
    "reports unknown for a model that is %s",
    async (_name, model) => {
      const expected = await decide(configured, env, request, stub(json({ ...reply, model })));
      const { seen, ask } = observing();
      await expect(ask(configured, env, request, stub(json({ ...reply, model })))).resolves.toEqual(
        expected,
      );
      expect(seen).toStrictEqual([unknown(provider)]);
      expect(JSON.stringify(seen)).not.toContain(JSON.stringify(model).slice(1, -1));
    },
  );

  it.each([
    ["a short option name", "kev-other-1.0"],
    ["six characters of the state", "kev-privat-1.0"],
  ])("keeps the measurement of a model that shares only %s", async (_name, model) => {
    const { seen, ask } = observing();
    await expect(ask(configured, env, request, stub(json({ ...reply, model })))).resolves.toEqual({
      ...advice,
      model,
    });
    expect(seen).toStrictEqual([{ ...measured(provider), model }]);
  });

  it.each(rejected)("shows only allowed fields after %s", async (_name, respond, skipped) => {
    const written = silence();
    const seen: string[] = [];
    const ask = decider((usage) => {
      seen.push(JSON.stringify(usage));
      throw new Error(`observer-error-marker ${KEY}`);
    });
    const result = await ask(configured, env, request, stub(respond));
    expect(result).toStrictEqual({ skipped });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(OBSERVATION);
    expect(`${seen.join("")}${JSON.stringify(result)}`).not.toMatch(MARKERS);
    expect(written()).toStrictEqual([]);
  });

  it("shows only allowed fields for a measured reply", async () => {
    const written = silence();
    const seen: string[] = [];
    const ask = decider((usage) => seen.push(JSON.stringify(usage)));
    await expect(ask(configured, env, request, stub())).resolves.toEqual(advice);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(OBSERVATION);
    expect(seen[0]).toContain('"measured"');
    expect(seen[0]).not.toMatch(MARKERS);
    expect(written()).toStrictEqual([]);
  });
});
