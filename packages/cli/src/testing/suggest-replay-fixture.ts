// Offline leave-one-out replay of `aletha correct suggest` (#1106), for tests only: a frozen
// class-and-note projection of a correction queue, one scratch queue per held-out row, and a
// System One stub on loopback that answers each request with the fixed reply bound to its digest.
// The suggestion is the caller's (`runCorrectSuggest`): this file imports neither `correct` nor
// `decide`, because gate, ratchet and map tests share this entry (boundary `decision-isolation`).
// A held-out row's class is read in two places only, `expectedClasses` and `score`.
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { format } from "node:util";
import {
  CORRECTIONS_PATH,
  isReservedClass,
  parseCorrectionQueue,
  serializeCorrection,
} from "@aletha/core";
import { initScratchGit } from "../../../../fixtures/git/scratch.ts";

interface Row {
  readonly class: string;
  readonly note: string;
}

/** `fixtures/corrections/suggest/replay/queue.json`: classes and notes in queue order. */
export interface Projection {
  /** `SCHEMA`; a file of another one is refused. */
  readonly schema: number;
  /** Where the rows were taken from: provenance, never read by a replay. */
  readonly source: { readonly path: string; readonly revision: string };
  /** `digest` of the rows as `[[class, note], …]`. */
  readonly digest: string;
  readonly rows: number;
  readonly eligible: number;
  readonly entries: readonly Row[];
}

interface Recording {
  /** `digest` of the exact request body this reply answers. */
  readonly request: string;
  readonly status: number;
  /** The System One reply, sent as it is; none for a status without a body. */
  readonly reply?: unknown;
}

/** `fixtures/corrections/suggest/replay/answers.json`: one recording per fold, in fold order. */
export interface Answers {
  readonly schema: number;
  /** `synthetic` for the baseline of `synthesize`; a consented recording names its own. */
  readonly origin: string;
  readonly method: string;
  /** The digest of the projection whose folds were asked. */
  readonly projection: string;
  readonly answers: readonly Recording[];
}

/** What one fold showed: the advice line and the request behind it. No held-out class. */
interface Observation {
  readonly line: string;
  readonly body: string;
}

interface Replay {
  readonly observations: readonly Observation[];
  /** The only address the folds may have asked. */
  readonly endpoint: string;
  /** Files of the scratch home a suggestion wrote, changed or removed: none expected. */
  readonly changed: readonly string[];
}

interface Outcome {
  readonly exitCode: number;
}

/** The action under evaluation: `runCorrectSuggest`. */
type Suggest = (options: { readonly note: string }) => Promise<Outcome>;

interface Reply {
  readonly status: number;
  readonly body: string;
}

/** The reply for the body of fold `fold` (0-based), or none: the fold then fails. */
type Respond = (fold: number, body: string) => Reply | undefined;

const SCHEMA = 1;
const POLICY = join(import.meta.dirname, "../../../../fixtures/decide/doctor-policy.json");
/** The policy's model name: part of every request body, so of every request digest. */
const MODEL = "offline-replay";
const SYNTHETIC_MODEL = "synthetic-word-overlap";
const METHOD =
  "No model. Each order selects the first presented class sharing most distinct words with the note (probability 1, every other class 0); its companion is 1 when a word is shared, else 0. Computed from the request text alone.";
// The old signal buckets count as untriaged, like the reserved classes (#1103).
const LEGACY = ["revert", "workaround-comment"];

/** `sha256:<hex>` of `text` as UTF-8. */
export function digest(text: string): string {
  return `sha256:${createHash("sha256").update(text).digest("hex")}`;
}

function rowsDigest(entries: readonly Row[]): string {
  return digest(JSON.stringify(entries.map((row) => [row.class, row.note])));
}

/** Each row whose real class has at least two entries before any holdout, in queue order. */
function eligibleRows(entries: readonly Row[]): { index: number; row: Row }[] {
  const count = new Map<string, number>();
  for (const { class: name } of entries) count.set(name, (count.get(name) ?? 0) + 1);
  return entries
    .map((row, index) => ({ index, row }))
    .filter(({ row: { class: name } }) => {
      return !isReservedClass(name) && !LEGACY.includes(name) && (count.get(name) ?? 0) > 1;
    });
}

