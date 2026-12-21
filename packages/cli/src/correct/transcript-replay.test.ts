import { createHash } from "node:crypto";
import { linkSync, renameSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  TranscriptReplayError,
  joinTranscriptLabels,
  parseTranscriptLabels,
  parseTranscriptRecordings,
  parseTranscriptSession,
  readTranscriptScreen,
  replayTranscriptScreening,
  transcriptCandidates,
  transcriptReplayReport,
  transcriptScreens,
} from "@aletha/core";
import type { Correction, TranscriptRecordings, TranscriptStep } from "@aletha/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { transcripts } from "../testing/index.ts";
import { replayTranscripts } from "../index.ts";
import type { TranscriptReplayOptions } from "../index.ts";

const { ALIAS, ANSWERING, CACHE, QUEUE, SESSION_ID } = transcripts;
const { classed, cleanup, screened, sessionOf, sourceOf, transcriptRepo } = transcripts;

// Synthetic, inline controls only: they show that the replay counts and refuses, never how well a
// model does. No private file, network or model.
const disk = vi.hoisted(() => ({ on: false, touched: [] as string[] }));
vi.mock(import("node:fs"), async (importOriginal) => {
  const fs = await importOriginal();
  const watched = (name: "openSync" | "lstatSync" | "readdirSync" | "readFileSync") => {
    const real = fs[name] as (...args: unknown[]) => unknown;
    return (...args: unknown[]) => {
      if (disk.on) disk.touched.push(String(args[0]));
      return real(...args);
    };
  };
  const overrides = {
    openSync: watched("openSync") as typeof fs.openSync,
    lstatSync: watched("lstatSync") as typeof fs.lstatSync,
    readdirSync: watched("readdirSync") as typeof fs.readdirSync,
    readFileSync: watched("readFileSync") as typeof fs.readFileSync,
  };
  return { ...fs, ...overrides, default: { ...fs.default, ...overrides } };
});

const fetched = vi.fn<typeof fetch>(() => Promise.reject(new Error("network trapped")));
beforeEach(() => {
  vi.stubGlobal("fetch", fetched);
});
afterEach(async () => {
  disk.on = false;
  vi.unstubAllGlobals();
  expect(fetched).not.toHaveBeenCalled();
  await cleanup();
});

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const human = (turn: number, text: string) => ({ turn, role: "human" as const, text });
const OTHER = "5b0c6f1e-2d3a-4c4b-8d5e-6f7a8b9c0d1e";
const session = (turns: Parameters<typeof sessionOf>[0], id = SESSION_ID) =>
  transcriptCandidates(parseTranscriptSession(sessionOf(turns, id)));
const entry = (name: string, source: string, note = `Example of ${name}.`): Correction => ({
  date: "2026-11-03",
  class: name,
  source,
  note,
  rule: null,
});
const pull = (n: number) => `https://github.com/acme/widgets/pull/${String(n)}`;
const review = (turn: string, label: string, of: string | null = null) => ({
  turn,
  label,
  entry: of,
});
type Labels = Parameters<typeof replayTranscriptScreening>[1];
const labelled = (entries: readonly Correction[], reviews: readonly object[]): Labels =>
  parseTranscriptLabels(JSON.stringify({ schema: 1, entries, reviews }));

/** The answers a control gives: a probability or a reason, and for the class step a pick. */
interface Script {
  readonly screen: (human: string) => number | string;
  readonly classes?: (
    human: string,
  ) => readonly [forward: string, reverse?: string, fits?: number] | string;
}

