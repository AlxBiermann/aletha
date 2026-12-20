// Offline labelled replay of correction screening (#1132): the frozen corpus of this repository's
// comment text runs through the production request builder and `decide` on an injected transport
// that answers with fixed recordings bound to each exact request. The recordings are synthetic, so
// the printed counts exercise the pipeline and measure no provider; no band is chosen here.
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decide } from "../decide/index.ts";
import { screenReplay as screen, screenScore } from "../testing/index.ts";

type Corpus = screen.Corpus;
type Group = screen.Group;
type Item = screen.Item;
type Recordings = screen.Recordings;
type Tally = screenScore.Tally;
const { checkCorpus, digest, freeze, replay, synthesize } = screen;
const { measuredMisses, report, score, TRIAL_BANDS, UNMEASURED } = screenScore;

const DIR = join(import.meta.dirname, "../../../../fixtures/corrections/screening");
const CORPUS = JSON.parse(readFileSync(join(DIR, "labels.json"), "utf8")) as Corpus;
const RECORDED = JSON.parse(readFileSync(join(DIR, "replay.json"), "utf8")) as Recordings;
const [DEFAULT_BAND, , NARROW_BAND] = TRIAL_BANDS;
if (DEFAULT_BAND === undefined || NARROW_BAND === undefined) throw new Error("no trial band");

/** The addresses this process fetched from, in call order. */
function destinations() {
  const fetched = vi.spyOn(globalThis, "fetch");
  return () =>
    fetched.mock.calls.map(([url]) => (url instanceof Request ? url.url : url.toString()));
}

afterEach(() => {
  vi.restoreAllMocks();
});

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly keyless: boolean;
  readonly body: string;
}

/**
 * Runs `run` against a System One stub on an ephemeral numeric loopback port that answers a body
 * with the reply `replies` holds under its digest, else HTTP 500; closed before this returns.
 */
async function onStub(replies: ReadonlyMap<string, string>, run: (base: string) => Promise<void>) {
  const requests: Seen[] = [];
  const stub = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8").on("data", (text: string) => (body += text));
    request.on("end", () => {
      const { method = "", url = "", headers } = request;
      requests.push({ method, url, keyless: !("authorization" in headers), body });
      const reply = replies.get(digest(body));
      response.writeHead(reply === undefined ? 500 : 200).end(reply ?? "");
    });
  });
  try {
    await once(stub.listen(0, "127.0.0.1"), "listening");
    const address = stub.address();
    await run(`http://127.0.0.1:${String(typeof address === "object" && address?.port)}`);
    return requests;
  } finally {
    const closed = once(stub, "close");
    stub.close();
    stub.closeAllConnections();
    await closed;
  }
}

/** `list[index]`, which the test knows is there. */
function at<T>(list: readonly T[], index: number): T {
  const value = list[index];
  if (value === undefined) throw new Error(`no entry ${String(index)}`);
  return value;
}

/** `corpus` with the items whose ids are keys of `change` changed, frozen again honestly. */
function changed(corpus: Corpus, change: Record<string, Partial<Item>>): Corpus {
  const groups = corpus.groups.map((group) => ({
    ...group,
    items: group.items.map((item) => ({ ...item, ...change[item.id] })),
  }));
  return freeze(corpus.provenance, groups);
}

/** `recorded` with recording `index` (0-based) changed. */
function rerecorded(recorded: Recordings, index: number, change: object): Recordings {
  const recordings = recorded.recordings.map((recording, at) =>
    at === index ? { ...recording, ...change } : recording,
  );
  return { ...recorded, recordings };
}

/** The reply of recording `index` with its answers replaced. */
function answered(recorded: Recordings, index: number, answers: Record<string, unknown>) {
  const reply = recorded.recordings[index]?.reply as object;
  return rerecorded(recorded, index, { reply: { ...reply, answers } });
}

function itemsOf(corpus: Corpus, where: (group: Group) => boolean): Item[] {
  return corpus.groups.filter(where).flatMap(({ items }) => items);
}

/** The sum of every row whose key starts with `prefix` under `band`. */
function total(rows: Map<string, Tally>, prefix: string, band: string): Partial<Tally> {
  const sum: Record<string, number> = {};
  for (const [key, tally] of rows) {
    if (!key.startsWith(prefix) || !key.endsWith(`band=${band}`)) continue;
    for (const [field, value] of Object.entries(tally)) sum[field] = (sum[field] ?? 0) + value;
  }
  return sum;
}

