import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { writeFileSync } from "node:fs";
import { Socket } from "node:net";
import { devNull, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  EvidenceError,
  buildEvidenceAuditQuestion,
  evidenceBundlePath,
  evidenceDir,
  parseEvidenceBundle,
  parsePolicy,
  readEvidenceSupport,
} from "@aletha/core";
import type {
  EvidenceAuditIo,
  EvidenceAuditRequest,
  EvidenceAuditScore,
  EvidenceAuditSkip,
  EvidenceRun,
} from "@aletha/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decide } from "../decide/index.ts";
import { initScratchGit } from "../testing/index.ts";
import { auditEvidence } from "./audit.ts";
import type { EvidenceAdvisor } from "./audit.ts";
import { boundedMatcher, findSecretsInBytes } from "./audit-scan.ts";
import { prepareEvidenceAudit } from "./audit-source.ts";

// The evidence audit replayed offline on merged proof runs of this repository (#1111): the
// references in fixtures/evidence/audit-eval.json are read by path from this checkout, released by
// the production preflight from a scratch commit of their exact bytes, and each claim is asked
// again with another proof's transcript in memory. The answers are a synthetic replay keyed by
// the sha256 of the exact request: a check of the pipeline, never a measure of any model.

const ROOT = resolve(import.meta.dirname, "../../../..");
const MANIFEST_PATH = "fixtures/evidence/audit-eval.json";

interface Source {
  readonly ref: string;
  readonly record: string;
  readonly transcript: string;
}

interface Pair {
  readonly original: string;
  readonly swapped: string;
}

type Reply =
  | { readonly request: string; readonly noul: number }
  | { readonly request: string; readonly status: number };

interface Manifest {
  readonly labels: Readonly<Record<Arm, string>>;
  readonly sources: Source[];
  readonly pairs: Pair[];
  readonly replay: { readonly model: string; answers: Reply[] };
}

const MANIFEST = JSON.parse(readFileSync(join(ROOT, MANIFEST_PATH), "utf8")) as Manifest;

const PREFIX = "feat/";
const POLICY = parsePolicy({
  schema: 1,
  board: { repo: "o/r" },
  branchPrefix: PREFIX,
  wip: { maxInProgress: 1 },
  protectedPaths: [".aletha/policy.json"],
  autoMerge: { enabled: false, mode: "native", method: "squash" },
  decisionModel: { provider: "local", model: "kev-latest", baseUrl: "http://127.0.0.1:9" },
});

type Arm = "original" | "swapped";
type Band = "supported" | "unsure" | "not shown" | "unavailable";
const BANDS: readonly Band[] = ["supported", "unsure", "not shown", "unavailable"];

interface Refusal {
  readonly refused: string;
}

interface Resolved {
  readonly ref: string;
  readonly issue: number;
  readonly run: EvidenceRun;
  readonly text: string;
  /** The record and every transcript it names, by repo-relative path, as read. */
  readonly files: ReadonlyMap<string, Buffer>;
}

interface Case {
  readonly pair: number;
  readonly arm: Arm;
  /** The issue and proof id of the claim asked: local, never in the request. */
  readonly issue: number;
  readonly id: string;
  readonly request: EvidenceAuditRequest;
  readonly key: string;
}

interface Sent {
  readonly model: string;
  readonly state: string;
  readonly questions: unknown;
}

interface Report {
  readonly pairs: number;
  readonly arms: Readonly<Record<Arm, Readonly<Record<Band, number>>>>;
  /** Pairs with a score on both arms, and those whose original scored above its swap. */
  readonly scored: number;
  readonly ordered: number;
}

interface Evaluation {
  readonly report: Report;
  readonly cases: readonly Case[];
  readonly results: readonly (EvidenceAuditScore | EvidenceAuditSkip)[];
  readonly sent: readonly Sent[];
}

let dir = "";
let env: NodeJS.ProcessEnv = {};
let fetchTrap = vi.fn<typeof fetch>();
let connectTrap = vi.fn();
/** Requests the in-memory replay received in this test. */
let dispatched = 0;