/** Recordings of `script` for the production requests of `sessions`, bound to their bytes. */
function record(
  sessions: ReturnType<typeof session>[],
  labels: Labels,
  { screen, classes = () => "timeout" }: Script,
): TranscriptRecordings {
  const { queued } = joinTranscriptLabels(labels, sessions);
  const recordings: object[] = [];
  const add = (stage: "screen" | "class", turn: string, step: TranscriptStep, text: string) => {
    if ("skipped" in step) return undefined;
    const body = JSON.stringify({ model: ALIAS, ...step.request });
    const bound = { stage, turn, request: `sha256:${sha256(body)}` };
    const says = stage === "screen" ? screen(text) : classes(text);
    if (typeof says === "string") {
      recordings.push({ ...bound, unavailable: says });
      return { skipped: says };
    }
    const asked = { call: "", headers: {}, body, step: stage, human: text };
    const reply = typeof says === "number" ? screened(says) : classed(asked, ...says);
    recordings.push({ ...bound, reply });
    return { model: ANSWERING, answers: reply.answers, inputTokens: 0 } as never;
  };
  for (const candidates of sessions) {
    for (const step of transcriptScreens(candidates, { queued, model: ALIAS })) {
      const { source, window } = step.candidate;
      const outcome = readTranscriptScreen(step, add("screen", source, step.step, window.human));
      if (outcome.verdict === "yes") add("class", source, outcome.signal.step, window.human);
    }
  }
  const head = { schema: 1, origin: "synthetic", requestModel: ALIAS, model: ANSWERING };
  return parseTranscriptRecordings(JSON.stringify({ ...head, recordings }));
}

