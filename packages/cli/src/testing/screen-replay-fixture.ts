// Offline labelled replay of correction screening (#1132), for tests only: a frozen corpus of
// this repository's comment text with hand labels, the production request builder (#1131), the
// `decide` entry (#228) on an injected transport that answers each batch with the fixed recording
// bound to its exact request. Counting is `screen-replay-score.ts`; nothing here picks or enables
// a threshold. This file imports neither `correct` nor `decide` (boundary `decision-isolation`):
// the test passes `decide` in. Labels are only validated and digested here (`checkCorpus`,
// `freeze`); no request, replay or recording reads them.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildScreeningBatches,
  decisionRequestSchema,
  GITHUB_SIGNAL_PREFIXES,
  parseDecisionResponse,
  parsePolicy,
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
export interface Observation {
  readonly id: string;
  readonly p: number | null;
}

interface Batch {
  readonly group: string;
  readonly request: ScreeningRequest;
  /** Item ids by question name, in wire order. */
  readonly names: ReadonlyMap<string, string>;
}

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

/** A true or proxy group is named by its commit or pull request; a synthetic one says it is. */
function named({ id, family, stratum, commit, pull }: Group): boolean {
  if (stratum === "synthetic") return id.startsWith("synthetic:");
  return id === (family === "lines" ? `commit:${commit}` : `pull:${String(pull)}`);
}

/** The groups of a stored corpus; refused when a digest, id, label, split or grouping fails. */
export function checkCorpus(corpus: Corpus): readonly Group[] {
  const { schema, groups } = corpus;
  const pairs = labelPairs(groups);
  const ids = [...groups.map(({ id }) => id), ...pairs.map(([id]) => id)];
  const rule = splits(groups);
  const sources = groups.map((g) => (g.family === "lines" ? g.commit : `#${String(g.pull)}`));
  const faults: [boolean, string][] = [
    [schema !== SCHEMA, "unknown corpus schema"],
    [digest(unlabelled(groups)) !== corpus.projection, "stale projection digest"],
    [digest(JSON.stringify(pairs)) !== corpus.labels, "stale labels digest"],
    [new Set(ids).size !== ids.length, "duplicate id"],
    [!pairs.every(([, label]) => LABELS.includes(label)), "unknown label"],
    [groups.some(({ id, split }) => rule.get(id) !== split), "a split breaks the hold-out rule"],
    [!groups.every(named), "a group id does not name its commit or pull request"],
    [new Set(sources).size !== sources.length, "a commit or pull request is split over groups"],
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

/** 200 with a reply, or one error status without that the client does not retry (429, 529). */
function checkStatus({ status, reply }: Recording, at: string): void {
  const failed = Number.isInteger(status) && status >= 400 && status <= 599 && status !== 429;
  if (status === 200 ? reply === undefined : !failed || status === 529 || reply !== undefined) {
    throw new Error(`${at} has status ${String(status)}: only 200 with a reply or a final error`);
  }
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
  checkStatus(recording, at);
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

/** How `askAll` asks: through `answer` in process or, without it, over the network. */
interface Ask {
  readonly answer?: Answer | undefined;
  /** When given, a skipped batch whose recording answers it ends the replay. */
  readonly recorded?: Recordings;
}

/** `fetch` for batch `index` through `answer`; what `answer` throws lands in `state.fault`. */
function transport(answer: Answer, index: number, state: { fault?: Error }): typeof fetch {
  return async (_url, init) => {
    try {
      const replied = answer(index, await new Response(init?.body).text());
      return new Response(replied.body === "" ? null : replied.body, { status: replied.status });
    } catch (error) {
      state.fault = error instanceof Error ? error : new Error("replay: the transport failed");
      throw state.fault;
    }
  };
}

/** A skip is an unavailable answer only when the batch's recording, if any, records a failure. */
function refuseSkip({ recorded }: Ask, index: number, reason: string): void {
  if (recorded?.recordings[index]?.status !== 200) return;
  throw new Error(
    `replay: batch ${String(index + 1)} was skipped (${reason}) although its recording answers it`,
  );
}

/**
 * Asks each batch through `decide`. A fault of the transport, which `decide` reports as a skip,
 * and a skip of a batch its recording answers end the replay: neither is an unavailable answer.
 */
async function askAll(decide: Decide, batches: readonly Batch[], policy: Policy, ask: Ask) {
  const p = new Map<string, number>();
  for (const [index, { request, names }] of batches.entries()) {
    const state: { fault?: Error } = {};
    const fetcher = ask.answer && transport(ask.answer, index, state);
    const result = await decide(policy, {}, request, fetcher);
    if (state.fault !== undefined) throw state.fault;
    if ("skipped" in result) {
      refuseSkip(ask, index, result.skipped);
      continue;
    }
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
  const p = await askAll(decide, batches, policy, { answer: offline, recorded });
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
  const answer: Answer = (index, body) => {
    const reply = syntheticReply(body);
    const { group = "", names = new Map<string, string>() } = batches[index] ?? {};
    const questions = [...names.keys()];
    const request = digest(body);
    recordings.push({ group, questions, request, model: SYNTHETIC_MODEL, status: 200, reply });
    return { status: 200, body: JSON.stringify(reply) };
  };
  await askAll(decide, batches, policyFor(requestModel, UNUSED_URL), { answer });
  const { projection } = corpus;
  const [origin, model] = ["synthetic", SYNTHETIC_MODEL];
  return { schema: SCHEMA, origin, method: METHOD, model, requestModel, projection, recordings };
}
