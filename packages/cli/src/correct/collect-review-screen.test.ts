import { readFileSync } from "node:fs";
import { join } from "node:path";
import { calibrateScreening } from "@aletha/core";
import type { ScreeningCalibration } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { transcripts } from "../testing/index.ts";
import { runCollect } from "./correct.ts";

const { ANSWERING, CACHE, POLICY, QUEUE, ROWS } = transcripts;
const { cleanup, inRepo, loopback, mergeOnMain, row, transcriptRepo } = transcripts;
type Repo = ReturnType<typeof transcriptRepo>;
type Asked = transcripts.Asked;

afterEach(cleanup);

// Made-up bands and evidence, injected to exercise the wiring: the shipped state has none.
const COUNTS = { corrections: 1, others: 1, clearNoMisses: 0, acted: 1 };
const BANDS = calibrateScreening(
  { noBelow: 0.1, yesAbove: 0.9 },
  { origin: "recorded", approval: "a test", model: ANSWERING, reviews: COUNTS, lines: COUNTS },
);
const FIXTURE = join(
  import.meta.dirname,
  "../../../../fixtures/corrections/screening/review-snapshot.json",
);
interface Envelope {
  readonly snapshot: { readonly repo: string; readonly since: string };
  readonly contexts: readonly { source: string; body: string; diffHunk: string }[];
}
const CAPTURE = readFileSync(FIXTURE, "utf8");
const envelope = JSON.parse(CAPTURE) as Envelope;
const SINCE = "2026-11-10";
const FILE = `${CACHE}/review-context.json`;
const url_ = "https://github.com/acme/widgets/pull";
const start = (pull: number, id: number) => `${url_}/${String(pull)}#discussion_r${String(id)}`;
const LINE = "github snapshot: acme/widgets from 2026-11-01, fetched 2026-11-23T12:00:00Z";
const UNCALIBRATED =
  "correct collect: screening not calibrated: the decision model is not asked, every signal is kept\n";

interface Item {
  readonly id: string;
  readonly comment: string;
  readonly diffHunk?: string;
}
const itemsOf = ({ body }: Asked): Item[] =>
  (JSON.parse((JSON.parse(body) as { state: string }).state) as { items: Item[] }).items;
const answered = (asked: Asked, p: (item: Item) => number) => ({
  model: ANSWERING,
  answers: Object.fromEntries(
    itemsOf(asked)
      .map((item) => [item.id, { type: "noul", noul: p(item) }] as const)
      .reverse(),
  ),
  usage: { input_tokens: 31, output_tokens: 5 },
});
/** Clear no for a question and thanks, the cutoff for a nit, yes for a fault. */
const sure = ({ comment }: Item) =>
  /^(?:Thanks|Why)/.test(comment) ? 0.0123456789 : comment.startsWith("Nit") ? 0.1 : 0.95;

function reviewRepo(url: string, capture = CAPTURE, policy?: object): Repo {
  const repo = transcriptRepo({ url, ...(policy && { policy }) });
  repo.write(FILE, capture, 0o600);
  return repo;
}
const collect = (
  repo: Pick<Repo, "tree" | "env">,
  calibration?: ScreeningCalibration,
  since = SINCE,
) => inRepo(repo, () => runCollect({ since, github: FILE }, calibration));
const entries = (repo: Repo) =>
  repo
    .read(QUEUE)
    .slice(ROWS.length)
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => (JSON.parse(line) as { source: string }).source);
const counts = (added: number, comments: number, queued: number) =>
  `correct collect: ${String(added)} entr${added === 1 ? "y" : "ies"} added to ${QUEUE} (0 revert, 0 workaround comment, 0 review finding, 1 closed agent PR, 1 changes requested, ${String(comments)} review comment), ${String(queued)} already queued; main since ${SINCE}\n`;
/** The deterministic rows of the fixture since the date, in order. */
const DETERMINISTIC = [
  `${url_}/7`,
  `${url_}/8#pullrequestreview-3001`,
  start(8, 4001),
  start(8, 4002),
  start(8, 4003),
  start(12, 4101),
  start(12, 4102),
];