describe("private replay requires consent", () => {
  const TURNS = [human(1, "Wrong; private-turn-marker.")];
  const entries = [entry("wrong-layer", pull(1)), entry("missing-evidence", pull(2))];
  const labels = { schema: 1, entries, reviews: [review(sourceOf(1), "correction", pull(1))] };
  const names = { sessions: ["a.json"], labels: "labels.json", recordings: "recordings.json" };
  const approved = { origin: "recorded", approval: "the owner, 2026-12-21" };

  function repo(change: { recordings?: object; labels?: object } = {}) {
    const parsed = labelled(labels.entries, labels.reviews);
    const tape = record([session(TURNS)], parsed, {
      screen: () => 0.9,
      classes: () => ["missing-evidence"],
    });
    const made = transcriptRepo({ url: "http://127.0.0.1:9" });
    const put = (name: string, value: object | string) => {
      const text = typeof value === "string" ? value : JSON.stringify(value);
      made.write(`${CACHE}/${name}`, text, 0o600);
    };
    put("a.json", sessionOf(TURNS));
    put("labels.json", { ...labels, ...change.labels });
    put("recordings.json", { ...tape, ...approved, ...change.recordings });
    return made;
  }

  function run(
    { tree, env }: ReturnType<typeof repo>,
    options: Partial<TranscriptReplayOptions> = {},
  ) {
    disk.touched = [];
    disk.on = true;
    try {
      return replayTranscripts({ cwd: tree, env, consent: true, ...names, ...options });
    } finally {
      disk.on = false;
    }
  }
  const opened = () => disk.touched.filter((path) => path.includes("/.cache/"));

  it("the approved control is measured, and writes or stages nothing", () => {
    const made = repo();
    const before = made.read(QUEUE);
    const result = run(made);
    expect(result).toMatchObject({ measured: true, missing: [] });
    expect(result).toHaveProperty("report");
    expect(JSON.stringify(result)).not.toMatch(/marker|transcript:|wrong-layer|github|0f8e2c4a/);
    expect(made.read(QUEUE)).toBe(before);
    expect(made.staged()).toEqual([]);
    expect(made.git("status", "--porcelain")).toBe("");
  });

  it.each([
    ["withheld consent", { consent: undefined }],
    ["consent given as text", { consent: "true" as never }],
  ])("%s touches no file", (_name, options) => {
    expect(run(repo(), options)).toEqual({
      refused: "no explicit consent to read private replay files",
      fix: "the owner consents for this call only, naming each file",
    });
    expect(disk.touched).toEqual([]);
  });

  it.each([
    ["sessions", { sessions: [] }],
    ["labels", { labels: undefined }],
    ["recordings", { recordings: undefined }],
  ])("without named %s nothing is searched or measured", (missing, options) => {
    expect(run(repo(), options)).toEqual({ measured: false, missing: [missing] });
    expect(disk.touched).toEqual([]);
  });

  it.each([
    [
      "a remote reference",
      { labels: "https://example.invalid/labels.json" },
      "the labels file is not named by one basename ending in .json",
    ],
    [
      "a path",
      { sessions: [`${CACHE}/a.json`] },
      "the session is not named by one basename ending in .json",
    ],
    ["a name given twice", { sessions: ["a.json", "A.json"] }, "a file is named twice"],
  ])("%s is refused before any file is looked at", (_name, options, refused) => {
    expect(run(repo(), options)).toMatchObject({ refused });
    expect(disk.touched).toEqual([]);
  });

  it.each([
    ["CI", { CI: "1" }, "in CI"],
    ["the gate", { ALETHA_GATE_JUDGE: "/j" }, "inside the gate"],
    ["a proof run", { ALETHA_EVIDENCE_RUN: "1" }, "inside a proof run"],
  ])("%s reads nothing", (_name, extra, refused) => {
    const made = repo();
    expect(run(made, { env: { ...made.env, ...extra } })).toMatchObject({ refused });
    expect(opened()).toEqual([]);
  });

  type Change = (file: string, copy: string) => void;
  const files: [string, string, Change, string][] = [
    [
      "a linked session",
      "a.json",
      (file, copy) => {
        renameSync(file, copy);
        symlinkSync(copy, file);
      },
      "the session file is a symbolic link",
    ],
    [
      "labels with a second name",
      "labels.json",
      (file, copy) => {
        linkSync(file, copy);
      },
      "the labels file has more than one name",
    ],
    [
      "oversized recordings",
      "recordings.json",
      (file) => {
        truncateSync(file, 16_777_217);
      },
      "the recordings file takes more than 16777216 bytes",
    ],
    [
      "labels that are no JSON",
      "labels.json",
      (file) => {
        writeFileSync(file, "private-label-marker");
      },
      "the labels are not valid",
    ],
    [
      "a raw log for a session",
      "a.json",
      (file) => {
        writeFileSync(file, '{"type":"private-log-marker"}\n{}\n');
      },
      "the session file is not a valid normalized session",
    ],
  ];
  it.each(files)("%s is refused whole", (_name, name, change, refused) => {
    const made = repo();
    change(join(made.tree, CACHE, name), join(made.home, "copy.json"));
    const result = run(made);
    expect(result).toEqual({ refused, fix: expect.any(String) as unknown });
    expect(JSON.stringify(result)).not.toContain("marker");
  });

  it.each([
    ["without an approval", { approval: undefined }],
    ["of a synthetic control", { origin: "synthetic" }],
  ])("recordings %s measure nothing, and no label or session is opened", (_name, recordings) => {
    expect(run(repo({ recordings }))).toEqual({
      measured: false,
      missing: ["approved recordings of a model"],
    });
    expect(new Set(opened().filter((path) => path.endsWith(".json")))).toEqual(
      new Set([expect.stringMatching(/recordings\.json$/)]),
    );
  });

  it("approved recordings without a reviewed label measure nothing", () => {
    // The row of the turn is held out with or without its review, by its occurrence or not at all.
    const direct = [entry("wrong-layer", sourceOf(1)), entry("missing-evidence", pull(2))];
    const tape = record([session(TURNS)], labelled(direct, []), { screen: () => 0.1 });
    const made = repo({
      labels: { entries: direct, reviews: [] },
      recordings: { ...tape, ...approved },
    });
    const result = run(made);
    expect(result).toMatchObject({ measured: false, missing: ["reviewed labels"] });
    expect("report" in result && result.report[0]).toBe(
      "transcript replay: not measured; missing: reviewed labels",
    );
  });
});