describe("frozen screening corpus", () => {
  it("verifies provenance, digests, labels and the whole-group hold-out of both source families", () => {
    const groups = checkCorpus(CORPUS);
    // Freezing the same groups again gives the same split and digests: nothing was edited by hand.
    expect(freeze(CORPUS.provenance, groups)).toEqual(CORPUS);
    const strata = new Set(groups.map(({ family, stratum }) => `${family} ${stratum}`));
    expect([...strata].sort()).toEqual([
      "lines synthetic",
      "lines true",
      "reviews proxy",
      "reviews synthetic",
    ]);
    // GitHub had no review thread start to sample: the stratum is absent, not filled with proxies.
    expect(CORPUS.provenance.inventory).toMatchObject({ mergedPulls: 486, reviewThreadStarts: 0 });
    for (const stratum of strata) {
      const of = groups.filter(({ family, stratum: s }) => `${family} ${s}` === stratum);
      const held = of.filter(({ split }) => split === "held-out");
      expect(held.length, stratum).toBeGreaterThan(0);
      expect(held.length, stratum).toBeLessThan(of.length);
      const sources = (split: string) =>
        new Set(of.filter((g) => g.split === split).map(({ commit, pull }) => pull ?? commit));
      const dev = sources("dev");
      expect(
        [...sources("held-out")].filter((source) => dev.has(source)),
        stratum,
      ).toEqual([]);
    }
    const labels = itemsOf(CORPUS, () => true).map(({ label }) => label);
    expect(new Set(labels)).toEqual(new Set(["correction", "not-correction", "ambiguous"]));
    // A proxy keeps its review record's provenance and has no hunk to be asked with.
    for (const item of itemsOf(CORPUS, ({ stratum }) => stratum === "proxy")) {
      expect(item.id).toMatch(/^[0-9a-f]{40}:\.aletha\/evidence\/\d+\/review\.json#finding-\d+$/);
      expect(item.hunk).toBeUndefined();
    }
    const text = JSON.stringify(CORPUS);
    expect(text).not.toMatch(
      /\/Users\/|\/home\/|[\w.-]+@[\w-]+\.[a-z]{2,}|gh[pousr]_|BEGIN [A-Z ]*KEY/,
    );
    expect(text.match(/https?:\/\/[^\s"]+/g) ?? []).toEqual(
      expect.arrayContaining([expect.stringMatching(/^https:\/\/example\.invalid\/synthetic\//)]),
    );
    expect(text.match(/https?:\/\/(?!example\.invalid\/)[^\s"]+/g)).toBeNull();
  });

  it("builds each batch from exactly one commit or pull request, never from a proxy", async () => {
    const { bodies } = await replay(decide, CORPUS, RECORDED);
    const asked = CORPUS.groups.filter(({ stratum }) => stratum !== "proxy");
    expect(bodies).toHaveLength(asked.length);
    const sent = bodies.map((body) => {
      const { model, state, questions } = JSON.parse(body) as Record<string, string>;
      expect(model).toBe(RECORDED.requestModel);
      const { items } = JSON.parse(state ?? "") as { items: Record<string, string>[] };
      expect(Object.keys(questions ?? {})).toEqual(items.map(({ id }) => id));
      return items.map(({ comment, diffHunk }) => [comment, diffHunk]);
    });
    // The builder takes commits first, then pull requests, each whole and in collection order.
    const lines = asked.filter(({ family }) => family === "lines");
    const reviews = asked.filter(({ family }) => family === "reviews");
    expect(sent).toEqual(
      [...lines, ...reviews].map(({ items }) => items.map(({ text, hunk }) => [text, hunk])),
    );
    const proxies = itemsOf(CORPUS, ({ stratum }) => stratum === "proxy");
    expect(proxies.filter(({ text }) => bodies.some((body) => body.includes(text)))).toEqual([]);
  });

  it("keeps the recordings label-free and reproducible from the request text alone", async () => {
    expect(await synthesize(decide, CORPUS, RECORDED.requestModel)).toEqual(RECORDED);
    expect(JSON.stringify(RECORDED)).not.toMatch(/label|correction|ambiguous/);
    const relabelled = changed(
      CORPUS,
      Object.fromEntries(itemsOf(CORPUS, () => true).map(({ id }) => [id, { label: "ambiguous" }])),
    );
    expect(relabelled.projection).toBe(CORPUS.projection);
    expect(relabelled.labels).not.toBe(CORPUS.labels);
    expect(await synthesize(decide, relabelled, RECORDED.requestModel)).toEqual(RECORDED);
  });

  it("changes the score with a label alone, never the requests or the replay", async () => {
    const before = await replay(decide, CORPUS, RECORDED);
    const lines = CORPUS.groups.filter((g) => g.family === "lines" && g.stratum === "true");
    const yes = lines
      .flatMap(({ items }) => items)
      .find(({ text }) => text.startsWith("Off until #769"));
    const no = lines[0]?.items[2];
    expect([yes?.label, no?.label]).toEqual(["correction", "not-correction"]);
    const cases = [
      // Answered 0.92: under the default band a confirmed correction turns into a false positive.
      [
        yes?.id ?? "",
        "not-correction",
        { correction: -1, "not-correction": 1, falsePositives: 1, answeredCorrections: -1 },
      ],
      // Answered 0.04: a non-correction turns into a correction left out by a clear no.
      [
        no?.id ?? "",
        "correction",
        {
          ...{ correction: 1, "not-correction": -1, answeredCorrections: 1 },
          ...{ clearNoMisses: 1, positivesNotAdded: 1 },
        },
      ],
    ] as const;
    const base = total(score(CORPUS, before.observations), "lines true", DEFAULT_BAND.name);
    for (const [id, label, delta] of cases) {
      const relabelled = changed(CORPUS, { [id]: { label } });
      expect(relabelled.projection).toBe(CORPUS.projection);
      const after = await replay(decide, relabelled, RECORDED);
      expect(after).toEqual(before);
      const moved = total(score(relabelled, after.observations), "lines true", DEFAULT_BAND.name);
      const expected = { ...base };
      for (const [field, step] of Object.entries(delta)) {
        const key = field as keyof Tally;
        expected[key] = (base[key] ?? 0) + step;
      }
      expect(moved).toEqual(expected);
    }
  });
});

describe("screening replay refusals", () => {
  const [FIRST, SECOND] = [at(RECORDED.recordings, 0), at(RECORDED.recordings, 1)];
  const first = at(
    itemsOf(CORPUS, () => true),
    0,
  );
  const twin = CORPUS.groups.map((group, index) =>
    index === 0 ? { ...group, items: [...group.items, first] } : group,
  );
  // One synthetic commit split over two groups, and a commit group under another name.
  const halves = CORPUS.groups.flatMap((group) => {
    if (group.id !== "synthetic:lines-1") return [group];
    const [one, two] = group.items;
    return [
      { ...group, items: [one ?? first] },
      { ...group, id: "synthetic:lines-1b", items: [two ?? first] },
    ];
  });
  const misnamed = CORPUS.groups.map((group, index) =>
    index === 0 ? { ...group, id: "commit:another" } : group,
  );
  const cases: [string, () => Corpus, () => Recordings, string][] = [
    [
      "an altered projection under its old digest",
      () => ({
        ...CORPUS,
        groups: changed(CORPUS, { [first.id]: { text: `${first.text}!` } }).groups,
      }),
      () => RECORDED,
      "replay: stale projection digest; nothing asked",
    ],
    [
      "an altered projection frozen again",
      () => changed(CORPUS, { [first.id]: { text: `${first.text}!` } }),
      () => RECORDED,
      "replay: the recordings were made for another projection digest",
    ],
    [
      "a duplicate id",
      () => freeze(CORPUS.provenance, twin),
      () => RECORDED,
      "replay: duplicate id; nothing asked",
    ],
    [
      "a commit split over two groups",
      () => freeze(CORPUS.provenance, halves),
      () => RECORDED,
      "replay: a commit or pull request is split over groups; nothing asked",
    ],
    [
      "a group named after another commit",
      () => freeze(CORPUS.provenance, misnamed),
      () => RECORDED,
      "replay: a group id does not name its commit or pull request; nothing asked",
    ],
    [
      "a missing recording",
      () => CORPUS,
      () => ({ ...RECORDED, recordings: RECORDED.recordings.slice(0, -1) }),
      "replay: missing recording: 15 for 16 batches",
    ],
    [
      "an extra recording",
      () => CORPUS,
      () => ({
        ...RECORDED,
        recordings: [...RECORDED.recordings, ...RECORDED.recordings.slice(0, 1)],
      }),
      "replay: extra recording: 17 for 16 batches",
    ],
    [
      "two swapped recordings",
      () => CORPUS,
      () => rerecorded(rerecorded(RECORDED, 0, SECOND), 1, FIRST),
      "replay: recording 1 of 16 is for another group",
    ],
    [
      "a stale recording",
      () => CORPUS,
      () => rerecorded(RECORDED, 2, { request: digest("an earlier request") }),
      "replay: recording 3 of 16 was made for another request",
    ],
    [
      "a reply of another model",
      () => CORPUS,
      () =>
        rerecorded(RECORDED, 1, {
          reply: { ...(RECORDED.recordings[1]?.reply as object), model: "another-model" },
        }),
      "replay: recording 2 of 16 names another model",
    ],
    [
      "a recording of another model",
      () => CORPUS,
      () => rerecorded(RECORDED, 1, { model: "another-model" }),
      "replay: recording 2 of 16 names another model",
    ],
    [
      "a status the client retries",
      () => CORPUS,
      () => rerecorded(RECORDED, 0, { status: 429, reply: undefined }),
      "replay: recording 1 of 16 has status 429: only 200 with a reply or a final error",
    ],
    [
      "a missing question",
      () => CORPUS,
      () => answered(RECORDED, 1, { q1: { type: "noul", noul: 0.04 } }),
      "replay: recording 2 of 16 does not answer each question of its request by name and type",
    ],
    [
      "a wrong answer type",
      () => CORPUS,
      () =>
        answered(RECORDED, 1, {
          q1: { type: "noul", noul: 0.04 },
          q2: { type: "choice", choice: "yes", confidence: 1, probabilities: { yes: 1 } },
        }),
      "replay: recording 2 of 16 does not answer each question of its request by name and type",
    ],
  ];

  it.each(cases)(
    "refuses %s before anything is asked and without a score",
    async (_name, corpus, recorded, message) => {
      const fetched = destinations();
      const asked = vi.fn(decide);
      const result = await replay(asked, corpus(), recorded()).catch((error: unknown) => error);
      expect(result).toBeInstanceOf(Error);
      expect(result).toMatchObject({ message: expect.stringContaining(message) as unknown });
      expect(asked).not.toHaveBeenCalled();
      expect(fetched()).toEqual([]);
    },
  );

  it("refuses a body that changes at send time instead of counting it unavailable", async () => {
    const fetched = destinations();
    // The same decide under another policy model: every body differs from its recording.
    const altered: typeof decide = (policy, env, request, fetcher) => {
      const model = { ...policy.decisionModel, model: "another-model" };
      return decide(
        { ...policy, decisionModel: model as typeof policy.decisionModel },
        env,
        request,
        fetcher,
      );
    };
    const asked = vi.fn(altered);
    const result = await replay(asked, CORPUS, RECORDED).catch((error: unknown) => error);
    expect(result).toMatchObject({ message: "replay: batch 1 sent another request than recorded" });
    expect(asked).toHaveBeenCalledTimes(1);
    expect(fetched()).toEqual([]);
  });

  it("refuses a skipped batch whose recording answers it instead of counting it unavailable", async () => {
    const synthetic = freeze(
      CORPUS.provenance,
      CORPUS.groups.filter(({ stratum }) => stratum === "synthetic"),
    );
    const recorded = await synthesize(decide, synthetic, RECORDED.requestModel);
    let result: unknown;
    // A stub without replies answers HTTP 500, which decide reports as a skip.
    const requests = await onStub(new Map(), async (base) => {
      result = await replay(decide, synthetic, recorded, base).catch((error: unknown) => error);
    });
    expect(result).toMatchObject({
      message: "replay: batch 1 was skipped (HTTP 500) although its recording answers it",
    });
    expect(requests).toHaveLength(1);
  });

  it("refuses repository text on the loopback control before anything is asked", async () => {
    const fetched = destinations();
    const result = await replay(decide, CORPUS, RECORDED, "http://127.0.0.1:9").catch(
      (error: unknown) => error,
    );
    expect(result).toMatchObject({
      message: expect.stringContaining("synthetic groups only") as unknown,
    });
    expect(fetched()).toEqual([]);
  });

  it("refuses observations that leave out an item: no partial score", () => {
    const observations = itemsOf(CORPUS, () => true).map(({ id }) => ({ id, p: 0.5 }));
    expect(() => score(CORPUS, observations.slice(1))).toThrow(
      "replay: the observations do not cover the corpus; no partial score",
    );
  });
});

describe("count missed corrections", () => {
  const DATE = "2000-01-01";
  const line = (commit: string, at: number, label: Item["label"], text: string): Item => {
    return { id: `${commit}:src/a.ts:${String(at)}`, path: "src/a.ts", line: at, text, label };
  };
  const review = (at: number, label: Item["label"], text: string): Item => {
    const id = `https://example.invalid/synthetic/pull/9#discussion_r${String(at)}`;
    return {
      id,
      path: "src/a.ts",
      line: at,
      text,
      hunk: `@@ -${String(at)} +${String(at)} @@\n-a\n+b`,
      label,
    };
  };
  const lines = (commit: string, items: Item[]) =>
    ({
      id: `commit:${commit}`,
      family: "lines",
      stratum: "true",
      arm: "control",
      commit,
      date: DATE,
      items,
    }) as const;
  /** Hand-counted: c1 answered 0.05, 0.5, 0.95, 0.3, 0.7; c2 unavailable (HTTP 503); r1 0.5, r2 0.1. */
  const CONTROL = freeze({ inventory: {} }, [
    lines("c1", [
      line("c1", 1, "correction", "Skips the lock while the job runs."), // a confident false negative
      line("c1", 2, "correction", "Sidesteps the parser bug in this release."), // an uncertain workaround
      line("c1", 3, "not-correction", "Reads the header."), // a false positive
      line("c1", 4, "not-correction", "Opens the file."), // exactly at the lower boundary
      line("c1", 5, "not-correction", "Closes the file."), // exactly at the upper boundary
    ]),
    lines("c2", [line("c2", 1, "correction", "Retries twice until the vendor fixes it.")]),
    {
      ...{ id: "synthetic:review-9", family: "reviews", stratum: "synthetic", arm: "control" },
      ...{ commit: "synthetic", pull: 9, date: DATE },
      items: [review(1, "correction", "Is this right?"), review(2, "not-correction", "Fine.")],
    },
  ]);
  const INSIDE = { name: "inside", noBelow: 0.31, yesAbove: 0.69 };
  const WIDE = { name: "wide", noBelow: 0.01, yesAbove: 0.99 };
  const APPROVAL = "control: hand-written answers of this test, no provider";
  const noul = (...values: number[]) =>
    Object.fromEntries(
      values.map((value, index) => [`q${String(index + 1)}`, { type: "noul", noul: value }]),
    );

  async function recordedFor(corpus: Corpus, approval?: string): Promise<Recordings> {
    const bound = await synthesize(decide, corpus, "offline-replay");
    const origin = approval === undefined ? bound.origin : "recorded";
    return { ...bound, origin, ...(approval !== undefined && { approval }) };
  }

  async function control(approval?: string) {
    const bound = await recordedFor(CONTROL, approval);
    const failed = rerecorded(answered(bound, 0, noul(0.05, 0.5, 0.95, 0.3, 0.7)), 1, {
      status: 503,
      reply: undefined,
    });
    const recorded = answered(failed, 2, noul(0.5, 0.1));
    return { recorded, observations: (await replay(decide, CONTROL, recorded)).observations };
  }

  it("counts each outcome apart and moves only at the band boundaries", async () => {
    const { observations } = await control();
    const rows = score(CONTROL, observations, [DEFAULT_BAND, INSIDE, WIDE]);
    const counts = { n: 6, correction: 3, "not-correction": 3, ambiguous: 0 };
    // The failing trial: one labelled correction left out by a clear no.
    expect(total(rows, "lines true", DEFAULT_BAND.name)).toEqual({
      ...counts,
      ...{ yes: 1, unsure: 3, no: 1, unavailable: 1 },
      ...{ falsePositives: 1, clearNoMisses: 1, positivesNotAdded: 3, answeredCorrections: 2 },
    });
    // 0.3 and 0.7 are uncertain under 0.30-0.70 and decided just inside it.
    expect(total(rows, "lines true", "inside")).toEqual({
      ...counts,
      ...{ yes: 2, unsure: 1, no: 2, unavailable: 1 },
      ...{ falsePositives: 2, clearNoMisses: 1, positivesNotAdded: 3, answeredCorrections: 2 },
    });
    // No clear no at all: no miss, but the unsure and unavailable corrections are still not added.
    expect(total(rows, "lines true", "wide")).toEqual({
      ...counts,
      ...{ yes: 0, unsure: 5, no: 0, unavailable: 1 },
      ...{ falsePositives: 0, clearNoMisses: 0, positivesNotAdded: 3, answeredCorrections: 2 },
    });
    // The uncertain review start is retained (n - no), the clear no excluded.
    expect(total(rows, "reviews synthetic", DEFAULT_BAND.name)).toEqual({
      ...{ n: 2, correction: 1, "not-correction": 1, ambiguous: 0 },
      ...{ yes: 0, unsure: 1, no: 1, unavailable: 0 },
      ...{ falsePositives: 0, clearNoMisses: 0, positivesNotAdded: 1, answeredCorrections: 1 },
    });
  });

  it("measures misses only from approved recordings of answered labelled corrections", async () => {
    // c1 (the answered corrections) and c2 (only an unavailable one) fall in different splits.
    const splitOf = (id: string) => CONTROL.groups.find((group) => group.id === id)?.split ?? "dev";
    const [answeredSplit, failedSplit] = [splitOf("commit:c1"), splitOf("commit:c2")];
    expect(answeredSplit).not.toBe(failedSplit);
    const scope = { band: DEFAULT_BAND, family: "lines", split: answeredSplit } as const;
    const synthetic = await control();
    expect(measuredMisses(CONTROL, synthetic.recorded, synthetic.observations, scope)).toBe(
      "not measured (origin synthetic: no approved independent recording)",
    );
    const unapproved = { ...synthetic.recorded, origin: "recorded" };
    expect(measuredMisses(CONTROL, unapproved, synthetic.observations, scope)).toBe(
      "not measured (origin recorded: no approved independent recording)",
    );
    const { recorded, observations } = await control(APPROVAL);
    expect(measuredMisses(CONTROL, recorded, observations, scope)).toBe(1);
    expect(measuredMisses(CONTROL, recorded, observations, { ...scope, band: WIDE })).toBe(0);
    const none = UNMEASURED;
    // The other split holds only an unavailable correction, the review family no true group.
    expect(measuredMisses(CONTROL, recorded, observations, { ...scope, split: failedSplit })).toBe(
      none,
    );
    expect(measuredMisses(CONTROL, recorded, observations, { ...scope, family: "reviews" })).toBe(
      none,
    );
    // Zero positives, and positives that were never answered, measure nothing.
    const ids = (...at: number[]) => at.map((n) => `c1:src/a.ts:${String(n)}`);
    for (const relabel of [[...ids(1, 2), "c2:src/a.ts:1"], ids(1, 2)]) {
      const corpus = changed(
        CONTROL,
        Object.fromEntries(relabel.map((id) => [id, { label: "not-correction" as const }])),
      );
      expect(measuredMisses(corpus, recorded, observations, scope)).toBe(none);
    }
    // Proxy-only and synthetic-only data measure nothing either, whatever their recordings.
    const finding = { id: "c5:.aletha/evidence/4/review.json#finding-1", text: "Wrong." } as const;
    const group = { id: "pull:5", family: "reviews", stratum: "proxy", arm: "control" } as const;
    const items = [{ ...finding, label: "correction" }] as const;
    const proxy = freeze({ inventory: {} }, [
      { ...group, commit: "c5", pull: 5, date: DATE, items },
    ]);
    const synth = freeze(
      { inventory: {} },
      CONTROL.groups.filter(({ stratum }) => stratum === "synthetic"),
    );
    for (const corpus of [proxy, synth]) {
      const approved = await recordedFor(corpus, APPROVAL);
      const replayed = await replay(decide, corpus, approved);
      for (const split of ["dev", "held-out"] as const) {
        for (const family of ["lines", "reviews"] as const) {
          const where = { band: DEFAULT_BAND, family, split };
          expect(measuredMisses(corpus, approved, replayed.observations, where)).toBe(none);
        }
      }
    }
    const proxyRows = score(
      proxy,
      (await replay(decide, proxy, await recordedFor(proxy))).observations,
    );
    expect([...proxyRows.keys()]).toEqual(["reviews proxy dev band=none"]);
    expect(proxyRows.get("reviews proxy dev band=none")).toMatchObject({
      n: 1,
      correction: 1,
      unavailable: 1,
    });
  });
});

describe("frozen screening replay", () => {
  it("replays the frozen corpus twice to the same aggregate, printed by provenance only", async () => {
    const fetched = destinations();
    const first = await replay(decide, CORPUS, RECORDED);
    const second = await replay(decide, CORPUS, RECORDED);
    expect(second).toEqual(first);
    const printed = report(CORPUS, RECORDED, first.observations);
    expect(report(CORPUS, RECORDED, second.observations)).toBe(printed);
    console.log(printed);
    // Injected offline: nothing went to any address.
    expect(fetched()).toEqual([]);
    expect(printed).toMatch(
      /^screening replay: reviews=0 lines=62 proxies=17 synthetic=8 groups dev=14 held-out=8$/m,
    );
    expect(printed).toMatch(/^reviews true: n=0 not measured/m);
    expect(printed).toMatch(
      /^reviews proxy dev band=none: n=12 .* unavailable=12 \(not asked: no attached hunk\)$/m,
    );
    const measured = printed.split("\n").filter((text) => text.startsWith("measured "));
    expect(measured).toHaveLength(2 * 2 * TRIAL_BANDS.length);
    for (const text of measured) {
      expect(text).toMatch(
        /^measured clear-no misses (lines|reviews) (dev|held-out) band=[\d.-]+: not measured \(origin synthetic: no approved independent recording\)$/,
      );
    }
    const rows = printed.split("\n").filter((text) => /band=[\d.-]+: n=/.test(text));
    // Three asked strata (lines true and synthetic, reviews synthetic), two splits each.
    expect(rows).toHaveLength(6 * TRIAL_BANDS.length);
    expect(rows.every((text) => /clear-no misses=(\d+|not measured \(.*\))$/.test(text))).toBe(
      true,
    );
    // The held-out commits hold no labelled correction: no miss count, not a zero.
    expect(printed).toMatch(
      /^lines true held-out band=0\.30-0\.70: .* clear-no misses=not measured/m,
    );
    // Counts only: no comment, hunk, path, commit, pull request, link or item id.
    for (const { text, hunk, path } of itemsOf(CORPUS, () => true)) {
      for (const secret of [text, hunk, path])
        if (secret !== undefined) expect(printed).not.toContain(secret);
    }
    expect(printed).not.toMatch(/[0-9a-f]{7,}|https?:|#\d|(commit|pull|synthetic):\S|q\d/);
  });

  it("sends the synthetic controls' expected requests, keyless, to a loopback stub through the local adapter", async () => {
    const synthetic = freeze(
      CORPUS.provenance,
      CORPUS.groups.filter(({ stratum }) => stratum === "synthetic"),
    );
    const recorded = await synthesize(decide, synthetic, RECORDED.requestModel);
    // The same exact requests and replies the frozen recordings bind for these groups.
    expect(recorded.recordings).toEqual(
      RECORDED.recordings.filter(({ group }) => group.startsWith("synthetic:")),
    );
    const offline = await replay(decide, synthetic, recorded);
    const replies = new Map(
      recorded.recordings.map(({ request, reply }) => [request, JSON.stringify(reply)]),
    );
    const fetched = destinations();
    let looped: Awaited<ReturnType<typeof replay>> | undefined;
    const requests = await onStub(replies, async (base) => {
      looped = await replay(decide, synthetic, recorded, base);
      expect(fetched()).toEqual(offline.bodies.map(() => `${base}/v1/systemone`));
    });
    expect(looped?.observations).toEqual(offline.observations);
    expect(looped?.observations.every(({ p }) => p !== null)).toBe(true);
    const expected = offline.bodies.map((body) => ({
      method: "POST",
      url: "/v1/systemone",
      keyless: true,
      body,
    }));
    expect(requests).toEqual(expected);
  });
});