/** The projection of a queue's text: its classes and notes, without source, date or rule. */
export function project(queue: string, revision: string): Projection {
  const entries = parseCorrectionQueue(queue).map(({ class: name, note }) => ({
    class: name,
    note,
  }));
  return {
    schema: SCHEMA,
    source: { path: CORRECTIONS_PATH, revision },
    digest: rowsDigest(entries),
    rows: entries.length,
    eligible: eligibleRows(entries).length,
    entries,
  };
}

/** The rows of a stored projection; one whose provenance no longer describes them is refused. */
function checkedRows(projection: Projection): readonly Row[] {
  const { schema, digest: stored, rows, eligible, entries } = projection;
  if (schema !== SCHEMA) throw new Error("replay: unknown projection schema");
  if (rowsDigest(entries) !== stored) {
    throw new Error("replay: stale projection digest: regenerate the projection and its answers");
  }
  if (rows !== entries.length || eligible !== eligibleRows(entries).length) {
    throw new Error("replay: the projection's counts do not describe its rows");
  }
  return entries;
}

/** The recorded class of each held-out row, in fold order: for `score` and nothing else. */
export function expectedClasses(projection: Projection): string[] {
  return eligibleRows(checkedRows(projection)).map(({ row }) => row.class);
}

interface Fold {
  /** The held-out row's note: the query. */
  readonly note: string;
  /** A valid queue of every other row, with inert metadata. */
  readonly queue: string;
}

/** One fold per eligible row. The row leaves by its position, before anything groups the rest. */
function folds(entries: readonly Row[]): Fold[] {
  return eligibleRows(entries).map((held) => {
    const rest = entries.flatMap((row, index) => {
      if (index === held.index) return [];
      const source = `https://example.invalid/replay/${String(index + 1)}`;
      return [serializeCorrection({ date: "2000-01-01", ...row, source, rule: null })];
    });
    return { note: held.row.note, queue: rest.join("") };
  });
}

