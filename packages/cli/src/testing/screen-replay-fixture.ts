// Offline labelled replay of correction screening (#1132), for tests only: a frozen corpus of
// this repository's comment text with hand labels, the production request builder (#1131), the
// `decide` entry (#228) on an injected transport that answers each batch with the fixed recording
// bound to its exact request, and counts per trial band of `readNoul`. Nothing here picks or
// enables a threshold. This file imports neither `correct` nor `decide` (boundary
// `decision-isolation`): the test passes `decide` in. Labels are read by `score` and
// `measuredMisses` only, never by a replay or a recording.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildScreeningBatches,
  decisionRequestSchema,
  GITHUB_SIGNAL_PREFIXES,
  parseDecisionResponse,
  parsePolicy,
  readNoul,
  SIGNAL_PREFIXES,
  UNCLASSIFIED,
  type DecisionResult,
  type Policy,
  type PullCandidates,
  type ScreeningInput,
  type ScreeningRequest,
  type UntaggedCommit,
} from "@aletha/core";

const SCHEMA = 1;
const LABELS = ["correction", "not-correction", "ambiguous"] as const;
type Label = (typeof LABELS)[number];
type Verdict = "yes" | "unsure" | "no" | "unavailable";

/** One comment: its local source form as id, the authorized text and, for a review, its hunk. */
export interface Item {
  readonly id: string;
  readonly path?: string;
  readonly line?: number;
  readonly text: string;
  readonly hunk?: string;
  readonly label: Label;
}

/** A commit (`lines`) or a pull request (`reviews`) whole; a `proxy` group is never asked. */
export interface Group {
  readonly id: string;
  readonly family: "lines" | "reviews";
  readonly stratum: "true" | "proxy" | "synthetic";
  readonly split: "dev" | "held-out";
  readonly arm: string;
  readonly commit: string;
  readonly pull?: number;
  readonly date: string;
  readonly items: readonly Item[];
}

/** `fixtures/corrections/screening/labels.json`. */
export interface Corpus {
  readonly schema: number;
  /** Where, when and how the groups were taken, and the coverage inventory; never replayed. */
  readonly provenance: { readonly inventory: Readonly<Record<string, number | string>> };
  /** `digest` of the groups without labels: all a request is built from. */
  readonly projection: string;
  /** `digest` of `[[id, label], …]`. */
  readonly labels: string;
  readonly groups: readonly Group[];
}

interface Recording {
  readonly group: string;
  readonly questions: readonly string[];
  /** `digest` of the exact body `decide` sends for the group's batch. */
  readonly request: string;
  readonly model: string;
  readonly status: number;
  readonly reply?: unknown;
}

/** `fixtures/corrections/screening/replay.json`: one recording per batch, in batch order. */
export interface Recordings {
  readonly schema: number;
  /** `synthetic`, or `recorded` with an `approval`: only that measures a provider. */
  readonly origin: string;
  readonly approval?: string;
  readonly method: string;
  /** The policy's model name, part of every request body. */
  readonly requestModel: string;
  /** The answering model and version that every recording and its reply name. */
  readonly model: string;
  readonly projection: string;
  readonly recordings: readonly Recording[];
}

/** The `decide` entry of `packages/cli/src/decide/index.ts`. */
export type Decide = (
  policy: Policy,
  env: NodeJS.ProcessEnv,
  request: ScreeningRequest,
  fetcher?: typeof fetch,
) => Promise<DecisionResult | { skipped: string }>;

/** One item's answer; `null` when none came (never asked, bypassed, skipped batch). No label. */
interface Observation {
  readonly id: string;
  readonly p: number | null;
}

interface Batch {
  readonly group: string;
  readonly request: ScreeningRequest;
  /** Item ids by question name, in wire order. */
  readonly names: ReadonlyMap<string, string>;
}

/** A trial band of `readNoul`, never a production cutoff. */
export interface Band {
  readonly name: string;
  readonly noBelow: number;
  readonly yesAbove: number;
}

export const TRIAL_BANDS: readonly Band[] = [
  { name: "0.30-0.70", noBelow: 0.3, yesAbove: 0.7 },
  { name: "0.10-0.90", noBelow: 0.1, yesAbove: 0.9 },
  { name: "0.05-0.95", noBelow: 0.05, yesAbove: 0.95 },
];

