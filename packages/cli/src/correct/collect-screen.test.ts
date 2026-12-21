import { chmodSync, readdirSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { calibrateScreening } from "@aletha/core";
import type { ScreeningCalibration } from "@aletha/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { transcripts } from "../testing/index.ts";
import { runCollect } from "./correct.ts";
import type { CollectOptions } from "./correct.ts";

const { ANSWERING, POLICY, QUEUE, ROWS } = transcripts;
const { cleanup, inRepo, loopback, mergeOnMain, row, transcriptRepo } = transcripts;
type Repo = ReturnType<typeof transcriptRepo>;
type Asked = transcripts.Asked;

afterEach(async () => {
  vi.unstubAllGlobals();
  await cleanup();
});

// Made-up bands and evidence, injected to exercise the wiring: the shipped state has none.
const COUNTS = { corrections: 1, others: 1, clearNoMisses: 0, acted: 1 };
const BANDS = calibrateScreening(
  { noBelow: 0.1, yesAbove: 0.9 },
  { origin: "recorded", approval: "a test", model: ANSWERING, reviews: COUNTS, lines: COUNTS },
);
const TAG = "HACK";
const SINCE = "2026-01-01";
const UNCALIBRATED =
  "correct collect: screening not calibrated: the decision model is not asked, every signal is kept\n";

interface Item {
  readonly id: string;
  readonly comment?: string;
  readonly body?: string;
}
const itemsOf = ({ body }: Asked): Item[] =>
  (JSON.parse((JSON.parse(body) as { state: string }).state) as { items: Item[] }).items;

/** A whole reply, answers in reverse order; `p` by an item's text. */
const answered = (asked: Asked, p: (text: string) => number, model = ANSWERING) => ({
  model,
  answers: Object.fromEntries(
    itemsOf(asked)
      .map(({ id, comment = "" }) => [id, { type: "noul", noul: p(comment) }] as const)
      .reverse(),
  ),
  usage: { input_tokens: 21, output_tokens: 4 },
});
const sure = (text: string) =>
  ({ temporary: 0.97, edge: 0.9, unsure: 0.5 })[text.split(" ")[0] ?? ""] ?? 0.02;

/** Two commits with untagged and tagged comments, and one commit with a tagged one only. */
function history(repo: Repo) {
  const first = mergeOnMain(repo, "feat: retry", {
    "src/a.ts": `// temporary until the API is fixed\nconst private_code_marker = 1; // edge of the band\n// ${TAG}: tagged-marker\n`,
    "src/b.ts": "// unsure what this does\n// adds one\n",
  });
  const second = mergeOnMain(repo, "feat: cache", { "src/c.ts": "// temporary cache\n" });
  const tagged = mergeOnMain(repo, "fix: tag", { "src/d.ts": `// ${TAG}: second tagged-marker\n` });
  return { first, second, tagged };
}

const collect = (
  repo: Pick<Repo, "tree" | "env">,
  calibration?: ScreeningCalibration,
  options: Partial<CollectOptions> = {},
) => inRepo(repo, () => runCollect({ since: SINCE, ...options }, calibration));
const blob = (sha: string, path: string, line: number) =>
  `https://github.com/acme/widgets/blob/${sha}/${path}#L${String(line)}`;
const summary = (added: number, comments: number, queued: number) =>
  `correct collect: ${String(added)} entr${added === 1 ? "y" : "ies"} added to ${QUEUE} (0 revert, ${String(comments)} workaround comment, 0 review finding), ${String(queued)} already queued; main since ${SINCE}\n`;

describe("unchanged when unavailable", () => {
  const HOSTED = { decisionModel: { provider: "typesafe", model: "jev-1.14.0" } };
  const OFF = { decisionModel: undefined };

  /** What a collection without any decision model does with the same history. */
  async function plain() {
    const repo = transcriptRepo({ url: "http://127.0.0.1:9", policy: OFF });
    const { first, tagged } = history(repo);
    const result = await collect(repo, BANDS);
    const normal = (text: string) => text.replaceAll(first, "<1>").replaceAll(tagged, "<2>");
    expect(result).toEqual({
      code: 0,
      stdout: `+ unclassified ${blob(first, "src/a.ts", 3)}\n+ unclassified ${blob(tagged, "src/d.ts", 1)}\n${summary(2, 2, 0)}`,
      stderr: "",
    });
    return { stdout: normal(result.stdout), queue: normal(repo.read(QUEUE)) };
  }

  const cases: Record<string, [object?, object?, ((repo: Repo) => void)?]> = {
    "a hosted model without a key": [HOSTED],
    "an unprotected policy": [{ protectedPaths: ["src/**"] }],
    CI: [{}, { CI: "1" }],
    "the gate": [{}, { ALETHA_GATE_ROOT: "/r" }],
    "a proof run": [{}, { ALETHA_EVIDENCE_RUN: "1" }],
    "an opt-in on the branch only": [
      OFF,
      {},
      (repo) => {
        const policy = JSON.parse(repo.read(POLICY)) as object;
        const decisionModel = { provider: "local", model: "kev", baseUrl: "http://127.0.0.1:9" };
        repo.write(POLICY, JSON.stringify({ ...policy, decisionModel }));
      },
    ],
  };
  it.each(Object.entries(cases))("%s collects as without a model", async (_name, given) => {
    const [policy, extra = {}, change] = given;
    const expected = await plain();
    const { url, seen } = await loopback((asked) => answered(asked, sure));
    const repo = transcriptRepo({ url, ...(policy && { policy }) });
    const { first, tagged } = history(repo);
    change?.(repo);
    const result = await collect({ tree: repo.tree, env: { ...repo.env, ...extra } }, BANDS);
    const normal = (text: string) => text.replaceAll(first, "<1>").replaceAll(tagged, "<2>");
    expect({ ...result, stdout: normal(result.stdout) }).toEqual({
      code: 0,
      stdout: expected.stdout,
      stderr: "",
    });
    expect(normal(repo.read(QUEUE))).toBe(expected.queue);
    expect(seen).toEqual([]);
    expect(repo.staged()).toEqual([]);
  });

  it("without calibrated bands a reachable model is not asked, and the run says so", async () => {
    const expected = await plain();
    const { url, seen } = await loopback((asked) => answered(asked, () => 1));
    const repo = transcriptRepo({ url });
    const { first, tagged } = history(repo);
    const result = await collect(repo);
    const normal = (text: string) => text.replaceAll(first, "<1>").replaceAll(tagged, "<2>");
    expect({ ...result, stdout: normal(result.stdout) }).toEqual({
      code: 0,
      stdout: expected.stdout,
      stderr: UNCALIBRATED,
    });
    expect(normal(repo.read(QUEUE))).toBe(expected.queue);
    expect([seen, repo.staged()]).toEqual([[], []]);
  });

  it("local task mode never asks, not even with a queue named", async () => {
    const { url, seen } = await loopback((asked) => answered(asked, sure));
    const repo = transcriptRepo({ url });
    history(repo);
    unlinkSync(join(repo.tree, POLICY));
    const result = await collect(repo, BANDS, { file: "other.jsonl" });
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(seen).toEqual([]);
  });
});

describe("before screening calls", () => {
  const missing = { "--github": join("no", "snapshot.json") };
  it.each<[string, Partial<CollectOptions>, ((repo: Repo) => void) | null, string]>([
    ["a bad date", { since: "2026-02-30" }, null, "--since must be a YYYY-MM-DD date"],
    [
      "a malformed queue",
      {},
      (repo) => {
        repo.write(QUEUE, "{");
      },
      "is invalid; nothing written",
    ],
    [
      "no main",
      {},
      (repo) => {
        repo.git("branch", "-D", "main");
      },
      "no branch main",
    ],
    ["a missing snapshot", { github: missing["--github"] }, null, "no such file"],
  ])("%s refuses before any request", async (_name, options, change, refused) => {
    const { url, seen } = await loopback((asked) => answered(asked, sure));
    const repo = transcriptRepo({ url });
    history(repo);
    change?.(repo);
    const before = repo.read(QUEUE);
    const result = await collect(repo, BANDS, options);
    expect(result).toMatchObject({ code: 1, stdout: "" });
    expect(result.stderr).toContain(refused);
    expect([seen, repo.staged(), repo.read(QUEUE)]).toEqual([[], [], before]);
  });

  it("a history with nothing new to ask about makes no request", async () => {
    const { url, seen } = await loopback((asked) => answered(asked, sure));
    const repo = transcriptRepo({ url });
    mergeOnMain(repo, "tagged", { "src/d.ts": `// ${TAG}: tagged\n` });
    mergeOnMain(repo, "evidence", { ".aletha/evidence/9/P1.txt": "// temporary quote\n" });
    const known = mergeOnMain(repo, "known", { "src/e.ts": "// temporary known\n" });
    const dismissed = row("dismissed", "Fine.", blob(known, "src/e.ts", 1));
    repo.write(QUEUE, ROWS + dismissed);
    expect(await collect(repo, BANDS)).toMatchObject({ code: 0, stderr: "" });
    expect(seen).toEqual([]);
    expect(repo.read(QUEUE)).toContain(dismissed);
  });
});

describe("screen by commit", () => {
  it("asks once per commit, adds clear yeses only and nothing twice", async () => {
    const { url, seen } = await loopback((asked) => answered(asked, sure));
    const repo = transcriptRepo({ url });
    const { first, second, tagged } = history(repo);
    const yes = (sha: string, p = "yes") =>
      `decision: commit ${sha.slice(0, 7)} q1 = ${p} (model: ${ANSWERING})\n`;
    expect(await collect(repo, BANDS)).toEqual({
      code: 0,
      stdout:
        [
          blob(first, "src/a.ts", 3),
          blob(tagged, "src/d.ts", 1),
          blob(first, "src/a.ts", 1),
          blob(second, "src/c.ts", 1),
        ]
          .map((source) => `+ unclassified ${source}\n`)
          .join("") + summary(4, 4, 0),
      stderr: yes(first) + yes(second),
    });
    expect(seen.map((asked) => itemsOf(asked))).toEqual([
      [
        { id: "q1", comment: "temporary until the API is fixed" },
        { id: "q2", comment: "edge of the band" },
        { id: "q3", comment: "unsure what this does" },
        { id: "q4", comment: "adds one" },
      ],
      [{ id: "q1", comment: "temporary cache" }],
    ]);
    for (const { call, headers, body } of seen) {
      expect(call).toBe("POST /v1/systemone");
      expect(headers).not.toHaveProperty("authorization");
      expect(body).not.toMatch(/marker|src\/|feat:|corrections|acme|github/);
      expect(body).not.toContain(first);
    }

    const queue = repo.read(QUEUE);
    expect(await collect(repo, BANDS)).toMatchObject({ code: 0, stdout: summary(0, 0, 2) });
    expect(repo.read(QUEUE)).toBe(queue);
    // Only what is still open was asked again: the two additions are queued now.
    expect(seen.slice(2).map((asked) => itemsOf(asked).map(({ comment }) => comment))).toEqual([
      ["edge of the band", "unsure what this does", "adds one"],
    ]);
  });
});

describe("screening fallback and usage", () => {
  const MARK = "private-response-marker";
  it.each<[string, (asked: Asked) => transcripts.Answer, string, number]>([
    ["an HTTP failure", () => ({ status: 503, text: MARK }), "HTTP 503", 1],
    ["a malformed response", () => ({ status: 200, text: `{${MARK}` }), "invalid JSON", 1],
    [
      "a missing answer",
      (asked) => {
        const { answers, ...rest } = answered(asked, sure);
        return { ...rest, answers: Object.fromEntries(Object.entries(answers).slice(1)) };
      },
      "invalid response",
      2,
    ],
    ["another model", (asked) => answered(asked, sure, "kev-9.9"), "not the calibrated model", 2],
    [
      "a hostile model",
      (asked) => answered(asked, sure, `kev\n+ unclassified ${MARK}`),
      "not the calibrated model",
      1,
    ],
  ])(
    "%s adds nothing for its commit; the next one is screened",
    async (_name, answer, reason, measured) => {
      const { url, seen } = await loopback((asked, index) =>
        index === 0 ? answer(asked) : answered(asked, sure),
      );
      const repo = transcriptRepo({ url });
      const { first, second } = history(repo);
      const { code, stdout, stderr } = await collect(repo, BANDS);
      expect(code).toBe(0);
      expect(
        stdout.endsWith(`+ unclassified ${blob(second, "src/c.ts", 1)}\n${summary(3, 3, 0)}`),
      ).toBe(true);
      expect(stdout).not.toContain(blob(first, "src/a.ts", 1));
      expect(stderr).toBe(
        `correct collect: commit ${first.slice(0, 7)} not screened: ${reason}; its signals are unchanged\n` +
          `decision: commit ${second.slice(0, 7)} q1 = yes (model: ${ANSWERING})\n`,
      );
      expect(seen).toHaveLength(2);
      const calls = repo.staged();
      expect(calls).toHaveLength(2);
      expect(calls.filter((call) => call.measurement === "measured")).toHaveLength(measured);
      expect(JSON.stringify(calls)).not.toContain("marker");
    },
  );

  it("a timeout adds nothing for its commit", async () => {
    const { url } = await loopback((asked) => answered(asked, sure));
    const repo = transcriptRepo({ url });
    const { first } = history(repo);
    const real = globalThis.fetch;
    let index = 0;
    vi.stubGlobal("fetch", (...args: Parameters<typeof fetch>) =>
      index++ === 0 ? Promise.reject(new DOMException("late", "TimeoutError")) : real(...args),
    );
    const { stdout, stderr } = await collect(repo, BANDS);
    expect(stderr).toContain(`commit ${first.slice(0, 7)} not screened: timeout;`);
    expect(stdout).toContain(summary(3, 3, 0));
  });
});

describe("preserve queue while waiting", () => {
  it("an edit made while the model answers is not overwritten", async () => {
    const edited = ROWS + row("wrong-layer", "Edited.", "https://example.invalid/3");
    const { url } = await loopback((asked, index) => {
      if (index === 1) writeFileSync(join(repo.tree, QUEUE), edited);
      return answered(asked, sure);
    });
    const repo = transcriptRepo({ url });
    history(repo);
    const result = await collect(repo, BANDS);
    expect(result).toMatchObject({ code: 1, stdout: "" });
    expect(result.stderr).toContain(
      `correct: ${QUEUE} changed while this command ran; nothing written\n`,
    );
    expect(repo.read(QUEUE)).toBe(edited);
  });

  it("a failed write leaves the queue and no temp file", async () => {
    const { url } = await loopback((asked, index) => {
      if (index === 1) chmodSync(join(repo.tree, ".aletha"), 0o500);
      return answered(asked, sure);
    });
    const repo = transcriptRepo({ url });
    history(repo);
    const result = await collect(repo, BANDS);
    chmodSync(join(repo.tree, ".aletha"), 0o755);
    expect(result).toMatchObject({ code: 1, stdout: "" });
    expect(repo.read(QUEUE)).toBe(ROWS);
    expect(readdirSync(join(repo.tree, ".aletha")).filter((name) => name.includes("tmp"))).toEqual(
      [],
    );
  });

  it("a linked queue keeps its link, target and mode", async () => {
    const { url } = await loopback((asked) => answered(asked, sure));
    const repo = transcriptRepo({ url });
    history(repo);
    const target = join(repo.home, "queue.jsonl");
    writeFileSync(target, ROWS, { mode: 0o640 });
    symlinkSync(target, join(repo.tree, "linked.jsonl"));
    expect(await collect(repo, BANDS, { file: "linked.jsonl" })).toMatchObject({ code: 0 });
    expect(repo.read("linked.jsonl").startsWith(ROWS)).toBe(true);
    expect(repo.read("linked.jsonl").trimEnd().split("\n")).toHaveLength(6);
    expect(statSync(target).mode & 0o777).toBe(0o640);
  });
});

describe("screening call attribution", () => {
  it("measures an all-unsure batch once, for the ticket at work", async () => {
    const { url } = await loopback((asked) => answered(asked, () => 0.5));
    const repo = transcriptRepo({ url });
    mergeOnMain(repo, "feat: for #9 (#9)", { "src/c.ts": "// one more\n// and another\n" });
    expect(await collect(repo, BANDS)).toMatchObject({ code: 0, stderr: "" });
    expect(repo.staged()).toEqual([
      {
        schema: 2,
        callId: expect.any(String) as unknown,
        issue: 7,
        at: expect.any(String) as unknown,
        provider: "local",
        measurement: "measured",
        model: ANSWERING,
        input: 21,
        output: 4,
      },
    ]);
  });

  it("changes no row off a ticket branch or when nothing can be staged", async () => {
    const { url } = await loopback((asked) => answered(asked, sure));
    const loose = transcriptRepo({ url, branch: "scratch" });
    history(loose);
    expect((await collect(loose, BANDS)).stdout).toContain(summary(4, 4, 0));
    expect(loose.staged()).toEqual([]);

    const blocked = transcriptRepo({ url });
    history(blocked);
    blocked.write(".aletha/.cache/usage", "in the way");
    const result = await collect(blocked, BANDS);
    expect(result.stdout).toContain(summary(4, 4, 0));
    expect(result.stderr.endsWith("correct collect: usage not staged\n")).toBe(true);
  });
});