beforeEach(() => {
  dispatched = 0;
  dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-audit-eval-")));
  env = {
    PATH: process.env.PATH,
    HOME: dir,
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "probe",
    GIT_AUTHOR_EMAIL: "probe@example.invalid",
    GIT_COMMITTER_NAME: "probe",
    GIT_COMMITTER_EMAIL: "probe@example.invalid",
  };
  // Every way out of this process: a fetch that is not the replay, and any TCP connect.
  fetchTrap = vi.fn<typeof fetch>().mockRejectedValue(new Error("network trapped"));
  vi.stubGlobal("fetch", fetchTrap);
  connectTrap = vi.spyOn(Socket.prototype, "connect").mockImplementation(() => {
    throw new Error("network trapped");
  });
});

afterEach(() => {
  expect(fetchTrap).not.toHaveBeenCalled();
  expect(connectTrap).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

const sha = (bytes: Uint8Array | string): string =>
  createHash("sha256").update(bytes).digest("hex");

function git(repo: string, ...args: string[]): void {
  const result = spawnSync("git", args, { cwd: repo, env, encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
}

function write(repo: string, path: string, bytes: Uint8Array | string): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), bytes);
}

/** The bytes at `path` under `root`, or null when there is no such file. */
function readOrNull(root: string, path: string): Buffer | null {
  try {
    return readFileSync(join(root, path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** One reference read by path and checked: its record, digests, proof id and transcript binding. */
function resolveSource(source: Source, root: string): Resolved | Refusal {
  const match = /^([1-9][0-9]*)\/(P[1-9][0-9]*)$/.exec(source.ref);
  if (match === null) return { refused: "invalid reference" };
  const issue = Number(match[1]);
  const recordPath = evidenceBundlePath(issue);
  const record = readOrNull(root, recordPath);
  if (record === null) return { refused: "missing source" };
  if (sha(record) !== source.record) return { refused: "digest mismatch" };
  const folder = readdirSync(join(root, evidenceDir(issue)), { withFileTypes: true });
  const entries = folder.map((entry) => ({ name: entry.name, isFile: entry.isFile() }));
  let runs: readonly EvidenceRun[];
  try {
    runs = parseEvidenceBundle(JSON.parse(record.toString("utf8")), issue, entries).runs;
  } catch (error) {
    if (error instanceof EvidenceError) return { refused: "invalid record" };
    throw error;
  }
  const run = runs.find((r) => r.id === match[2]);
  if (run === undefined) return { refused: "unknown proof id" };
  const files = new Map([[recordPath, record]]);
  for (const { transcript } of runs) {
    const bytes = readOrNull(root, transcript);
    if (bytes === null) return { refused: "missing source" };
    files.set(transcript, bytes);
  }
  const transcript = files.get(run.transcript) ?? Buffer.alloc(0);
  if (sha(transcript) !== source.transcript) return { refused: "digest mismatch" };
  return { ref: source.ref, issue, run, text: transcript.toString("utf8"), files };
}

/**
 * Every source resolved and every pair intact: known refs, no self-swap, a donor of another
 * issue, one case per claim.
 */
function selection(manifest: Manifest, root: string): Map<string, Resolved> | Refusal {
  const sources = new Map<string, Resolved>();
  for (const source of manifest.sources) {
    if (sources.has(source.ref)) return { refused: "duplicate case" };
    const resolved = resolveSource(source, root);
    if ("refused" in resolved) return resolved;
    sources.set(source.ref, resolved);
  }
  const claims = new Set<string>();
  for (const { original, swapped } of manifest.pairs) {
    if (original === swapped) return { refused: "self-swap" };
    const claim = sources.get(original);
    const donor = sources.get(swapped);
    if (claim === undefined || donor === undefined) return { refused: "unknown source" };
    if (claim.issue === donor.issue) return { refused: "same issue" };
    if (claims.has(claim.run.claim)) return { refused: "duplicate case" };
    claims.add(claim.run.claim);
  }
  return sources;
}

/**
 * The production preflight on a scratch commit of the exact bytes read: the base policy opts in
 * to a loopback model, and `prepareEvidenceAudit` scans and projects each issue's record.
 */
function preflight(
  sources: ReadonlyMap<string, Resolved>,
): { repo: string; requests: Map<string, EvidenceAuditRequest> } | Refusal {
  const repo = mkdtempSync(join(dir, "repo-"));
  initScratchGit({ cwd: repo, env, quiet: true, branch: "main" });
  write(repo, ".aletha/policy.json", JSON.stringify(POLICY));
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "base");
  git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(repo, "checkout", "-qb", `${PREFIX}1111-eval`);
  for (const { files } of sources.values()) {
    for (const [path, bytes] of files) write(repo, path, bytes);
  }
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "evidence");
  const requests = new Map<string, EvidenceAuditRequest>();
  for (const issue of new Set([...sources.values()].map((s) => s.issue))) {
    const prepared = prepareEvidenceAudit({ cwd: repo, env, issue });
    if ("skipped" in prepared) return { refused: `preflight: ${prepared.skipped}` };
    for (const source of sources.values()) {
      if (source.issue !== issue) continue;
      const question = prepared.questions.find((q) => q.id === source.run.id);
      if (question === undefined || !("request" in question)) return { refused: "no question" };
      requests.set(source.ref, question.request);
    }
  }
  return { repo, requests };
}

/**
 * The claim of `claim` asked with the transcript of `donor`, projected and scanned as released:
 * the scan covers what `audit-source.ts` scans of a request (its decoded fields, its state and the
 * encoded request), with the same production scanner.
 */
function swappedRequest(claim: Resolved, donor: Resolved, io: EvidenceAuditIo) {
  const question = buildEvidenceAuditQuestion(claim.run, donor.text, io);
  if (!("request" in question)) return { refused: "no question" };
  const { request } = question;
  const fields = Object.values(JSON.parse(request.state) as Record<string, string>);
  const sent = [...fields, request.state, JSON.stringify(request)];
  const secret = sent.some((text) => findSecretsInBytes(Buffer.from(text)).length > 0);
  return secret ? { refused: "secret-shaped text" } : request;
}

interface State {
  readonly claim: string;
  readonly command: string;
  readonly transcript: string;
}

const stateOf = (request: EvidenceAuditRequest): State => JSON.parse(request.state) as State;

/** Whether a request names a source, its evidence folder or a label. */
function identifies(request: EvidenceAuditRequest, manifest: Manifest): boolean {
  const names = [
    ...manifest.sources.map((s) => s.ref),
    ...manifest.sources.map((s) => evidenceDir(Number(s.ref.split("/")[0]))),
    ...Object.values(manifest.labels),
  ];
  return names.some((name) => request.state.includes(name));
}

/** Both arms of every pair in the scratch repository, or why no pair may be scored. */
function pairs(manifest: Manifest, root: string): { repo: string; cases: Case[] } | Refusal {
  const sources = selection(manifest, root);
  if ("refused" in sources) return sources;
  const released = preflight(sources);
  if ("refused" in released) return released;
  const cases: Case[] = [];
  for (const [pair, { original, swapped }] of manifest.pairs.entries()) {
    const claim = sources.get(original);
    const donor = sources.get(swapped);
    const positive = released.requests.get(original);
    if (claim === undefined || donor === undefined || positive === undefined) {
      return { refused: "unknown source" };
    }
    const io = { strip: stripVTControlCharacters, match: boundedMatcher() };
    const negative = swappedRequest(claim, donor, io);
    if ("refused" in negative) return negative;
    // The in-memory path must project the original exactly as the preflight released it.
    const own = buildEvidenceAuditQuestion(claim.run, claim.text, io);
    if (!("request" in own) || JSON.stringify(own.request) !== JSON.stringify(positive)) {
      return { refused: "projection drift" };
    }
    if (stateOf(positive).transcript === stateOf(negative).transcript) {
      return { refused: "equal projected texts" };
    }
    const { issue, run } = claim;
    for (const [arm, request] of [
      ["original", positive],
      ["swapped", negative],
    ] as const) {
      if (identifies(request, manifest)) return { refused: "source identifier in state" };
      cases.push({ pair, arm, issue, id: run.id, request, key: sha(JSON.stringify(request)) });
    }
  }
  return { repo: released.repo, cases };
}

/** The replay's answer to each case, matched before any is asked; or the refusal. */
function bind(manifest: Manifest, cases: readonly Case[]): Map<string, Reply> | Refusal {
  const answers = new Map<string, Reply>();
  for (const reply of manifest.replay.answers) {
    if (answers.has(reply.request)) return { refused: "duplicate replay key" };
    answers.set(reply.request, reply);
  }
  if (cases.some((c) => !answers.has(c.key))) return { refused: "unmatched replay key" };
  if (new Set(cases.map((c) => c.key)).size !== answers.size) {
    return { refused: "unused replay key" };
  }
  return answers;
}

type Result = EvidenceAuditScore | EvidenceAuditSkip;

/**
 * Every case asked once through #228's `decide` over an in-memory transport serving the replay.
 * The originals go through #1110's `auditEvidence` on the scratch commit, which asks every run
 * of a record in its own order and reads each answer back to its proof; the advisor forwards only
 * the evaluated requests. A swap has no committed record: it gets the same advisor and reader.
 */
async function replay(
  manifest: Manifest,
  { repo, cases }: { repo: string; cases: readonly Case[] },
  answers: Map<string, Reply>,
): Promise<{ sent: Sent[]; results: Result[] } | Refusal> {
  const sent: Sent[] = [];
  const transport: typeof fetch = async (_url, init) => {
    const body = JSON.parse(await new Response(init?.body).text()) as Sent;
    dispatched++;
    sent.push(body);
    const reply = answers.get(
      sha(JSON.stringify({ state: body.state, questions: body.questions })),
    );
    if (reply === undefined) return new Response(null, { status: 404 });
    if ("status" in reply) return new Response(null, { status: reply.status });
    const answer = { demonstrated: { type: "noul", noul: reply.noul } };
    const usage = { input_tokens: 0, output_tokens: 0 };
    return Response.json({ model: manifest.replay.model, answers: answer, usage });
  };
  const keys = new Set(cases.map((c) => c.key));
  const advise: EvidenceAdvisor = (policy, callerEnv, request) =>
    keys.has(sha(JSON.stringify(request)))
      ? decide(policy, callerEnv, request, transport)
      : Promise.resolve({ skipped: "not evaluated" });
  const read = new Map<Case, Result>();
  for (const issue of new Set(cases.map((c) => c.issue))) {
    const report = await auditEvidence({ cwd: repo, env, issue: String(issue) }, advise);
    if ("skipped" in report) return { refused: `audit: ${report.skipped}` };
    for (const c of cases.filter((k) => k.arm === "original" && k.issue === issue)) {
      const result = report.results.find((r) => r.id === c.id);
      // An original asked with any request but its case's is refused, never read as unavailable.
      if (!result || ("skipped" in result && result.skipped === "not evaluated")) {
        return { refused: "not asked" };
      }
      read.set(c, result);
    }
  }
  for (const c of cases.filter((k) => k.arm === "swapped")) {
    read.set(c, readEvidenceSupport(c.id, await advise(POLICY, env, c.request)));
  }
  return { sent, results: cases.flatMap((c) => read.get(c) ?? []) };
}

const bandOf = (result: EvidenceAuditScore | EvidenceAuditSkip): Band =>
  "skipped" in result ? "unavailable" : result.support;

function aggregate(
  cases: readonly Case[],
  results: readonly (EvidenceAuditScore | EvidenceAuditSkip)[],
) {
  const empty = () => Object.fromEntries(BANDS.map((b) => [b, 0])) as Record<Band, number>;
  const arms = { original: empty(), swapped: empty() };
  const scores = new Map<number, Partial<Record<Arm, number>>>();
  for (const [i, c] of cases.entries()) {
    const result = results[i];
    if (result === undefined) continue;
    arms[c.arm][bandOf(result)]++;
    const pair = scores.get(c.pair) ?? {};
    if (!("skipped" in result)) pair[c.arm] = result.probability;
    scores.set(c.pair, pair);
  }
  const both = [...scores.values()].filter(
    (p) => p.original !== undefined && p.swapped !== undefined,
  );
  const ordered = both.filter((p) => (p.original ?? 0) > (p.swapped ?? 0)).length;
  return { pairs: scores.size, arms, scored: both.length, ordered };
}

/** The whole evaluation, or why nothing was scored. Only `report` is meant to be printed. */
async function evaluate(manifest: Manifest, root = ROOT): Promise<Evaluation | Refusal> {
  const prepared = pairs(manifest, root);
  if ("refused" in prepared) return prepared;
  const { cases } = prepared;
  const answers = bind(manifest, cases);
  if ("refused" in answers) return answers;
  const replayed = await replay(manifest, prepared, answers);
  if ("refused" in replayed) return replayed;
  const { sent, results } = replayed;
  return { report: aggregate(cases, results), cases, results, sent };
}

const counts = (arm: Readonly<Record<Band, number>>): string =>
  BANDS.map((band) => `${band} ${String(arm[band])}`).join(", ");

/** The printed aggregate: counts only, no claim, command, transcript, reference or key. */
function format({ pairs: n, arms, scored, ordered }: Report): string {
  const total = String(2 * n);
  const unsure = arms.original.unsure + arms.swapped.unsure;
  const unavailable = arms.original.unavailable + arms.swapped.unavailable;
  return [
    `audit replay: ${String(n)} pairs, ${total} requests`,
    "answers: synthetic replay, a pipeline check; provider quality not measured",
    `original (proxy positive): ${counts(arms.original)}`,
    `swapped (proxy negative): ${counts(arms.swapped)}`,
    `false support on swapped: ${String(arms.swapped.supported)} of ${String(n)}`,
    `misses on original: ${String(arms.original["not shown"])} of ${String(n)}`,
    `unsure: ${String(unsure)} of ${total}; unavailable: ${String(unavailable)} of ${total}`,
    `pairs scored on both arms: ${String(scored)}; original above swapped: ${String(ordered)}`,
    "model accuracy: not measured (no independently recorded, approved answers)",
  ].join("\n");
}

async function evaluated(manifest: Manifest = MANIFEST): Promise<Evaluation> {
  const result = await evaluate(manifest);
  if ("refused" in result) throw new Error(`refused: ${result.refused}`);
  return result;
}

/** The bytes of every file a source names, read by path, as digests. */
function onDisk(): string[][] {
  return MANIFEST.sources.map((s) => {
    const [issue, id] = s.ref.split("/");
    const paths = [
      evidenceBundlePath(Number(issue)),
      `${evidenceDir(Number(issue))}${id ?? ""}.txt`,
    ];
    return paths.map((p) => sha(readFileSync(join(ROOT, p))));
  });
}

describe("merged proof pairs", () => {
  it("resolve distinct merged records, each claim asked with its own and one other proof's text", async () => {
    const before = onDisk();
    const { cases, sent } = await evaluated();
    const issues = new Set(MANIFEST.sources.map((s) => s.ref.split("/")[0]));
    expect(issues.size).toBeGreaterThanOrEqual(2);
    const refs = MANIFEST.sources.map((s) => s.ref).sort();
    for (const arm of ["original", "swapped"] as const) {
      expect(MANIFEST.pairs.map((p) => p[arm]).sort()).toEqual(refs);
    }
    const byPair = (arm: Arm) => cases.filter((c) => c.arm === arm).map((c) => stateOf(c.request));
    const [originals, swaps] = [byPair("original"), byPair("swapped")];
    expect(originals).toHaveLength(MANIFEST.pairs.length);
    expect(new Set(originals.map((s) => s.claim)).size).toBe(originals.length);
    for (const [i, { original, swapped }] of MANIFEST.pairs.entries()) {
      const [own, ownId] = original.split("/");
      const path = join(ROOT, evidenceBundlePath(Number(own)));
      const bundle = JSON.parse(readFileSync(path, "utf8")) as { runs: EvidenceRun[] };
      const run = bundle.runs.find((r) => r.id === ownId);
      expect(run?.command).not.toMatch(/\bgate\b/);
      expect(originals[i]).toMatchObject({ claim: run?.claim, command: run?.command });
      expect(swaps[i]).toMatchObject({ claim: run?.claim, command: run?.command });
      // The swapped arm carries lines of the donor's text after projection, not the claim's own.
      const [issue, id] = swapped.split("/");
      const donor = stripVTControlCharacters(
        readFileSync(join(ROOT, `${evidenceDir(Number(issue))}${id ?? ""}.txt`), "utf8"),
      ).split("\n");
      const kept = (swaps[i]?.transcript ?? "")
        .split("\n")
        .filter((line) => !/^\[[0-9]+ lines? omitted\]$/.test(line));
      expect(kept.filter((line) => line !== "")).not.toEqual([]);
      expect(kept.filter((line) => !donor.includes(line))).toEqual([]);
      expect(swaps[i]?.transcript).not.toBe(originals[i]?.transcript);
    }
    // At least one transcript is excerpted, so the bounded matcher and the tail both ran.
    const excerpted = /^\[[0-9]+ lines omitted\]$/m;
    expect(cases.some((c) => excerpted.test(stateOf(c.request).transcript))).toBe(true);
    for (const { request } of cases) {
      expect(Object.keys(stateOf(request))).toEqual(["claim", "command", "transcript"]);
      expect(identifies(request, MANIFEST)).toBe(false);
      expect(stateOf(request).transcript).not.toMatch(/\/(Users|home)\//);
    }
    expect(new Set(cases.map((c) => c.key)).size).toBe(cases.length);
    // Each evaluated request left exactly once, as prepared; no other run of a record was sent.
    const byState = (a: Sent, b: Sent) => (a.state < b.state ? -1 : 1);
    const bodies = cases.map((c) => ({ model: "kev-latest", ...c.request }));
    expect([...sent].sort(byState)).toEqual(bodies.sort(byState));
    expect(onDisk()).toEqual(before);
    expect(before).toEqual(MANIFEST.sources.map((s) => [s.record, s.transcript]));
  });
});

/** A copy of the manifest with `ref` renamed to `to` everywhere. */
function renamed(ref: string, to: string): Manifest {
  const copy = structuredClone(MANIFEST);
  for (const source of copy.sources) if (source.ref === ref) Object.assign(source, { ref: to });
  for (const pair of copy.pairs) {
    if (pair.original === ref) Object.assign(pair, { original: to });
    if (pair.swapped === ref) Object.assign(pair, { swapped: to });
  }
  return copy;
}

function edited(change: (copy: Manifest) => unknown): Manifest {
  const copy = structuredClone(MANIFEST);
  change(copy);
  return copy;
}

/** Two merged runs of other issues whose transcripts are the same bytes, with other claims. */
function twins(): Manifest {
  return edited((copy) => {
    for (const ref of ["820/P2", "832/P2"]) {
      const [issue, id] = ref.split("/");
      const folder = evidenceDir(Number(issue));
      copy.sources.push({
        ref,
        record: sha(readFileSync(join(ROOT, evidenceBundlePath(Number(issue))))),
        transcript: sha(readFileSync(join(ROOT, `${folder}${id ?? ""}.txt`))),
      });
    }
    copy.pairs.push({ original: "820/P2", swapped: "832/P2" });
  });
}

describe("invalid evaluation pair", () => {
  it.each([
    ["a missing source", () => renamed("921/P4", "999999/P4"), "missing source"],
    [
      "a record digest mismatch",
      () => edited((m) => Object.assign(m.sources[0] ?? {}, { record: "0".repeat(64) })),
      "digest mismatch",
    ],
    [
      "a transcript digest mismatch",
      () => edited((m) => Object.assign(m.sources[1] ?? {}, { transcript: "0".repeat(64) })),
      "digest mismatch",
    ],
    ["an incorrect proof id", () => renamed("921/P4", "921/P9"), "unknown proof id"],
    [
      "a self-swap",
      () => edited((m) => Object.assign(m.pairs[0] ?? {}, { swapped: "921/P4" })),
      "self-swap",
    ],
    [
      "a duplicate case",
      () => edited((m) => m.pairs.push({ original: "921/P4", swapped: "930/P4" })),
      "duplicate case",
    ],
    [
      "a donor of the same issue",
      () => edited((m) => m.pairs.push({ original: "941/P1", swapped: "941/P2" })),
      "same issue",
    ],
    ["equal projected texts", twins, "equal projected texts"],
    [
      "an unmatched replay key",
      () =>
        edited((m) => {
          const first = m.replay.answers[0];
          if (first) Object.assign(first, { request: "0".repeat(64) });
        }),
      "unmatched replay key",
    ],
    [
      "a missing replay answer",
      () => edited((m) => m.replay.answers.shift()),
      "unmatched replay key",
    ],
    [
      "an unused replay key",
      () => edited((m) => m.replay.answers.push({ request: "f".repeat(64), noul: 0.5 })),
      "unused replay key",
    ],
  ] as const)("refuses %s, asking nothing", async (_name, manifest, reason) => {
    expect(await evaluate(manifest())).toEqual({ refused: reason });
    expect(dispatched).toBe(0);
  });

  it("counts a skipped answer as unavailable, never as a success or a zero probability", async () => {
    const { cases, results, report } = await evaluated();
    const skipped = results.flatMap((r, i) => ("skipped" in r ? [i] : []));
    expect(skipped).toHaveLength(1);
    const at = skipped[0] ?? -1;
    expect(results[at]).toEqual({ id: cases[at]?.id, skipped: "HTTP 503" });
    const answered = (noul: number) =>
      edited((m) => {
        m.replay.answers = m.replay.answers.map((a) =>
          a.request === cases[at]?.key ? { request: a.request, noul } : a,
        );
      });
    const zero = (await evaluated(answered(0))).report;
    const one = (await evaluated(answered(1))).report;
    const arm = cases[at]?.arm ?? "original";
    expect(report.arms[arm].unavailable).toBe(1);
    expect(zero.arms[arm]).toEqual({
      ...report.arms[arm],
      unavailable: 0,
      "not shown": report.arms[arm]["not shown"] + 1,
    });
    expect(one.arms[arm]).toEqual({
      ...report.arms[arm],
      unavailable: 0,
      supported: report.arms[arm].supported + 1,
    });
    expect(report.scored).toBe(zero.scored - 1);
  });
});

// Counted by hand from the replay's answers, independently of `aggregate`: pair by pair, the
// original's and the swap's band, with 503 an unavailable answer and 0.5 an abstention.
const EXPECTED = [
  "audit replay: 7 pairs, 14 requests",
  "answers: synthetic replay, a pipeline check; provider quality not measured",
  "original (proxy positive): supported 4, unsure 1, not shown 1, unavailable 1",
  "swapped (proxy negative): supported 1, unsure 1, not shown 5, unavailable 0",
  "false support on swapped: 1 of 7",
  "misses on original: 1 of 7",
  "unsure: 2 of 14; unavailable: 1 of 14",
  "pairs scored on both arms: 6; original above swapped: 5",
  "model accuracy: not measured (no independently recorded, approved answers)",
].join("\n");

describe("offline audit report", () => {
  it("replays twice with the network trapped and no key, to the same aggregate counted by hand", async () => {
    expect(Object.keys(env).filter((name) => /KEY|TOKEN|SECRET/i.test(name))).toEqual([]);
    const first = await evaluated();
    const second = await evaluated();
    const printed = format(first.report);
    expect(format(second.report)).toBe(printed);
    expect(printed).toBe(EXPECTED);
    expect(first.results).toEqual(second.results);
    const bands = first.results.map(bandOf);
    expect(bands).toEqual(
      expect.arrayContaining(["supported", "unsure", "not shown", "unavailable"]),
    );
    const markers = [
      MANIFEST.replay.model,
      ...MANIFEST.sources.flatMap((s) => [s.ref, s.record, s.transcript]),
      ...first.cases.flatMap((c) => {
        const { claim, command, transcript } = stateOf(c.request);
        return [c.key, claim, command, ...transcript.split("\n").filter((l) => l.length > 8)];
      }),
    ];
    for (const marker of markers) expect(printed).not.toContain(marker);
    // The default reporter hides a passing test's console; stdout reaches the transcript.
    process.stdout.write(`${printed}\n`);
  });
});