describe("hold out transcript labels", () => {
  const SAME = "You skipped the proof run.";
  const A = [human(1, SAME), human(2, "Maybe rename it."), human(3, SAME), human(4, "Go on.")];
  const B = [human(1, SAME), human(2, "Unclear to me."), human(3, "Old signal."), human(4, "Hi.")];
  const sessions = [session(A), session(B, OTHER)];
  const rows = [
    entry("missing-evidence", pull(1), "held-out-example-one"),
    entry("missing-evidence", `${pull(1)}#discussion_r1`, "held-out-same-pull"),
    entry("wrong-layer", sourceOf(1, OTHER), "held-out-direct"),
    entry("unclassified", sourceOf(4), "held-out-untriaged"),
    entry("revert", pull(3), "held-out-legacy"),
    entry("flaky-test", sourceOf(4, OTHER), "held-out-unreviewed"),
    entry("flaky-test", pull(8), "kept-example"),
    entry("missing-evidence", pull(9), "kept-example-two"),
    entry("dismissed", pull(10), "kept-dismissed"),
  ];
  const reviews = [
    review(sourceOf(1), "correction", pull(1)),
    review(sourceOf(3), "not-correction"),
    review(sourceOf(1, OTHER), "correction"),
    review(sourceOf(2, OTHER), "ambiguous"),
    review(sourceOf(3, OTHER), "correction", pull(3)),
  ];
  const script: Script = { screen: () => 0.9, classes: () => ["missing-evidence"] };

  /** Every body of the replay, in order: what its digests were made of. */
  function bodies(labels: Labels): string[] {
    const seen: string[] = [];
    replayTranscriptScreening(sessions, labels, record(sessions, labels, script), (text) => {
      seen.push(text);
      return sha256(text);
    });
    return seen;
  }

  it("asks both steps of every turn with no row, source or label of an evaluated session", () => {
    const asked = bodies(labelled(rows, reviews));
    expect(asked).toHaveLength(16);
    expect(asked.join("\n")).not.toMatch(/held-out|transcript:|pull\/|not-correction|ambiguous/);
    expect(asked.join("\n")).not.toContain("wrong-layer");
    expect(asked.filter((body) => body.includes("kept-example-two"))).toHaveLength(8);
  });

  it("joins by source only and keeps every kind of label apart", () => {
    const { turns, unmatched } = joinTranscriptLabels(labelled(rows, reviews), sessions);
    expect([...turns.values()]).toEqual([
      { standing: "correction", expected: "missing-evidence" },
      { standing: "absent", expected: null },
      // The same text as turn 1, which is a correction.
      { standing: "not-correction", expected: null },
      { standing: "untriaged", expected: null },
      { standing: "correction", expected: "wrong-layer" },
      { standing: "ambiguous", expected: null },
      { standing: "untriaged", expected: null },
      { standing: "unreviewed", expected: null },
    ]);
    expect(unmatched).toBe(3);
  });

  it("a changed expected class changes the comparison, not a request or a prediction", () => {
    const labels = labelled(rows, reviews);
    const tape = record(sessions, labels, script);
    const relabelled = labelled(
      rows.map((row) =>
        row.source === sourceOf(1, OTHER) ? { ...row, class: "missing-evidence" } : row,
      ),
      reviews,
    );
    expect(bodies(relabelled)).toEqual(bodies(labels));
    // The recordings of the first labels still bind.
    const before = replayTranscriptScreening(sessions, labels, tape, sha256).score;
    const after = replayTranscriptScreening(sessions, relabelled, tape, sha256).score;
    expect(after.screening).toEqual(before.screening);
    expect(before.classes).toMatchObject({ eligible: 2, exact: 1, wrong: 1, notOffered: 1 });
    expect(after.classes).toMatchObject({ eligible: 2, exact: 2, wrong: 0, notOffered: 0 });
  });
});

