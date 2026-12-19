// Offline leave-one-out replay of `correct suggest` (#1106): every fold runs the real action
// against a scratch queue and a loopback stub replaying fixed, request-bound replies. The answers
// are a synthetic baseline, never a model: the counts printed here say nothing about one.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { suggestReplay } from "../testing/index.ts";
import { runCorrectSuggest } from "./suggest.ts";

const { digest, expectedClasses, project, replay, report, score, synthesize } = suggestReplay;
type Answers = suggestReplay.Answers;
type Projection = suggestReplay.Projection;

const LOOPBACK = /^http:\/\/127\.0\.0\.1:\d+\/v1\/systemone$/;
const NONCLASSES = ["unclassified", "dismissed", "revert", "workaround-comment"];

/** A queue as `correct add` writes it, with metadata no projection may keep. */
function queued(rows: readonly (readonly [name: string, note: string])[]): Projection {
  const lines = rows.map(([name, note], index) => {
    const source = `https://example.invalid/private-source-marker/${String(index)}`;
    const rule = index % 2 === 0 ? null : "private-rule-marker";
    return JSON.stringify({ date: "2026-11-03", class: name, source, note, rule });
  });
  return project(lines.join("\n"), "control");
}

const R = "repeated-step";
const P = "missing-proof";
const TWICE = "Ran the migration twice.";
const SEEDED = "Seeded the table two times.";
const SHIPPED = "Shipped without a transcript.";
const TICKED = "Ticked the box with no run.";
const LONE = { "lone-class": ["Only one of its kind."] };
/** Five eligible rows: three of one class, two of them with the same note, and a pair. */
const SMALL = queued([
  [R, TWICE],
  [R, TWICE],
  [R, SEEDED],
  [P, SHIPPED],
  [P, TICKED],
  ["lone-class", "Only one of its kind."],
  ...NONCLASSES.flatMap((name) => [
    [name, `nonclass-marker ${name} one.`] as const,
    [name, `nonclass-marker ${name} two.`] as const,
  ]),
]);

const Z = "zz-repeated";
/**
 * 256 classes, so every fold prunes one: the class with the fewest words of the note, the last
 * name among equals. Four eligible rows of `zz-repeated`, by what the synthetic baseline answers:
 * 1. shares five words with the second row and two with `wrong-twin`: exact;
 * 2. shares seven words with `wrong-twin` and five with the first row: a confident wrong class;
 * 3. shares one word each with `tie-first` and `tie-second` and none with its own class, which
 *    is pruned: the two orders disagree, and the fold is a shortlist miss;
 * 4. its recording is replaced by HTTP 503 below: a provider skip.
 */
const CAP = queued([
  [Z, "Shipped the change without proof."],
  [Z, "Shipped the change without proof after skipping review comments entirely."],
  [Z, "Zebra quartz."],
  [Z, "Shipped nothing."],
  ["wrong-twin", "Skipping review comments entirely after shipped change."],
  ["tie-first", "Zebra."],
  ["tie-second", "Quartz."],
  ...Array.from({ length: 252 }, (_, index) => {
    const id = String(index + 1).padStart(3, "0");
    return [`filler-${id}`, `Filler mistake ${id}.`] as const;
  }),
]);
const CAP_TOTAL = { eligible: 4, exact: 1, wrong: 1, abstained: 1, skipped: 1, shortlistMisses: 1 };

interface Wire {
  readonly state: string;
  readonly questions: Record<string, { readonly criteria: Record<string, string> }>;
}

/** What one fold submitted: the query and the remaining examples of every offered class. */
function asked({ body }: { readonly body: string }) {
  const wire = JSON.parse(body) as Wire;
  const { note } = JSON.parse(wire.state) as { note: string };
  // The query is the note alone: no class travels with it.
  expect(wire.state).toBe(JSON.stringify({ note }));
  expect(Object.keys(wire)).toEqual(["model", "state", "questions"]);
  const forward = Object.entries(wire.questions.forward?.criteria ?? {});
  expect(Object.keys(wire.questions.reverse?.criteria ?? {})).toEqual(
    forward.map(([option]) => option).reverse(),
  );
  const classes = forward.map(([option, description]) => {
    const { class: name, notes } = JSON.parse(description) as { class: string; notes: string[] };
    expect(option).toBe(`class:${name}`);
    return [name, notes] as const;
  });
  return { note, classes: Object.fromEntries(classes) };
}