/** A System One stub on loopback, on a port the OS picks. */
async function startStub() {
  let bodies: string[] = [];
  let respond: (body: string) => Reply | undefined = () => undefined;
  let refused = false;
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8").on("data", (text: string) => {
      body += text;
    });
    request.on("end", () => {
      bodies.push(body);
      const isBatch = request.method === "POST" && request.url === "/v1/systemone";
      const reply = isBatch ? respond(body) : undefined;
      // No recording for this request: the fold fails; nothing is made up in its place.
      refused ||= reply === undefined;
      response.writeHead(reply?.status ?? 500).end(reply?.body ?? "");
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("replay: no stub port");
  return {
    baseUrl: `http://127.0.0.1:${String(address.port)}`,
    /** Answers with `next` from now on; returns the bodies received from now on. */
    arm(next: (body: string) => Reply | undefined): readonly string[] {
      respond = next;
      bodies = [];
      return bodies;
    },
    refused: () => refused,
    async close(): Promise<void> {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

interface Scratch {
  readonly home: string;
  readonly tree: string;
  readonly env: NodeJS.ProcessEnv;
}

/** A fresh repository under a home of its own whose policy names the stub as local provider. */
function scratchRepository(home: string, baseUrl: string): Scratch {
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    ALETHA_HOME: join(home, "state"),
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const tree = join(home, "repo");
  mkdirSync(join(tree, ".aletha"), { recursive: true });
  initScratchGit({ cwd: tree, env, branch: "main", quiet: true });
  const base = JSON.parse(readFileSync(POLICY, "utf8")) as object;
  const decisionModel = { provider: "local", model: MODEL, baseUrl };
  writeFileSync(join(tree, ".aletha/policy.json"), JSON.stringify({ ...base, decisionModel }));
  return { home, tree, env };
}

/** Path and content digest of every file under `home` but git's own. */
function files(home: string): string[] {
  return readdirSync(home, { recursive: true, encoding: "utf8", withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !path.split(sep).includes(".git"))
    .map((path) => `${path.slice(home.length + 1)}\t${digest(readFileSync(path, "latin1"))}`)
    .sort();
}

/** Sends one stream of the console to `sink`; returns the undo. */
function capture(stream: "log" | "error", sink: string[]): () => void {
  const before = Object.getOwnPropertyDescriptor(console, stream);
  const value = (...args: unknown[]): void => {
    sink.push(`${format(...args)}\n`);
  };
  Object.defineProperty(console, stream, { configurable: true, writable: true, value });
  return () => {
    if (before === undefined) Reflect.deleteProperty(console, stream);
    else Object.defineProperty(console, stream, before);
  };
}

/** The action in this process, as a child started in `tree` with `env` would run it. */
async function inScratch({ tree, env }: Scratch, action: () => Promise<Outcome>) {
  const out: string[] = [];
  const undo = [capture("log", out), capture("error", [])];
  const before = { cwd: process.cwd(), env: process.env };
  try {
    process.chdir(tree);
    process.env = env;
    const { exitCode } = await action();
    return { exitCode, out: out.join("") };
  } finally {
    process.env = before.env;
    process.chdir(before.cwd);
    for (const restore of undo) restore();
  }
}

/** Asks one fold. Anything but one request, one advice line and exit 0 ends the replay. */
async function ask(suggest: Suggest, scratch: Scratch, fold: Fold, bodies: readonly string[]) {
  writeFileSync(join(scratch.tree, CORRECTIONS_PATH), fold.queue);
  const before = files(scratch.home);
  const { exitCode, out } = await inScratch(scratch, () => suggest({ note: fold.note }));
  const [body] = bodies;
  if (body === undefined || bodies.length > 1 || exitCode !== 0 || !/^[^\n]+\n$/.test(out)) {
    throw new Error(
      `expected one request and one advice line, got ${String(bodies.length)} request(s) and exit ${String(exitCode)}`,
    );
  }
  const after = files(scratch.home);
  const changed = [...before, ...after].filter(
    (file) => !before.includes(file) || !after.includes(file),
  );
  return { observation: { line: out.trimEnd(), body }, changed };
}

/** Every fold through `suggest`, each against a scratch queue and the stub. No partial result. */
async function run(suggest: Suggest, queues: readonly Fold[], respond: Respond): Promise<Replay> {
  const home = mkdtempSync(join(tmpdir(), "aletha-suggest-replay-"));
  const stub = await startStub();
  try {
    const scratch = scratchRepository(home, stub.baseUrl);
    const observations: Observation[] = [];
    const changed = new Set<string>();
    for (const [index, fold] of queues.entries()) {
      const at = `replay: fold ${String(index + 1)} of ${String(queues.length)}`;
      const bodies = stub.arm((body) => respond(index, body));
      const asked = await ask(suggest, scratch, fold, bodies).catch((error: unknown) => {
        throw new Error(`${at}: ${error instanceof Error ? error.message : "failed"}`);
      });
      if (stub.refused()) {
        throw new Error(`${at}: the request does not match its recording; nothing replaced`);
      }
      observations.push(asked.observation);
      for (const file of asked.changed) changed.add(file.slice(0, file.indexOf("\t")));
    }
    return { observations, endpoint: `${stub.baseUrl}/v1/systemone`, changed: [...changed] };
  } finally {
    await stub.close();
    rmSync(home, { recursive: true, force: true });
  }
}

/**
 * Replays `recorded` for the folds of `projection`: each fold's request must be the one its
 * recording is bound to. A stale projection, answers of another projection, a missing or an
 * extra recording is refused before anything is asked; a request without its recording ends the
 * replay. Nothing is ever answered in a recording's place.
 */
export async function replay(
  suggest: Suggest,
  projection: Projection,
  recorded: Answers,
): Promise<Replay> {
  const queues = folds(checkedRows(projection));
  const { answers } = recorded;
  if (recorded.schema !== SCHEMA) throw new Error("replay: unknown answers schema");
  if (recorded.projection !== projection.digest) {
    throw new Error("replay: the answers were recorded for another projection digest");
  }
  if (answers.length !== queues.length) {
    const fault = answers.length < queues.length ? "missing" : "extra";
    throw new Error(
      `replay: ${fault} recording: ${String(answers.length)} for ${String(queues.length)} folds`,
    );
  }
  return run(suggest, queues, (fold, body) => {
    const answer = answers[fold];
    if (answer?.request !== digest(body)) return undefined;
    const { status, reply } = answer;
    return { status, body: reply === undefined ? "" : JSON.stringify(reply) };
  });
}

interface Wire {
  readonly state: string;
  readonly questions: Record<"forward" | "reverse", { readonly criteria: Record<string, string> }>;
}

function words(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
}

/** The first presented option that shares most distinct words with the note, and its companion. */
function pick(wanted: ReadonlySet<string>, criteria: Record<string, string>) {
  let choice = "";
  let most = -1;
  for (const [option, description] of Object.entries(criteria)) {
    const { class: name, notes } = JSON.parse(description) as { class: string; notes: string[] };
    const shared = [...words([name, ...notes].join(" "))].filter((word) => wanted.has(word));
    if (shared.length > most) {
      choice = option;
      most = shared.length;
    }
  }
  const probabilities = Object.keys(criteria).map((option) => [option, option === choice ? 1 : 0]);
  return {
    answer: {
      type: "choice",
      choice,
      confidence: 1,
      probabilities: Object.fromEntries(probabilities) as Record<string, number>,
    },
    fits: { type: "noul", noul: most > 0 ? 1 : 0 },
  };
}

/** The synthetic baseline's reply to one request, from the text of that request alone. */
function syntheticReply(body: string) {
  const { state, questions } = JSON.parse(body) as Wire;
  const { note } = JSON.parse(state) as { note: string };
  const wanted = words(note);
  const forward = pick(wanted, questions.forward.criteria);
  const reverse = pick(wanted, questions.reverse.criteria);
  return {
    model: SYNTHETIC_MODEL,
    answers: {
      forward: forward.answer,
      forwardFits: forward.fits,
      reverse: reverse.answer,
      reverseFits: reverse.fits,
    },
    usage: { input_tokens: 0, output_tokens: 0 },
  };
}

/**
 * The answers of the synthetic baseline for the folds of `projection`, each bound to the request
 * the real suggestion path sent. This is how `answers.json` is regenerated; a replay never calls
 * it.
 */
export async function synthesize(suggest: Suggest, projection: Projection): Promise<Answers> {
  const answers: Recording[] = [];
  await run(suggest, folds(checkedRows(projection)), (_fold, body) => {
    const reply = syntheticReply(body);
    answers.push({ request: digest(body), status: 200, reply });
    return { status: 200, body: JSON.stringify(reply) };
  });
  return {
    schema: SCHEMA,
    origin: "synthetic",
    method: METHOD,
    projection: projection.digest,
    answers,
  };
}

/** The four outcomes sum to `eligible`; `shortlistMisses` is a subset counted apart. */
interface Score {
  eligible: number;
  exact: number;
  wrong: number;
  abstained: number;
  skipped: number;
  shortlistMisses: number;
}

function outcome(line: string, expected: string): "exact" | "wrong" | "abstained" | "skipped" {
  if (line.startsWith("skipped: ")) return "skipped";
  if (line === "no class fits") return "abstained";
  const proposal = /^(\S+) p=\S+$/.exec(line);
  if (proposal === null) throw new Error("replay: an advice line is none of the three forms");
  return proposal[1] === expected ? "exact" : "wrong";
}

/**
 * Compares each fold's advice with the recorded class of its held-out row. A skip is no wrong
 * guess and an abstention no hit; a fold whose request did not offer the recorded class stays in
 * `eligible` and is counted as a shortlist miss besides its outcome.
 */
export function score(observations: readonly Observation[], expected: readonly string[]): Score {
  if (observations.length !== expected.length) {
    throw new Error(
      `replay: ${String(observations.length)} folds for ${String(expected.length)} expected classes; no partial score`,
    );
  }
  const total = { eligible: 0, exact: 0, wrong: 0, abstained: 0, skipped: 0, shortlistMisses: 0 };
  for (const [index, { line, body }] of observations.entries()) {
    const name = expected[index] ?? "";
    const { questions } = JSON.parse(body) as Wire;
    const offered = Object.keys(questions.forward.criteria);
    total.eligible += 1;
    total[outcome(line, name)] += 1;
    if (!offered.includes(`class:${name}`)) total.shortlistMisses += 1;
  }
  return total;
}

/** The aggregate line. It opens with the answers' origin, so a baseline never reads as a model. */
export function report(origin: string, total: Score): string {
  const { eligible, exact, wrong, abstained, skipped, shortlistMisses } = total;
  return `${origin} replay: eligible=${String(eligible)} exact=${String(exact)} wrong=${String(wrong)} abstained=${String(abstained)} skipped=${String(skipped)} shortlist-misses=${String(shortlistMisses)}`;
}
