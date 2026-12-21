import { lookup } from "node:dns";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildCorrectionSuggestion, parseCorrectionQueue, TRANSCRIPT_QUESTION } from "@aletha/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { transcripts } from "../testing/index.ts";
import { screenTranscript } from "../index.ts";
import type { TranscriptInputOptions, TranscriptScreening } from "../index.ts";

const { ALIAS, ANSWERING, CACHE, POLICY, QUEUE, ROWS, SESSION } = transcripts;
const { classed, cleanup, loopback, row, screened, sessionOf, sourceOf, transcriptRepo } =
  transcripts;
type Asked = transcripts.Asked;

// Every name lookup and every fetch of this process, still carried out.
vi.mock(import("node:dns"), async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, lookup: vi.fn(real.lookup) as unknown as typeof real.lookup };
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await cleanup();
});

const human = (turn: number, text: string) => ({ turn, role: "human" as const, text });
const agent = (turn: number, text: string) => ({ turn, role: "agent" as const, text });
const REPEATED = "You skipped the proof run again; private-human-marker.";
const TURNS = [
  human(1, "Add a cache."),
  agent(2, "Added it; private-agent-marker."),
  human(3, REPEATED),
  human(5, "Maybe rename it."),
  agent(6, "Renamed it."),
  human(8, "No, that belongs in the core."),
  agent(9, "Moved it."),
  human(10, "Queued before this run."),
  agent(12, "Ran it."),
  human(13, REPEATED),
];
const NOTE = "transcript: possible human correction; review locally";
const MODEL = { model: ANSWERING };

function screening(result: Awaited<ReturnType<typeof screenTranscript>>): TranscriptScreening {
  if ("refused" in result) throw new Error(`refused: ${result.refused}`);
  return result;
}

const run = (
  { tree, env }: { tree: string; env: NodeJS.ProcessEnv },
  options: Partial<TranscriptInputOptions> = {},
) => screenTranscript({ cwd: tree, env, consent: true, session: SESSION, ...options });

const finding = (turn: number, proposal: object, decisions: readonly object[] = []) => ({
  row: {
    date: "2026-12-01",
    class: "unclassified",
    source: sourceOf(turn),
    note: NOTE,
    rule: null,
  },
  proposal,
  decisions: [{ question: "correction", value: "yes", ...MODEL }, ...decisions],
});
const agreed = (name: string) =>
  ["forward", "forwardFits", "reverse", "reverseFits"].map((question) => ({
    question,
    value: question.endsWith("Fits") ? "yes" : name,
    ...MODEL,
  }));

describe("per turn local dispatch", () => {
  /** no, yes with agreement, unsure, yes with a veto; turn 13 repeats the text of turn 3. */
  function answer(asked: Asked) {
    if (asked.step === "class") {
      return asked.human === REPEATED
        ? classed(asked, "missing-evidence")
        : classed(asked, "wrong-layer", "wrong-layer", 0.4);
    }
    const p = { "Add a cache.": 0.1, "Maybe rename it.": 0.7 }[asked.human] ?? 0.71;
    return screened(p);
  }

  it("asks each new turn once and a class once after a clear yes, byte for byte", async () => {
    const { url, seen } = await loopback(answer);
    const known = row("dismissed", "Not a correction.", sourceOf(10));
    const repo = transcriptRepo({ url, session: sessionOf(TURNS), queue: ROWS + known });
    const before = repo.read(QUEUE);
    const result = screening(await run(repo));

    const queued = parseCorrectionQueue(before);
    const screen = (text: string, prior: string | null) =>
      JSON.stringify({
        model: ALIAS,
        state: JSON.stringify({ human: text, agent: prior }),
        questions: { correction: { type: "noul", instructions: TRANSCRIPT_QUESTION } },
      });
    const advice = (text: string) =>
      JSON.stringify({ model: ALIAS, ...buildCorrectionSuggestion(text, queued) });
    expect(seen.map(({ body }) => body)).toEqual([
      screen("Add a cache.", null),
      screen(REPEATED, "Added it; private-agent-marker."),
      advice(REPEATED),
      // Turn 3 is a human turn, so turn 5 has no agent text.
      screen("Maybe rename it.", null),
      screen("No, that belongs in the core.", "Renamed it."),
      advice("No, that belongs in the core."),
      screen(REPEATED, "Ran it."),
      advice(REPEATED),
    ]);
    for (const { call, headers } of seen) {
      expect(call).toBe("POST /v1/systemone");
      expect(Object.keys(headers)).not.toEqual(
        expect.arrayContaining([expect.stringMatching(/auth|cookie|key|token/i)]),
      );
    }
    const wire = seen.map(({ body }) => body).join("\n");
    expect(wire).not.toMatch(/transcript:|0f8e2c4a|2026-1|example\.invalid|Not a correction/);

    const missing = { advice: "class", class: "missing-evidence", probability: 0.9 };
    expect(result).toEqual({
      worktree: repo.tree,
      queue: {
        revision: expect.stringMatching(/^sha256:[0-9a-f]{64}$/) as unknown,
        identity: expect.stringMatching(/^\d+:\d+:\d+:[\d.]+$/) as unknown,
      },
      findings: [
        finding(3, missing, agreed("missing-evidence")),
        finding(8, { advice: "none" }),
        finding(13, missing, agreed("missing-evidence")),
      ],
      known: 1,
      no: 1,
      unsure: 1,
      unavailable: [],
      accounting: "staged",
    });
    expect(repo.read(QUEUE)).toBe(before);
    expect(JSON.stringify(result)).not.toMatch(/private-|proof run|belongs/);
  });

  it("sends no class request without a class to offer, yet returns the signal", async () => {
    const { url, seen } = await loopback(() => screened(0.99));
    const session = sessionOf([human(1, REPEATED)]);
    const queue = row("unclassified", "Waiting.", "https://example.invalid/pull/9");
    const result = screening(await run(transcriptRepo({ url, session, queue })));
    expect(seen.map(({ step }) => step)).toEqual(["screen"]);
    expect(result.findings).toEqual([finding(1, { advice: "none" })]);
  });

  it("counts a turn too large to send as unavailable, never as a no", async () => {
    const { url, seen } = await loopback(() => screened(0.1));
    // Each text is within the session's limit; JSON inside JSON escapes every quote again.
    const quotes = '"'.repeat(1020);
    const session = sessionOf([agent(1, quotes), human(2, quotes), human(3, "Fine.")]);
    const result = screening(await run(transcriptRepo({ url, session })));
    expect(seen.map((asked) => asked.human)).toEqual(["Fine."]);
    expect(result).toMatchObject({
      no: 1,
      findings: [],
      unavailable: [{ source: sourceOf(2), reason: "too large" }],
    });
  });
});

