import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { scheduler } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { metricsHistory, runCli, transcripts } from "../testing/index.ts";
import { screenTranscript } from "../index.ts";
import type { TranscriptScreening } from "../index.ts";

const { ANSWERING, PENDING, QUEUE, SESSION } = transcripts;
const { classed, cleanup, loopback, screened, sessionOf, transcriptRepo } = transcripts;
type Asked = transcripts.Asked;

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanup();
});

const PRIVATE =
  /private|marker|127\.0\.0\.1|https?:|transcript:|0f8e2c4a|session-|correction|belongs/i;
const LEDGER = ".aletha/evidence/7/usage.jsonl";
const FIELDS = ["schema", "callId", "issue", "at", "provider", "measurement"];
const MEASURED = [...FIELDS, "model", "input", "output"];

const session = (...texts: string[]) =>
  sessionOf(texts.map((text, i) => ({ turn: i + 1, role: "human", text })));

async function screening(repo: {
  tree: string;
  env: NodeJS.ProcessEnv;
}): Promise<TranscriptScreening> {
  const { tree: cwd, env } = repo;
  const result = await screenTranscript({ cwd, env, consent: true, session: SESSION });
  if ("refused" in result) throw new Error(`refused: ${result.refused}`);
  return result;
}

/** The staged calls without what differs from run to run; each ID once, each field allowed. */
function calls(staged: readonly Record<string, unknown>[]) {
  expect(new Set(staged.map((call) => call.callId)).size).toBe(staged.length);
  expect(JSON.stringify(staged)).not.toMatch(PRIVATE);
  return staged.map((call) => {
    expect(Object.keys(call)).toEqual(call.measurement === "measured" ? MEASURED : FIELDS);
    expect(call).toMatchObject({ schema: 2, issue: 7, provider: "local" });
    return call.measurement === "measured" ? [call.model, call.input, call.output] : "unknown";
  });
}

/** Backoff at once; the client's own 10 s deadline never comes. */
function noBackoff() {
  const wait = scheduler.wait.bind(scheduler);
  vi.spyOn(scheduler, "wait").mockImplementation((ms, options) =>
    wait(ms === 10_000 ? ms : 0, options),
  );
}

/** Ticket 7's bundle, so that `usage record` has a record to add to. */
function withBundle(repo: ReturnType<typeof transcriptRepo>) {
  for (const [path, text] of Object.entries(metricsHistory().bundle(7, {}, ["review.json"]))) {
    repo.write(path, text);
  }
  return repo;
}

/** The raw text of every file staged under `tree`. */
function readPending(tree: string): string[] {
  const root = join(tree, PENDING);
  return readdirSync(root).flatMap((binding) =>
    readdirSync(join(root, binding)).map((name) => readFileSync(join(root, binding, name), "utf8")),
  );
}

const record = ({ tree, env }: ReturnType<typeof transcriptRepo>) =>
  runCli(["usage", "record", "--allow-none"], { cwd: tree, env });

describe("account for each local POST", () => {
  it("stages one call per POST, whatever was answered, and imports each once", async () => {
    noBackoff();
    let retried = 0;
    const answers: Record<string, (asked: Asked) => transcripts.Answer> = {
      no: () => screened(0.1),
      unsure: () => screened(0.5),
      veto: (asked) =>
        asked.step === "class" ? classed(asked, "wrong-layer", undefined, 0.1) : screened(0.9),
      split: (asked) =>
        asked.step === "class" ? classed(asked, "wrong-layer", "missing-evidence") : screened(0.9),
      // An answer to another question: no advice, yet its report is one.
      invalid: () => ({ ...screened(0.9), answers: { other: { type: "noul", noul: 0.9 } } }),
      retried: () => (retried++ === 0 ? { status: 429, text: "private" } : screened(0.1)),
      failed: () => ({ status: 500, text: "private-response-marker" }),
    };
    const { url, seen } = await loopback((asked) => answers[asked.human]?.(asked) ?? {});
    const repo = withBundle(transcriptRepo({ url, session: session(...Object.keys(answers)) }));
    const result = await screening(repo);
    expect(result).toMatchObject({ no: 2, unsure: 1, accounting: "staged" });
    expect(result.unavailable.map(({ reason }) => reason)).toEqual([
      "invalid response",
      "HTTP 500",
    ]);

    // no, unsure, two steps each for veto and split, invalid, 429 and its retry, 500.
    const measured = [ANSWERING, 11, 3];
    expect(seen).toHaveLength(10);
    const staged = repo.staged();
    expect(calls(staged)).toEqual([
      ...Array.from({ length: 7 }, () => measured),
      "unknown",
      measured,
      "unknown",
    ]);

    const ids = staged.map((call) => call.callId).sort();
    for (const time of ["first", "second"]) {
      expect(record(repo), time).toMatchObject({ status: 0 });
      const lines = repo.read(LEDGER).trimEnd().split("\n");
      const imported = lines.map((line) => JSON.parse(line) as { callId: string });
      expect(imported.map(({ callId }) => callId).sort()).toEqual(ids);
    }
    expect(repo.staged()).toEqual([]);
    expect(seen).toHaveLength(10);
    expect(repo.read(LEDGER)).not.toMatch(PRIVATE);
  });

  it("stages nothing for a run that asks nothing", async () => {
    const { url, seen } = await loopback(() => screened(0.9));
    const refused = transcriptRepo({ url, session: "{}" });
    const { tree: cwd, env } = refused;
    expect(await screenTranscript({ cwd, env, consent: true, session: SESSION })).toHaveProperty(
      "refused",
    );
    const known = transcriptRepo({
      url,
      session: sessionOf([{ turn: 1, role: "agent", text: "Hi." }]),
    });
    expect(await screening(known)).toMatchObject({ accounting: "idle" });
    expect([seen, refused.staged(), known.staged()]).toEqual([[], [], []]);
  });
});