describe("review batch privacy", () => {
  it("asks once per pull request about each text with its own hunk, and nothing else", async () => {
    const { url, seen } = await loopback((asked) => answered(asked, sure));
    const repo = reviewRepo(url);
    expect(await collect(repo, BANDS)).toMatchObject({ code: 0 });
    const eligible = (pull: number) =>
      envelope.contexts
        .filter(({ source }) => source.startsWith(`${url_}/${String(pull)}#`))
        .filter(({ source }) => source !== start(8, 4000));
    expect(seen.map((asked) => itemsOf(asked))).toEqual(
      [8, 12].map((pull) =>
        eligible(pull).map(({ body, diffHunk }, i) => ({
          id: `q${String(i + 1)}`,
          comment: body,
          diffHunk,
        })),
      ),
    );
    // The same text on two hunks is two questions.
    const texts = seen.flatMap((asked) => itemsOf(asked).map(({ comment }) => comment));
    expect(texts.filter((text) => text === "Nit: rename this.")).toHaveLength(2);
    for (const { call, headers, body } of seen) {
      expect(call).toBe("POST /v1/systemone");
      expect(headers).not.toHaveProperty("authorization");
      expect(body).not.toMatch(/github|discussion|acme|feature\/|src\/|2026-|early-marker/);
    }
  });

  it("asks nothing about a start the queue already holds", async () => {
    const { url, seen } = await loopback((asked) => answered(asked, sure));
    const repo = reviewRepo(url);
    repo.write(QUEUE, ROWS + row("dismissed", "Fine.", start(12, 4101)));
    await collect(repo, BANDS);
    expect(seen.map((asked) => itemsOf(asked).length)).toEqual([3, 1]);
  });
});

describe("review omissions are visible", () => {
  const omitted = (source: string) =>
    `omitted ${source} p=0.0123456789: the model's clear no, not queued\n`;

  it("leaves out clear noes only, names each with its probability, and can recover them", async () => {
    const { url } = await loopback((asked) => answered(asked, sure));
    const repo = reviewRepo(url);
    const kept = DETERMINISTIC.filter((s) => s !== start(8, 4002) && s !== start(12, 4102));
    const added = kept.map((source) => `+ unclassified ${source}\n`).join("");
    expect(await collect(repo, BANDS)).toEqual({
      code: 0,
      stdout: `${LINE}\n${added}${omitted(start(8, 4002))}${omitted(start(12, 4102))}${counts(5, 3, 0)}`,
      stderr:
        `decision: pull #8 q2 = no (model: ${ANSWERING})\n` +
        `decision: pull #12 q2 = no (model: ${ANSWERING})\n`,
    });
    expect(entries(repo)).toEqual(kept);

    const queue = repo.read(QUEUE);
    const again = await collect(repo, BANDS);
    expect(again.stdout).toContain("0 entries added");
    expect(again.stdout).toContain("5 already queued");
    expect(repo.read(QUEUE)).toBe(queue);

    // Without screening the omitted starts are collected: nothing recorded them as dismissed.
    const plain = await collect({ tree: repo.tree, env: { ...repo.env, CI: "1" } }, BANDS);
    expect(plain.stdout).toContain("2 entries added");
    expect(entries(repo)).toEqual([...kept, start(8, 4002), start(12, 4102)]);
  });
});

describe("review screening bypass", () => {
  const all = DETERMINISTIC.map((source) => `+ unclassified ${source}\n`).join("");
  type Case = [
    { capture?: string; policy?: object; env?: object; change?: (repo: Repo) => void },
    ScreeningCalibration | undefined,
    string,
    string?,
  ];
  const cases: Record<string, Case> = {
    "without calibrated bands": [{}, undefined, UNCALIBRATED],
    "a metadata-only snapshot": [{ capture: JSON.stringify(envelope.snapshot) }, BANDS, ""],
    "a capture without contexts": [
      { capture: JSON.stringify({ ...envelope, contexts: [] }) },
      BANDS,
      "",
    ],
    "no GitHub origin": [
      { change: (repo) => repo.git("remote", "remove", "origin") },
      BANDS,
      "",
      "; not compared: no GitHub origin remote",
    ],
    "no provider": [{ policy: { decisionModel: undefined } }, BANDS, ""],
    "a hosted provider without a key": [
      { policy: { decisionModel: { provider: "typesafe", model: "jev-1.14.0" } } },
      BANDS,
      "",
    ],
    "an unprotected policy": [{ policy: { protectedPaths: ["src/**"] } }, BANDS, ""],
    "the gate": [{ env: { ALETHA_GATE_JUDGE: "/j" } }, BANDS, ""],
    "a proof run": [{ env: { ALETHA_EVIDENCE_RUN: "1" } }, BANDS, ""],
    CI: [{ env: { GITHUB_ACTIONS: "true" } }, BANDS, ""],
  };
  it.each(Object.entries(cases))("%s sends no review and keeps every row", async (_name, given) => {
    const [{ capture, policy, env = {}, change }, calibration, stderr, suffix = ""] = given;
    const { url, seen } = await loopback((asked) => answered(asked, () => 0));
    const repo = reviewRepo(url, capture, policy);
    change?.(repo);
    const result = await collect({ tree: repo.tree, env: { ...repo.env, ...env } }, calibration);
    expect(result).toEqual({
      code: 0,
      stdout: `${LINE}${suffix}\n${all}${counts(7, 5, 0)}`,
      stderr,
    });
    expect(entries(repo)).toEqual(DETERMINISTIC);
    expect([seen, repo.staged()]).toEqual([[], []]);
  });

  it.each([
    [
      "an invalid envelope",
      { ...envelope, contexts: [{ pull: 8, source: "private-marker" }] },
      SINCE,
      "is not a valid snapshot",
    ],
    [
      "another repository",
      { ...envelope, snapshot: { ...envelope.snapshot, repo: "acme/other" } },
      SINCE,
      "the snapshot is of acme/other",
    ],
    ["a date before the snapshot", envelope, "2026-10-31", "is before the snapshot's since"],
  ])("%s refuses before any request, for commits too", async (_name, capture, since, refused) => {
    const { url, seen } = await loopback((asked) => answered(asked, sure));
    const repo = reviewRepo(url, JSON.stringify(capture));
    mergeOnMain(repo, "feat", { "src/a.ts": "// temporary\n" });
    const result = await collect(repo, BANDS, since);
    expect(result).toMatchObject({ code: 1, stdout: "" });
    expect(result.stderr).toContain(refused);
    expect(result.stderr).not.toContain("private-marker");
    expect([seen, repo.read(QUEUE)]).toEqual([[], ROWS]);
  });
});