describe("reject unbound transcript replay", () => {
  const sessions = [session([human(1, "Wrong."), human(2, "Wrong again.")])];
  const entries = [entry("wrong-layer", pull(1)), entry("flaky-test", pull(2))];
  const first = review(sourceOf(1), "correction", pull(1));
  const labels = labelled(entries, [first]);
  const good = record(sessions, labels, { screen: () => 0.9, classes: () => ["flaky-test"] });
  const at = (index: number, change: object): TranscriptRecordings => ({
    ...good,
    recordings: good.recordings.map((one, i) => (i === index ? { ...one, ...change } : one)),
  });
  const [screen, choice, ...rest] = good.recordings;

  it("the control replays", () => {
    expect(good.recordings.map(({ stage }) => stage)).toEqual([
      "screen",
      "class",
      "screen",
      "class",
    ]);
    expect(replayTranscriptScreening(sessions, labels, good, sha256).score.classes.eligible).toBe(
      1,
    );
  });

  it.each([
    [
      "a stale request digest",
      at(0, { request: `sha256:${"0".repeat(64)}` }),
      "recording 1 was made for another request",
    ],
    [
      "swapped steps",
      { ...good, recordings: [choice, screen, ...rest] as never },
      "recording 1 is of the other step",
    ],
    ["another turn", at(2, { turn: sourceOf(1) }), "recording 3 is of another turn"],
    [
      "another answering model",
      at(0, { reply: screened(0.9, "kev-2.0") }),
      "recording 1 names another answering model",
    ],
    [
      "another requested model",
      { ...good, requestModel: "kev-other" },
      "recording 1 was made for another request",
    ],
    [
      "a missing recording",
      { ...good, recordings: good.recordings.slice(0, 3) },
      "recording 4 is missing",
    ],
    [
      "a surplus recording",
      { ...good, recordings: [...good.recordings, ...rest] },
      "2 surplus recording(s)",
    ],
    [
      "a malformed response",
      at(1, { reply: screened(0.9) }),
      "recording 2 holds no answer to its request",
    ],
  ])("%s ends the replay without a count", (_name, recordings, message) => {
    const replay = () => replayTranscriptScreening(sessions, labels, recordings, sha256);
    expect(replay).toThrow(TranscriptReplayError);
    expect(replay).toThrow(message);
  });

  it.each([
    ["a moving alias", { model: "kev-latest" }],
    ["a model without a version", { model: "kev" }],
    [
      "an unknown reason",
      { recordings: [{ ...screen, reply: undefined, unavailable: "felt like it" }] },
    ],
    ["another key", { note: "x" }],
  ])("recordings with %s are not read", (_name, change) => {
    expect(() => parseTranscriptRecordings(JSON.stringify({ ...good, ...change }))).toThrow(
      "the recordings are not valid",
    );
  });

  it.each([
    [
      "two reviews of one turn",
      entries,
      [first, review(sourceOf(1), "ambiguous", pull(2))],
      "two reviews name the same turn",
    ],
    [
      "two turns for one row",
      entries,
      [first, review(sourceOf(2), "correction", pull(1))],
      "two reviews name the same queue row",
    ],
    [
      "a review of an unknown turn",
      entries,
      [review(sourceOf(7), "not-correction")],
      "a review names a turn that is in none of the sessions",
    ],
    [
      "a review of an unknown row",
      entries,
      [review(sourceOf(1), "correction", pull(5))],
      "a review names a queue row that is not there",
    ],
    [
      "a correction without a row",
      entries,
      [review(sourceOf(1), "correction")],
      "a review calls a turn a correction without a classified queue row",
    ],
    [
      "a correction that was dismissed",
      [entry("dismissed", pull(1))],
      [first],
      "a review calls a turn a correction without a classified queue row",
    ],
    [
      "no correction with a class",
      entries,
      [review(sourceOf(1), "not-correction", pull(1))],
      "a review calls a turn no correction although its queue row has a class",
    ],
    [
      "two rows of one source",
      [...entries, entry("other", pull(1))],
      [first],
      "two queue rows share the source of a labelled turn",
    ],
    [
      "two classes for one turn",
      [...entries, entry("other", sourceOf(1))],
      [first],
      "two queue rows of one turn have different classes",
    ],
  ])("%s is refused", (_name, rows, reviews, message) => {
    expect(() =>
      replayTranscriptScreening(sessions, labelled(rows, reviews), good, sha256),
    ).toThrow(message);
  });

  it("the same session twice is refused, whatever turns each file holds", () => {
    const twice = [...sessions, session([human(9, "More.")])];
    expect(() => replayTranscriptScreening(twice, labels, good, sha256)).toThrow(
      "a session is given twice",
    );
  });
});