/** `answers` with the recording of fold `fold` (0-based) changed; its request binding stays. */
function rerecorded(answers: Answers, fold: number, change: { status?: number; reply?: unknown }) {
  const recordings = answers.answers.map((recording, index) =>
    index === fold ? { ...recording, ...change } : recording,
  );
  return { ...answers, answers: recordings };
}

/** The addresses this process fetched from, in call order. */
function destinations() {
  const fetched = vi.spyOn(globalThis, "fetch");
  return () => fetched.mock.calls.map(([url]) => url);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("hold out by row", () => {
  it("drops everything but class and note from a projection", () => {
    expect(SMALL.entries.slice(0, 6)).toEqual([
      { class: R, note: TWICE },
      { class: R, note: TWICE },
      { class: R, note: SEEDED },
      { class: P, note: SHIPPED },
      { class: P, note: TICKED },
      { class: "lone-class", note: "Only one of its kind." },
    ]);
    expect(SMALL).toMatchObject({ rows: 14, eligible: 5, source: { revision: "control" } });
    expect(JSON.stringify(SMALL)).not.toMatch(/private-|2026-11-03|https?:/);
  });

  it("asks one fold per eligible row, each without its own row only", async () => {
    const run = await replay(runCorrectSuggest, SMALL, await synthesize(runCorrectSuggest, SMALL));
    const rest = { ...LONE, [P]: [SHIPPED, TICKED] };
    expect(run.observations.map(asked)).toEqual([
      // The first two rows are equal in text: each fold keeps the other one.
      { note: TWICE, classes: { ...rest, [R]: [TWICE, SEEDED] } },
      { note: TWICE, classes: { ...rest, [R]: [TWICE, SEEDED] } },
      { note: SEEDED, classes: { ...rest, [R]: [TWICE, TWICE] } },
      // A class of two keeps its one other example.
      { note: SHIPPED, classes: { ...LONE, [P]: [TICKED], [R]: [TWICE, TWICE, SEEDED] } },
      { note: TICKED, classes: { ...LONE, [P]: [SHIPPED], [R]: [TWICE, TWICE, SEEDED] } },
    ]);
    expect(expectedClasses(SMALL)).toEqual([R, R, R, P, P]);
    expect(run.observations.map(({ body }) => body).join("\n")).not.toContain("nonclass-marker");
    expect(run.changed).toEqual([]);
  });

  it("keeps a class pruned at the limit out of the request, whatever the scorer expects", async () => {
    const answers = await synthesize(runCorrectSuggest, CAP);
    const run = await replay(runCorrectSuggest, CAP, answers);
    const offered = run.observations.map((fold) => Object.keys(asked(fold).classes));
    expect(offered.map((names) => names.length)).toEqual([255, 255, 255, 255]);
    expect(offered.map((names) => names.includes(Z))).toEqual([true, true, false, true]);
    expect(offered[2]).toEqual(expect.arrayContaining(["tie-first", "tie-second", "wrong-twin"]));
    const before = structuredClone(run.observations);
    // The pruned fold stays in the denominator and is no hit.
    expect(score(run.observations, expectedClasses(CAP))).toMatchObject({
      eligible: 4,
      abstained: 2,
      shortlistMisses: 1,
    });
    expect(run.observations).toEqual(before);

    // A recording that names the pruned class anyway is no answer to that request.
    const reply = structuredClone(answers.answers[2]?.reply) as {
      answers: Record<string, { choice?: string; probabilities?: Record<string, number> }>;
    };
    for (const order of ["forward", "reverse"]) {
      Object.assign(reply.answers[order] ?? {}, { choice: `class:${Z}` });
      Object.assign(reply.answers[order]?.probabilities ?? {}, { [`class:${Z}`]: 1 });
    }
    const forced = await replay(runCorrectSuggest, CAP, rerecorded(answers, 2, { reply }));
    expect(forced.observations[2]?.line).toBe("skipped: invalid response");
    expect(forced.observations[2]?.body).toBe(run.observations[2]?.body);
    expect(score(forced.observations, expectedClasses(CAP))).toMatchObject({
      eligible: 4,
      exact: 1,
      skipped: 1,
      shortlistMisses: 1,
    });
  });
});

describe("score replay outcomes", () => {
  it("counts an exact, a wrong, an abstained and a skipped fold, the shortlist miss apart", async () => {
    const synthetic = await synthesize(runCorrectSuggest, CAP);
    const answers = rerecorded(synthetic, 3, { status: 503, reply: undefined });
    const run = await replay(runCorrectSuggest, CAP, answers);
    expect(run.observations.map(({ line }) => line)).toEqual([
      `${Z} p=1`,
      "wrong-twin p=1",
      "no class fits",
      "skipped: HTTP 503",
    ]);
    // The abstention is the two orders selecting different classes, each sure of its own.
    expect(answers.answers[2]?.reply).toMatchObject({
      answers: {
        forward: { choice: "class:tie-first" },
        forwardFits: { noul: 1 },
        reverse: { choice: "class:tie-second" },
        reverseFits: { noul: 1 },
      },
    });
    const total = score(run.observations, expectedClasses(CAP));
    expect(total).toEqual(CAP_TOTAL);
    expect(report(answers.origin, total)).toBe(
      "synthetic replay: eligible=4 exact=1 wrong=1 abstained=1 skipped=1 shortlist-misses=1",
    );
  });

  it("changes the score with the expected class alone, not the request or the prediction", async () => {
    const synthetic = await synthesize(runCorrectSuggest, CAP);
    const answers = rerecorded(synthetic, 3, { status: 503, reply: undefined });
    const run = await replay(runCorrectSuggest, CAP, answers);
    const before = structuredClone(run.observations);
    // The wrong fold becomes a hit; an abstention and a skip stay what they are under any class.
    expect(score(run.observations, [Z, "wrong-twin", "tie-first", "wrong-twin"])).toEqual({
      ...CAP_TOTAL,
      exact: 2,
      wrong: 0,
      shortlistMisses: 0,
    });
    expect(run.observations).toEqual(before);
    expect(score(run.observations, expectedClasses(CAP))).toEqual(CAP_TOTAL);
    // A replay takes no expected class: the same requests and lines again.
    expect((await replay(runCorrectSuggest, CAP, answers)).observations).toEqual(before);
    expect(() => score(run.observations.slice(1), expectedClasses(CAP))).toThrow(
      "3 folds for 4 expected classes; no partial score",
    );
  });
});

describe("reject broken replay", () => {
  let good: Answers;
  beforeAll(async () => {
    good = await synthesize(runCorrectSuggest, SMALL);
  });

  it.each([
    [
      "a projection of another schema",
      () => ({ ...SMALL, schema: 2 }),
      () => good,
      "replay: unknown projection schema",
      0,
    ],
    [
      "answers of another schema",
      () => SMALL,
      () => ({ ...good, schema: 2 }),
      "replay: unknown answers schema",
      0,
    ],
    [
      "a stale projection digest",
      () => ({ ...SMALL, entries: [{ class: R, note: SEEDED }, ...SMALL.entries.slice(1)] }),
      () => good,
      "replay: stale projection digest",
      0,
    ],
    [
      "answers of another projection",
      () => SMALL,
      () => ({ ...good, projection: CAP.digest }),
      "replay: the answers were recorded for another projection digest",
      0,
    ],
    [
      "a missing recording",
      () => SMALL,
      () => ({ ...good, answers: good.answers.slice(0, -1) }),
      "replay: missing recording: 4 for 5 folds",
      0,
    ],
    [
      "an extra recording",
      () => SMALL,
      () => ({ ...good, answers: [...good.answers, ...good.answers.slice(0, 1)] }),
      "replay: extra recording: 6 for 5 folds",
      0,
    ],
    [
      "a wrong request binding among the right number of recordings",
      () => SMALL,
      // The third and the fourth recording change places: five recordings, as before.
      () => ({ ...good, answers: [0, 1, 3, 2, 4].flatMap((fold) => good.answers[fold] ?? []) }),
      "replay: fold 3 of 5: the request does not match its recording; nothing replaced",
      3,
    ],
  ])(
    "rejects %s without a fallback or a partial score",
    async (_name, projection, answers, message, requests) => {
      const fetched = destinations();
      expect(good.answers).toHaveLength(5);
      const result = await replay(runCorrectSuggest, projection(), answers()).catch(
        (error: unknown) => error,
      );
      // No observations come back, so there is nothing to score.
      expect(result).toBeInstanceOf(Error);
      expect(result).toMatchObject({ message: expect.stringContaining(message) as unknown });
      // Refused before anything is asked, or ended at the unbound request: the stub only.
      expect(fetched()).toHaveLength(requests);
      for (const url of fetched()) expect(url).toMatch(LOOPBACK);
    },
  );
});

describe("repository queue replay", () => {
  const DIR = join(import.meta.dirname, "../../../../fixtures/corrections/suggest/replay");
  function fixtures() {
    const texts = ["queue.json", "answers.json"].map((name) =>
      readFileSync(join(DIR, name), "utf8"),
    );
    const [queue = "", answers = ""] = texts;
    return {
      texts,
      queue: JSON.parse(queue) as Projection,
      answers: JSON.parse(answers) as Answers,
    };
  }

  it("replays the frozen projection twice with the same result and prints the aggregate", async () => {
    const { texts, queue, answers } = fixtures();
    // Counted here, not by the helper: rows of a real class that another row shares.
    const real = queue.entries.map((row) => row.class).filter((name) => !NONCLASSES.includes(name));
    const eligible = real.filter((name) => real.indexOf(name) !== real.lastIndexOf(name)).length;
    expect(eligible).toBeGreaterThan(0);
    expect(queue).toMatchObject({ rows: queue.entries.length, eligible });

    const fetched = destinations();
    const first = await replay(runCorrectSuggest, queue, answers);
    const second = await replay(runCorrectSuggest, queue, answers);
    expect(second.observations).toEqual(first.observations);
    // Every fold consumed its own recording, and nothing else was asked anywhere.
    expect(first.observations.map(({ body }) => digest(body))).toEqual(
      answers.answers.map(({ request }) => request),
    );
    expect(first.observations).toHaveLength(eligible);
    expect(first.endpoint).toMatch(LOOPBACK);
    expect(second.endpoint).toMatch(LOOPBACK);
    expect(fetched()).toEqual(
      [first, second].flatMap((run) => Array.from({ length: eligible }, () => run.endpoint)),
    );
    expect([...first.changed, ...second.changed]).toEqual([]);
    expect(fixtures().texts).toEqual(texts);

    const total = score(first.observations, expectedClasses(queue));
    expect(score(second.observations, expectedClasses(queue))).toEqual(total);
    expect(total.eligible).toBe(eligible);
    expect(total.exact + total.wrong + total.abstained + total.skipped).toBe(eligible);
    // Below the limit nothing is pruned: a miss would be a row counted here that the shortlist
    // does not offer as a class.
    expect(total.shortlistMisses).toBeLessThanOrEqual(new Set(real).size > 255 ? eligible : 0);
    expect(answers.origin).toBe("synthetic");
    console.log(report(answers.origin, total));
  });

  it("holds classes, notes and provenance only, and no note in the answers", () => {
    const { texts, queue, answers } = fixtures();
    expect(Object.keys(queue)).toEqual([
      "schema",
      "source",
      "digest",
      "rows",
      "eligible",
      "entries",
    ]);
    expect(queue.source).toEqual({
      path: ".aletha/corrections.jsonl",
      revision: expect.stringMatching(/^[0-9a-f]{40}$/) as unknown,
    });
    for (const row of queue.entries) expect(Object.keys(row)).toEqual(["class", "note"]);
    // Counts, so that a failure does not print a note.
    const [, recorded = ""] = texts;
    const linked = queue.entries.filter(({ note }) => /https?:/.test(note));
    const echoed = queue.entries.filter(({ note }) => recorded.includes(JSON.stringify(note)));
    expect([linked.length, echoed.length]).toEqual([0, 0]);
    expect(answers).toMatchObject({ schema: 1, origin: "synthetic", projection: queue.digest });
    expect(answers.method).toMatch(/^No model\./);
  });

  it("keeps the synthetic answers reproducible from the request text alone", async () => {
    const { queue, answers } = fixtures();
    expect(await synthesize(runCorrectSuggest, queue)).toEqual(answers);
  });
});