const POLICY = join(import.meta.dirname, "../../../../fixtures/decide/doctor-policy.json");
/** Never contacted: the offline replay injects its transport. */
const UNUSED_URL = "http://127.0.0.1:9";
const SYNTHETIC_MODEL = "synthetic-keyword-v1";
const METHOD =
  "No model. Each question's p comes from its own state item alone: with a diff hunk (review) 0.9 for a word of wrong|drops|fails|forever|must|bug|breaks|claims, else 0.5 for could|consider|maybe|might|nit, else 0.1; without (line) 0.92 for workaround|temporary|hack|for now|off until|until #<n>|known wrong, else 0.5 for until|yet|later|maybe, else 0.04.";
const RULES = {
  review: [
    /\b(wrong|drops?|fails?|forever|must|bug|breaks?|claims?)\b/i,
    /\b(could|consider|maybe|might|nit)\b/i,
    [0.9, 0.5, 0.1],
  ],
  line: [
    /\b(workaround|temporar\w*|hack|for now|off until|until #\d+|known wrong)\b/i,
    /\b(until|yet|later|maybe)\b/i,
    [0.92, 0.5, 0.04],
  ],
} as const;

/** `sha256:<hex>` of `text` as UTF-8. */
export function digest(text: string): string {
  return `sha256:${createHash("sha256").update(text).digest("hex")}`;
}

function unlabelled(groups: readonly Group[]): string {
  const items = (group: Group) =>
    group.items.map((item) => Object.entries(item).filter(([key]) => key !== "label"));
  return JSON.stringify(
    groups.map((group) => [group, items(group)]),
    (key, value: unknown) => (key === "items" ? undefined : value),
  );
}

function labelPairs(groups: readonly Group[]): [string, Label][] {
  return groups.flatMap(({ items }) => items.map(({ id, label }): [string, Label] => [id, label]));
}

/** Per family and stratum, groups by `digest` of their id; every third from the second is held out. */
function splits(groups: readonly Omit<Group, "split">[]): Map<string, Group["split"]> {
  const order = [...groups].sort((a, b) => digest(a.id).localeCompare(digest(b.id)));
  const seen = new Map<string, number>();
  return new Map(
    order.map(({ id, family, stratum }) => {
      const index = seen.get(`${family} ${stratum}`) ?? 0;
      seen.set(`${family} ${stratum}`, index + 1);
      return [id, index % 3 === 1 ? "held-out" : "dev"];
    }),
  );
}

/** `groups` with their split and both digests: how labels.json is frozen. */
export function freeze(
  provenance: Corpus["provenance"],
  groups: readonly Omit<Group, "split">[],
): Corpus {
  const split = splits(groups);
  const done = groups.map((group): Group => ({ ...group, split: split.get(group.id) ?? "dev" }));
  const labels = digest(JSON.stringify(labelPairs(done)));
  return { schema: SCHEMA, provenance, projection: digest(unlabelled(done)), labels, groups: done };
}

/** A line is `<commit>:<path>:<line>`, a proxy finding `<commit>:<record>#finding-<i>`. */
function belongs({ family, stratum, commit, pull }: Group, { id, path, line }: Item): boolean {
  if (family === "lines") return id === `${commit}:${path ?? ""}:${String(line)}`;
  if (stratum === "proxy") return id.startsWith(`${commit}:`) && /#finding-\d+$/.test(id);
  return new RegExp(`/pull/${String(pull)}#discussion_r\\d+$`).test(id);
}

/** The groups of a stored corpus; refused when a digest, id, label, split or grouping fails. */
export function checkCorpus(corpus: Corpus): readonly Group[] {
  const { schema, groups } = corpus;
  const pairs = labelPairs(groups);
  const ids = [...groups.map(({ id }) => id), ...pairs.map(([id]) => id)];
  const rule = splits(groups);
  const faults: [boolean, string][] = [
    [schema !== SCHEMA, "unknown corpus schema"],
    [digest(unlabelled(groups)) !== corpus.projection, "stale projection digest"],
    [digest(JSON.stringify(pairs)) !== corpus.labels, "stale labels digest"],
    [new Set(ids).size !== ids.length, "duplicate id"],
    [!pairs.every(([, label]) => LABELS.includes(label)), "unknown label"],
    [groups.some(({ id, split }) => rule.get(id) !== split), "a split breaks the hold-out rule"],
    [
      !groups.every((group) => group.items.every((item) => belongs(group, item))),
      "an item is outside its group",
    ],
  ];
  const fault = faults.find(([failed]) => failed);
  if (fault !== undefined) throw new Error(`replay: ${fault[1]}; nothing asked`);
  return groups;
}

function untagged({ commit, date, items }: Group): UntaggedCommit {
  const candidates = items.map(({ id, path = "", line = 0, text }) => {
    const note = `${SIGNAL_PREFIXES["workaround comment"]}comment added in ${path}:${String(line)}: ${text}`;
    const identity = { sha: commit, date, path, line, source: id };
    return { text, identity, row: { date, class: UNCLASSIFIED, source: id, note, rule: null } };
  });
  return { sha: commit, date, candidates };
}

function pullOf({ pull = 0, date, items }: Group): PullCandidates {
  const reviews = items.map(({ id, path = "", line, text, hunk = "" }) => {
    return { source: id, date, path, line: line ?? null, body: text, diffHunk: hunk };
  });
  return { number: pull, reviews };
}

/** What a collect run would hand the builder for the asked groups: an empty queue, each start's entry. */
function screeningInput(groups: readonly Group[]): ScreeningInput {
  const asked = groups.filter(({ stratum }) => stratum !== "proxy");
  const pulls = asked.filter(({ family }) => family === "reviews").map(pullOf);
  const signals = pulls.flatMap(({ number, reviews }) =>
    reviews.map(({ source, date, path }) => {
      const note = `${GITHUB_SIGNAL_PREFIXES["review comment"]}on agent PR #${String(number)} at ${path}`;
      return { date, class: UNCLASSIFIED, source, note, rule: null };
    }),
  );
  const commits = asked.filter(({ family }) => family === "lines").map(untagged);
  return { queued: [], signals, commits, pulls };
}

/** The production batches of `groups`, each named by its group; a bypassed group has none. */
function batchesOf(groups: readonly Group[]): Batch[] {
  const owner = new Map(groups.map((group) => [group.pull ?? group.commit, group.id]));
  const { batches } = buildScreeningBatches(screeningInput(groups));
  return batches.map(({ group, request, bindings }) => {
    const names = new Map([...bindings].map(([name, { source }]) => [name, source]));
    return {
      group: owner.get(group.kind === "review" ? group.pull : group.commit) ?? "",
      request,
      names,
    };
  });
}

/** The body `decide` sends for `request` under `model`. */
function wire(model: string, request: ScreeningRequest): string {
  return JSON.stringify(decisionRequestSchema.parse({ model, ...request }));
}

function replyModel(reply: unknown): unknown {
  return typeof reply === "object" && reply !== null && "model" in reply ? reply.model : undefined;
}

function checkRecording(recorded: Recordings, recording: Recording, batch: Batch, at: string) {
  if (recording.group !== batch.group) throw new Error(`${at} is for another group`);
  if (recording.questions.join() !== [...batch.names.keys()].join()) {
    throw new Error(`${at} does not cover its whole group`);
  }
  const body = wire(recorded.requestModel, batch.request);
  if (recording.request !== digest(body)) throw new Error(`${at} was made for another request`);
  const { model, status, reply } = recording;
  if (model !== recorded.model) throw new Error(`${at} names another model`);
  if (status !== 200) return;
  if (replyModel(reply) !== model) throw new Error(`${at} names another model`);
  if (parseDecisionResponse(decisionRequestSchema.parse(JSON.parse(body)), reply) === undefined) {
    throw new Error(`${at} does not answer each question of its request by name and type`);
  }
}

/** Refuses recordings that do not bind every batch exactly, before anything is asked. */
function checkRecordings(corpus: Corpus, recorded: Recordings, batches: readonly Batch[]): void {
  if (recorded.schema !== SCHEMA) throw new Error("replay: unknown recordings schema");
  if (recorded.projection !== corpus.projection) {
    throw new Error("replay: the recordings were made for another projection digest");
  }
  const { length } = recorded.recordings;
  if (length !== batches.length) {
    const fault = length < batches.length ? "missing" : "extra";
    throw new Error(
      `replay: ${fault} recording: ${String(length)} for ${String(batches.length)} batches`,
    );
  }
  for (const [index, batch] of batches.entries()) {
    const at = `replay: recording ${String(index + 1)} of ${String(length)}`;
    const recording = recorded.recordings[index];
    if (recording !== undefined) checkRecording(recorded, recording, batch, at);
  }
}

function policyFor(model: string, baseUrl: string): Policy {
  const base = JSON.parse(readFileSync(POLICY, "utf8")) as object;
  return parsePolicy({ ...base, decisionModel: { provider: "local", model, baseUrl } });
}

/** The reply to batch `index`, given the body that `decide` sent for it. */
type Answer = (index: number, body: string) => { status: number; body: string };

/** Asks each batch through `decide`, through `answer` in process or, without it, over the network. */
async function askAll(decide: Decide, batches: readonly Batch[], policy: Policy, answer?: Answer) {
  const p = new Map<string, number>();
  for (const [index, { request, names }] of batches.entries()) {
    const fetcher: typeof fetch = async (_url, init) => {
      const replied = answer?.(index, await new Response(init?.body).text());
      if (replied === undefined) return new Response(null, { status: 599 });
      return new Response(replied.body === "" ? null : replied.body, { status: replied.status });
    };
    const result = await decide(policy, {}, request, answer && fetcher);
    if ("skipped" in result) continue;
    for (const [name, id] of names) {
      const given = result.answers[name];
      if (given?.type === "noul") p.set(id, given.noul);
    }
  }
  return p;
}

/** The recording bound to a body; any other body ends the replay, never answered in its place. */
function bound(recorded: Recordings, bodies: string[]): Answer {
  return (index, body) => {
    bodies.push(body);
    const recording = recorded.recordings[index];
    if (recording?.request !== digest(body)) {
      throw new Error(`replay: batch ${String(index + 1)} sent another request than recorded`);
    }
    const reply = recording.reply === undefined ? "" : JSON.stringify(recording.reply);
    return { status: recording.status, body: reply };
  };
}

function observed(groups: readonly Group[], p: ReadonlyMap<string, number>): Observation[] {
  return labelPairs(groups).map(([id]) => ({ id, p: p.get(id) ?? null }));
}

/**
 * Replays `recorded` for `corpus`: the real builder and `decide`, in process on an injected
 * transport, so no text leaves the process; or, given `loopback` (a numeric loopback base URL
 * whose stub answers with the bound recordings), through the real `local` adapter, for synthetic
 * groups only. Refused before anything is asked when the corpus or a recording does not bind
 * exactly; never a partial result.
 */
export async function replay(
  decide: Decide,
  corpus: Corpus,
  recorded: Recordings,
  loopback?: string,
) {
  const groups = checkCorpus(corpus);
  if (loopback !== undefined && groups.some(({ stratum }) => stratum !== "synthetic")) {
    throw new Error("replay: the loopback control takes synthetic groups only; nothing asked");
  }
  const batches = batchesOf(groups);
  checkRecordings(corpus, recorded, batches);
  const bodies: string[] = [];
  const policy = policyFor(recorded.requestModel, loopback ?? UNUSED_URL);
  const offline = loopback === undefined ? bound(recorded, bodies) : undefined;
  const p = await askAll(decide, batches, policy, offline);
  if (offline !== undefined && bodies.length !== batches.length) {
    throw new Error("replay: a batch was not sent");
  }
  return { observations: observed(groups, p), bodies };
}

/** The synthetic reply to one body, from its own text alone: never from a label. */
function syntheticReply(body: string) {
  const { state } = decisionRequestSchema.parse(JSON.parse(body));
  const { items } = JSON.parse(state) as {
    items: { id: string; comment: string; diffHunk?: string }[];
  };
  const answers = items.map(({ id, comment, diffHunk }) => {
    const [strong, weak, [high, middle, low]] = diffHunk === undefined ? RULES.line : RULES.review;
    const noul = strong.test(comment) ? high : weak.test(comment) ? middle : low;
    return [id, { type: "noul", noul }];
  });
  const usage = { input_tokens: 0, output_tokens: 0 };
  return { model: SYNTHETIC_MODEL, answers: Object.fromEntries(answers) as object, usage };
}

/** Synthetic recordings for each batch of `corpus`, bound to what `decide` sent: how replay.json is made. */
export async function synthesize(decide: Decide, corpus: Corpus, requestModel: string) {
  const batches = batchesOf(checkCorpus(corpus));
  const recordings: Recording[] = [];
  await askAll(decide, batches, policyFor(requestModel, UNUSED_URL), (index, body) => {
    const reply = syntheticReply(body);
    const { group = "", names = new Map<string, string>() } = batches[index] ?? {};
    const questions = [...names.keys()];
    const request = digest(body);
    recordings.push({ group, questions, request, model: SYNTHETIC_MODEL, status: 200, reply });
    return { status: 200, body: JSON.stringify(reply) };
  });
  const { projection } = corpus;
  const [origin, model] = ["synthetic", SYNTHETIC_MODEL];
  return { schema: SCHEMA, origin, method: METHOD, model, requestModel, projection, recordings };
}

const FIELDS = [
  "n",
  "correction",
  "not-correction",
  "ambiguous",
  "yes",
  "unsure",
  "no",
  "unavailable",
  "falsePositives",
  "clearNoMisses",
  "positivesNotAdded",
] as const;
/** `no` is what a review start's advice excludes; everything else it retains. */
export type Tally = Record<(typeof FIELDS)[number], number>;

function add(tally: Tally, label: Label, verdict: Verdict): void {
  tally.n += 1;
  tally[label] += 1;
  tally[verdict] += 1;
  if (label === "not-correction" && verdict === "yes") tally.falsePositives += 1;
  if (label === "correction" && verdict === "no") tally.clearNoMisses += 1;
  if (label === "correction" && verdict !== "yes") tally.positivesNotAdded += 1;
}

function verdict(p: number | null, band: Band | null): Verdict {
  return p === null || band === null ? "unavailable" : readNoul(p, band.noBelow, band.yesAbove);
}

/** Each item's p, when `observations` cover the corpus exactly; else no partial score. */
function covering(corpus: Corpus, observations: readonly Observation[]) {
  const pairs = labelPairs(checkCorpus(corpus));
  const p = new Map(observations.map(({ id, p: value }) => [id, value]));
  if (p.size !== pairs.length || !pairs.every(([id]) => p.has(id))) {
    throw new Error("replay: the observations do not cover the corpus; no partial score");
  }
  return p;
}

/**
 * Counts by `<family> <stratum> <split> band=<band>`, a proxy under `band=none`, all unavailable.
 * The observations must cover every item exactly: no partial score.
 */
export function score(corpus: Corpus, observations: readonly Observation[], bands = TRIAL_BANDS) {
  const p = covering(corpus, observations);
  const rows = new Map<string, Tally>();
  for (const { family, stratum, split, items } of corpus.groups) {
    for (const band of stratum === "proxy" ? [null] : bands) {
      const key = `${family} ${stratum} ${split} band=${band?.name ?? "none"}`;
      const tally = rows.get(key) ?? (Object.fromEntries(FIELDS.map((f) => [f, 0])) as Tally);
      rows.set(key, tally);
      for (const { id, label } of items) add(tally, label, verdict(p.get(id) ?? null, band));
    }
  }
  return new Map([...rows].sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * Clear-no misses of labelled corrections in true strata, or why they are not measured: no
 * approved recording, or no labelled correction answered there.
 */
export function measuredMisses(
  corpus: Corpus,
  recorded: Recordings,
  observations: readonly Observation[],
  band: Band,
): number | string {
  if (recorded.origin !== "recorded" || (recorded.approval?.trim() ?? "") === "") {
    return `not measured (origin ${recorded.origin}: no approved independent recording)`;
  }
  const p = covering(corpus, observations);
  const answered = corpus.groups
    .filter(({ stratum }) => stratum === "true")
    .flatMap(({ items }) =>
      items.filter(({ id, label }) => label === "correction" && typeof p.get(id) === "number"),
    );
  if (answered.length === 0)
    return "not measured (no labelled correction answered in a true stratum)";
  return answered.filter(({ id }) => verdict(p.get(id) ?? null, band) === "no").length;
}