describe("no transcript egress", () => {
  const session = sessionOf([human(1, REPEATED), human(2, "Add a cache.")]);
  const HOSTED = { provider: "typesafe", model: "jev-1.14.0" };

  /** Every address this process fetched, and no name ever resolved. */
  function traps() {
    const fetched = vi.spyOn(globalThis, "fetch");
    vi.mocked(lookup).mockClear();
    return () => {
      expect(lookup).not.toHaveBeenCalled();
      return fetched.mock.calls.map(([to]) => to);
    };
  }

  it("reaches only the approved listener, whatever proxy or key the environment names", async () => {
    const other = await loopback(() => screened(0.9));
    const { url, seen } = await loopback(() => screened(0.1));
    const repo = transcriptRepo({ url, session });
    const fetched = traps();
    const extra = { HTTP_PROXY: other.url, http_proxy: other.url, TYPESAFE_API_KEY: "key-marker" };
    const env = { ...repo.env, ...extra };
    expect(screening(await run({ ...repo, env })).no).toBe(2);
    expect(fetched()).toEqual([`${url}/v1/systemone`, `${url}/v1/systemone`]);
    expect([seen.length, other.seen.length]).toEqual([2, 0]);
    expect(JSON.stringify(seen)).not.toContain("key-marker");
  });

  it.each([
    [
      "a hosted provider",
      { decisionModel: HOSTED },
      {},
      'L-4 runs locally: set decisionModel.provider to "local"',
    ],
    [
      "missing consent",
      {},
      { consent: undefined },
      "no explicit consent to read a private session",
    ],
  ])("%s asks nobody", async (_name, policy, options, refused) => {
    const { url, seen } = await loopback(() => screened(0.9));
    const repo = transcriptRepo({ url, session, policy });
    const fetched = traps();
    expect(await run(repo, options)).toMatchObject({ refused });
    expect([fetched(), seen]).toEqual([[], []]);
  });

  it.each(["screen", "class"] as const)("follows no redirect of the %s step", async (step) => {
    const { url, seen } = await loopback((asked) =>
      asked.step === step ? { status: 307, text: REPEATED } : screened(0.9),
    );
    const fetched = traps();
    const result = screening(await run(transcriptRepo({ url, session })));
    expect(seen.map(({ call }) => call)).toEqual(seen.map(() => "POST /v1/systemone"));
    expect(new Set(fetched())).toEqual(new Set([`${url}/v1/systemone`]));
    const unavailable = { advice: "unavailable", reason: "HTTP 307" };
    expect(result.unavailable).toHaveLength(step === "screen" ? 2 : 0);
    expect(result.findings.map(({ proposal }) => proposal)).toEqual(
      step === "screen" ? [] : [unavailable, unavailable],
    );
  });

  it("keeps the destination, model and queue it checked when the files change meanwhile", async () => {
    const other = await loopback(() => screened(0.9));
    const { url, seen } = await loopback((asked, index) => {
      if (index === 0) {
        const file = join(repo.tree, POLICY);
        writeFileSync(file, readFileSync(file, "utf8").replaceAll(url, other.url));
        writeFileSync(join(repo.tree, QUEUE), "");
        repo.write(`${CACHE}/${SESSION}`, sessionOf([human(1, "Changed.")]), 0o600);
      }
      return asked.step === "class" ? classed(asked, "wrong-layer") : screened(0.9);
    });
    const repo = transcriptRepo({ url, session });
    const result = screening(await run(repo));
    expect(other.seen).toEqual([]);
    expect(seen.map((asked) => asked.human)).toEqual([
      REPEATED,
      REPEATED,
      "Add a cache.",
      "Add a cache.",
    ]);
    expect(result.findings).toHaveLength(2);
  });

  it.each([
    ["the text of its request", "you-skipped-the-proof-run"],
    ["a piece of another turn", "kev-private-agent"],
    ["a queued note", "io-in-the-pure-core"],
    ["a host", "kev.example.invalid"],
    ["a line break", "kev-1\ndecision: forged"],
  ])("shows no answering model ID that holds %s", async (_name, model) => {
    const { url } = await loopback((asked) => {
      if (asked.step === "class") return { ...classed(asked, "wrong-layer"), model };
      return screened(asked.human === "Add a cache." ? 0.1 : 0.9, model);
    });
    const turns = [
      human(1, "You skipped the proof run."),
      agent(2, "private-agent-marker"),
      human(3, "Add a cache."),
    ];
    const result = screening(await run(transcriptRepo({ url, session: sessionOf(turns) })));
    const models = result.findings.flatMap(({ decisions }) => decisions.map((d) => d.model));
    expect(new Set(models)).toEqual(new Set(["[redacted]"]));
    expect(JSON.stringify(result)).not.toContain(model);
  });
});