describe("count transcript outcomes", () => {
  // Corrections: 1 to 8. Reviewed negatives: 9 to 11. Unreviewed: 12.
  const TEXTS = [
    "exact",
    "wrong",
    "veto",
    "failed",
    "pruned",
    "missed",
    "unsure",
    "silent",
    "false alarm",
    "calm",
    "vague",
    "unknown",
  ];
  const sessions = [session(TEXTS.map((text, i) => human(i + 1, text)))];
  const rows = [
    ...TEXTS.slice(0, 8).map((text, i) => entry(text === "pruned" ? "gone" : "right", pull(i + 1))),
    entry("right", pull(20)),
    entry("other", pull(21)),
  ];
  const reviews = [
    ...TEXTS.slice(0, 8).map((_, i) => review(sourceOf(i + 1), "correction", pull(i + 1))),
    ...[9, 10, 11].map((turn) => review(sourceOf(turn), "not-correction")),
  ];
  const p: Record<string, number | string> = {
    missed: 0.05,
    unsure: 0.5,
    silent: "timeout",
    calm: 0.1,
    vague: 0.7,
    unknown: 0.2,
  };
  const script: Script = {
    screen: (text) => p[text] ?? 0.9,
    classes: (text) => {
      if (text === "failed") return "HTTP 503";
      if (text === "wrong") return ["other"];
      return text === "veto" ? ["right", "right", 0.2] : ["right"];
    },
  };

  it("counts every outcome over its own denominator, twice the same", () => {
    const labels = labelled(rows, reviews);
    const tape = record(sessions, labels, script);
    const result = replayTranscriptScreening(sessions, labels, tape, sha256);
    const none = { turns: 0, yes: 0, no: 0, unsure: 0, unavailable: 0 };
    expect(result).toEqual({
      measured: false,
      missing: ["approved recordings of a model"],
      score: {
        sessions: 1,
        unmatched: 2,
        screening: {
          correction: { turns: 8, yes: 5, no: 1, unsure: 1, unavailable: 1 },
          "not-correction": { turns: 3, yes: 1, no: 1, unsure: 1, unavailable: 0 },
          ambiguous: none,
          untriaged: none,
          unreviewed: none,
          absent: { ...none, turns: 1, no: 1 },
        },
        classes: { eligible: 5, exact: 1, wrong: 2, abstained: 1, unavailable: 1, notOffered: 1 },
      },
    });
    const report = transcriptReplayReport(result);
    expect(report.slice(0, 5)).toEqual([
      "transcript replay: not measured; missing: approved recordings of a model",
      "sessions=1 queue rows about no turn=2",
      "corrections: yes=5/8 unsure=1/8 no=1/8 unavailable=1/8",
      "not corrections: false-positives=1/3 unsure=1/3 no=1/3 unavailable=0/3",
      "classes: exact=1/5 wrong=2/5 abstained=1/5 unavailable=1/5 not-offered=1/5",
    ]);
    expect(report.at(-1)).toBe(
      "absent: 1 turn(s), yes=0 unsure=0 no=1 unavailable=0; no label, not scored",
    );
    const again = replayTranscriptScreening(sessions, labels, tape, sha256);
    expect(transcriptReplayReport(again)).toEqual(report);
    expect(report.join("\n")).not.toMatch(/false alarm|transcript:|0f8e2c4a|github|kev|right/);
  });

  it("gives no rate for a population that is not there", () => {
    const labels = labelled(rows, []);
    const tape = record(sessions, labels, { screen: () => 0.9 });
    const result = replayTranscriptScreening(
      sessions,
      labels,
      { ...tape, origin: "recorded", approval: "x" },
      sha256,
    );
    expect(result).toMatchObject({ measured: false, missing: ["reviewed labels"] });
    expect(transcriptReplayReport(result).slice(2, 5)).toEqual([
      "corrections: not measured (no confirmed correction)",
      "not corrections: not measured (no reviewed negative)",
      "classes: not measured (no confirmed correction answered yes)",
    ]);
  });
});