describe("review batch failure", () => {
  const MARK = "private-response-marker";
  const choice = { type: "choice", choice: "a", confidence: 1, probabilities: { a: 1 } };
  it.each<[string, (asked: Asked) => transcripts.Answer, string]>([
    ["status failure", () => ({ status: 500, text: MARK }), "HTTP 500"],
    ["invalid JSON", () => ({ status: 200, text: MARK }), "invalid JSON"],
    [
      "omitted name",
      (asked) => {
        const { answers, ...rest } = answered(asked, sure);
        return { ...rest, answers: Object.fromEntries(Object.entries(answers).slice(1)) };
      },
      "invalid response",
    ],
    [
      "wrong answer type",
      (asked) => {
        const reply = answered(asked, sure);
        return { ...reply, answers: { ...reply.answers, q1: choice } };
      },
      "invalid response",
    ],
  ])(
    "%s keeps every review of its pull request; the next is screened",
    async (_name, answer, reason) => {
      const { url } = await loopback((asked, index) =>
        index === 0 ? answer(asked) : answered(asked, sure),
      );
      const repo = reviewRepo(url);
      const { stdout, stderr } = await collect(repo, BANDS);
      expect(entries(repo)).toEqual(DETERMINISTIC.filter((source) => source !== start(12, 4102)));
      expect(stdout.match(/^omitted .*/gm)).toEqual([
        `omitted ${start(12, 4102)} p=0.0123456789: the model's clear no, not queued`,
      ]);
      expect(stderr).toBe(
        `correct collect: pull #8 not screened: ${reason}; its signals are unchanged\n` +
          `decision: pull #12 q2 = no (model: ${ANSWERING})\n`,
      );
      expect(stdout + stderr).not.toContain("marker");
      expect(repo.staged()).toHaveLength(2);
    },
  );
});

describe("combined collection", () => {
  it("keeps git before GitHub, every deterministic row, and writes once", async () => {
    const { url, seen } = await loopback((asked) => answered(asked, sure));
    const repo = reviewRepo(url);
    const sha = mergeOnMain(repo, "feat", { "src/a.ts": "// temporary fix\n// HACK: tagged\n" });
    const { code, stdout } = await collect(repo, BANDS);
    expect(code).toBe(0);
    const blob = `https://github.com/acme/widgets/blob/${sha}/src/a.ts`;
    const kept = DETERMINISTIC.filter((s) => s !== start(8, 4002) && s !== start(12, 4102));
    expect(entries(repo)).toEqual([`${blob}#L2`, `${blob}#L1`, ...kept]);
    expect(stdout).toContain(
      "7 entries added to .aletha/corrections.jsonl (0 revert, 2 workaround comment, 0 review finding, 1 closed agent PR, 1 changes requested, 3 review comment), 0 already queued",
    );
    expect(seen).toHaveLength(3);
    expect(repo.read(POLICY)).toContain(url);
  });
});

describe("screening call attribution", () => {
  it("charges the ticket at work once per batch, never a screened pull request", async () => {
    const { url } = await loopback((asked) => answered(asked, () => 0.5));
    const repo = reviewRepo(url);
    expect(await collect(repo, BANDS)).toMatchObject({ stderr: "" });
    const measured = { issue: 7, measurement: "measured", model: ANSWERING, input: 31, output: 5 };
    expect(repo.staged()).toEqual([
      expect.objectContaining(measured),
      expect.objectContaining(measured),
    ]);
  });
});