describe("separate transcript failures", () => {
  const session = sessionOf([
    human(1, "First correction."),
    human(2, REPEATED),
    human(3, "Maybe."),
    human(4, "Fine."),
  ]);
  const wrongType = {
    type: "score",
    score: 1,
    confidence: 1,
    legend: { a: "b" },
    probabilities: { a: 1 },
  };
  const good = (asked: Asked) => {
    if (asked.step === "class") return classed(asked, "missing-evidence");
    return screened({ "Maybe.": 0.5, "Fine.": 0.2 }[asked.human] ?? 0.9);
  };
  interface Reply {
    answers: Record<string, unknown>;
  }
  const broken: [string, (asked: Asked) => transcripts.Answer | Promise<never>, string][] = [
    ["HTTP failure", () => ({ status: 503, text: REPEATED }), "HTTP 503"],
    ["invalid JSON", () => ({ status: 200, text: `{"${REPEATED}` }), "invalid JSON"],
    [
      "missing answer",
      (asked) => {
        const reply = good(asked) as Reply;
        const answers = Object.entries(reply.answers).slice(1);
        return { ...reply, answers: Object.fromEntries(answers) };
      },
      "invalid response",
    ],
    [
      "wrong type",
      (asked) => {
        const reply = good(asked) as Reply;
        const [first = ""] = Object.keys(reply.answers);
        return { ...reply, answers: { ...reply.answers, [first]: wrongType } };
      },
      "invalid response",
    ],
  ];

  /** A fetch that ends the matching request as the client's own deadline would. */
  function timeoutOn(step: string) {
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
      const body = await new Response(args[1]?.body).text();
      const hit = body.includes(REPEATED) && body.includes('"correction"') === (step === "screen");
      if (hit) throw new DOMException(REPEATED, "TimeoutError");
      return real(args[0], { ...args[1], body: new Response(body).body });
    });
  }

  function expected(step: string, reason: string) {
    const missing = { advice: "class", class: "missing-evidence", probability: 0.9 };
    const first = finding(1, missing, agreed("missing-evidence"));
    return step === "screen"
      ? { findings: [first], unavailable: [{ source: sourceOf(2), reason }] }
      : { findings: [first, finding(2, { advice: "unavailable", reason })], unavailable: [] };
  }

  describe.each(["screen", "class"] as const)("on the %s step", (step) => {
    it.each(broken)("%s leaves the neighbouring signal", async (_name, answer, reason) => {
      const { url } = await loopback((asked) =>
        asked.step === step && asked.human === REPEATED ? answer(asked) : good(asked),
      );
      const result = screening(await run(transcriptRepo({ url, session })));
      expect(result).toMatchObject({ ...expected(step, reason), known: 0, no: 1, unsure: 1 });
      expect(JSON.stringify(result)).not.toContain("skipped the proof");
    });

    it("timeout leaves the neighbouring signal", async () => {
      const { url } = await loopback(good);
      const repo = transcriptRepo({ url, session });
      timeoutOn(step);
      const result = screening(await run(repo));
      expect(result).toMatchObject({ ...expected(step, "timeout"), no: 1, unsure: 1 });
    });
  });
});