describe("transcript accounting isolation", () => {
  const TEXTS = ["This belongs to PR 8; private-turn-marker.", "Fine."] as const;
  const answer = (asked: Asked) =>
    asked.step === "class"
      ? classed(asked, "wrong-layer")
      : screened(asked.human === TEXTS[0] ? 0.9 : 0.1);
  /** What the analysis says, apart from the accounting and what names this repository. */
  const advice = ({ findings, no, unavailable }: TranscriptScreening) => ({
    findings,
    no,
    unavailable,
  });

  async function control() {
    const { url } = await loopback(answer);
    const repo = transcriptRepo({ url, session: session(...TEXTS) });
    const result = await screening(repo);
    expect(calls(repo.staged())).toHaveLength(3);
    return advice(result);
  }

  it("attributes nothing off a ticket branch", async () => {
    const expected = await control();
    const { url, seen } = await loopback(answer);
    const repo = transcriptRepo({ url, session: session(...TEXTS), branch: "scratch" });
    const result = await screening(repo);
    expect([advice(result), result.accounting]).toEqual([expected, "unattached"]);
    expect(seen).toHaveLength(3);
    expect(existsSync(join(repo.tree, PENDING))).toBe(false);
  });

  it("keeps the ticket it started for when another is checked out meanwhile", async () => {
    const expected = await control();
    const { url } = await loopback((asked, index) => {
      if (index === 0) repo.git("switch", "-qc", "feature/8-other");
      return answer(asked);
    });
    const repo = transcriptRepo({ url, session: session(...TEXTS) });
    expect(advice(await screening(repo))).toEqual(expected);
    // `calls` accepts issue 7 only.
    expect(calls(repo.staged())).toHaveLength(3);
  });

  it("honours usage kept local", async () => {
    const expected = await control();
    const { url } = await loopback(answer);
    const texts = session(...TEXTS);
    const repo = transcriptRepo({ url, session: texts, policy: { usage: "local" } });
    expect(advice(await screening(repo))).toEqual(expected);
    const staged = readPending(repo.tree).map(
      (text) => JSON.parse(text.split("\n")[0] ?? "") as object,
    );
    expect(staged).toHaveLength(3);
    for (const binding of staged) expect(binding).toMatchObject({ usage: "local" });
  });

  it("gives the same advice, once, when nothing can be staged", async () => {
    const expected = await control();
    const { url, seen } = await loopback(answer);
    const repo = transcriptRepo({ url, session: session(...TEXTS) });
    const usage = join(repo.tree, ".aletha/.cache/usage");
    mkdirSync(join(usage, ".."), { recursive: true });
    writeFileSync(usage, "in the way");
    chmodSync(usage, 0o600);
    const result = await screening(repo);
    expect([advice(result), result.accounting]).toEqual([expected, "failed"]);
    expect(seen).toHaveLength(3);
    expect(readFileSync(usage, "utf8")).toBe("in the way");
  });

  it("records no model ID that copies another turn, a queued note or its own request", async () => {
    const { url } = await loopback((asked) => {
      if (asked.step === "class")
        return { ...classed(asked, "wrong-layer"), model: "kev-pure-core" };
      // The second reply carries the first turn's text.
      return screened(asked.human === TEXTS[0] ? 0.9 : 0.1, "kev-private-turn-marker");
    });
    const repo = transcriptRepo({ url, session: session(...TEXTS) });
    const result = await screening(repo);
    expect(calls(repo.staged())).toEqual(["unknown", "unknown", "unknown"]);
    expect(JSON.stringify(result.findings)).not.toMatch(/private-turn|pure-core/);
  });

  it("measures the committed model name although a turn quotes it", async () => {
    const { url } = await loopback(() => screened(0.1, "coder-instruct"));
    const decisionModel = { provider: "local", model: "coder-instruct", baseUrl: url };
    const texts = session("Follow the instructions of coder-instruct.");
    const repo = transcriptRepo({ url, session: texts, policy: { decisionModel } });
    await screening(repo);
    expect(calls(repo.staged())).toEqual([["coder-instruct", 11, 3]]);
  });

  it("writes nothing but the private handoff", async () => {
    const { url } = await loopback(answer);
    const repo = transcriptRepo({ url, session: session(...TEXTS) });
    const before = repo.read(QUEUE);
    await screening(repo);
    expect(repo.git("status", "--porcelain")).toBe("");
    expect(repo.read(QUEUE)).toBe(before);
    for (const line of readPending(repo.tree)) expect(line).not.toMatch(PRIVATE);
  });
});
