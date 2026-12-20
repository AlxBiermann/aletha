// The screening snapshot (L-1, #1130): an explicitly selected envelope, schema 2, around the
// unchanged schema-1 snapshot of `aletha correct fetch`, adding per review thread a human started
// on an agent pull request its first comment's text and the diff hunk that comment is attached
// to. Pure: no command writes or reads it yet (#230). `parseCorrectionSnapshot` stays strict and
// refuses it; only `parseCorrectionScreening` reads both versions. Errors name key paths, never
// the text.
import { z } from "zod";
import {
  CorrectionSnapshotError,
  buildCorrectionSnapshot,
  canonicalSnapshot,
  eligibleThreadStarts,
  latestPulls,
  parseCorrectionSnapshot,
  snapshotCorrections,
  snapshotSchema,
} from "./correction-github.ts";
import type {
  CollectedSignals,
  CorrectionPull,
  CorrectionSnapshot,
  CorrectionThread,
} from "./correction-github.ts";
import { usableText } from "./correction-github-api.ts";
import type { CollectedContextPull } from "./correction-github-api.ts";
import type { Correction } from "./correction.ts";
import { issueLines } from "./github-snapshot.ts";

// The screening read model in one place: the core entry re-exports this module whole.
export {
  CORRECTION_CONTEXT_PULLS_QUERY,
  CORRECTION_CONTEXT_THREADS_QUERY,
  parseContextThreadsPage,
  parseCorrectionContextPullsPage,
} from "./correction-github-api.ts";
export type {
  CollectedContextPull,
  CorrectionContextPullsPage,
  PagedContextPull,
  ReviewText,
} from "./correction-github-api.ts";

/** The `schema` version of the screening snapshot. */
const CORRECTION_SCREENING_SCHEMA = 2;

/** What a screening fetch collected; pulls may repeat, the last one collected wins. */
export interface CollectedScreening extends Omit<CollectedSignals, "pulls"> {
  readonly pulls: readonly CollectedContextPull[];
}

const text = z.string().refine(usableText, "must not be blank");

const contextSchema = z.strictObject({
  pull: z.number().int().positive(),
  source: z.string().min(1),
  body: text,
  diffHunk: text,
});

/** The context of one review thread start: its pull request, its first comment's URL and texts. */
export type ReviewContext = z.infer<typeof contextSchema>;

const envelopeSchema = z.strictObject({
  schema: z.literal(CORRECTION_SCREENING_SCHEMA),
  snapshot: snapshotSchema,
  contexts: z.array(contextSchema),
});

const versionSchema = z.object({ schema: z.literal([1, 2], "must be 1 or 2") });

/** A screening snapshot as read: the metadata snapshot and the contexts of its thread starts. */
export interface CorrectionScreening {
  readonly snapshot: CorrectionSnapshot;
  readonly contexts: readonly ReviewContext[];
}

/** What a link of the snapshot names: its pull request and, for a thread start, the thread. */
interface Referent {
  readonly pull: CorrectionPull;
  readonly thread: { readonly at: number; readonly start: CorrectionThread } | null;
}

/** The collecting policy and date a context must be eligible under. */
interface Collecting {
  readonly since: string;
  readonly branchPrefix: string;
}

/** Every link of `snapshot` with what it names; a thread start also by its snapshot position. */
function referents(snapshot: CorrectionSnapshot): Map<string, Referent[]> {
  const links = new Map<string, Referent[]>();
  const add = (url: string, referent: Referent) =>
    links.set(url, [...(links.get(url) ?? []), referent]);
  let at = 0;
  for (const pull of snapshot.pulls) {
    add(pull.url, { pull, thread: null });
    for (const review of pull.reviews) add(review.url, { pull, thread: null });
    for (const start of pull.threads) add(start.url, { pull, thread: { at: at++, start } });
  }
  return links;
}

/** The snapshot position of the thread start `source` links (-1: none). */
function positionOf(links: Map<string, Referent[]>, source: string): number {
  return links.get(source)?.[0]?.thread?.at ?? -1;
}

/**
 * Why `context` binds to no thread start of `found` eligible under `collecting`, or repeats
 * context `first`; null when it binds once.
 */
function bindingIssue(
  context: ReviewContext,
  found: readonly Referent[],
  collecting: Collecting,
  first: number | undefined,
): readonly ["pull" | "source", string] | null {
  const [referent] = found;
  if (referent === undefined) return ["source", "must link the first comment of a review thread"];
  if (found.length > 1) return ["source", `is ambiguous: ${String(found.length)} links match`];
  if (referent.thread === null)
    return ["source", "must link a review thread, not a review or pull"];
  if (referent.pull.number !== context.pull) {
    return ["pull", "must be the pull request of its thread"];
  }
  if (!referent.pull.headRefName.startsWith(collecting.branchPrefix)) {
    return ["pull", "must be an agent pull request (branchPrefix)"];
  }
  if (referent.thread.start.author !== "human") return ["source", "must link a human's thread"];
  if (referent.thread.start.createdAt.slice(0, 10) < collecting.since) {
    return ["source", "must link a thread started on or after since"];
  }
  return first === undefined ? null : ["source", `repeats contexts.${String(first)}`];
}

/**
 * The `contexts.<i>.<key>: <message>` lines for contexts that bind to no single eligible thread
 * start (dangling, ambiguous, cross-PR, not on an agent pull request, not by a human, before the
 * snapshot's `since`) or repeat one; when each binds once, a line when they are not in snapshot
 * order.
 */
function bindingIssues({ snapshot, contexts }: CorrectionScreening, branchPrefix: string) {
  const links = referents(snapshot);
  const collecting = { since: snapshot.since, branchPrefix };
  const seen = new Map<string, number>();
  const issues: string[] = [];
  const positions: number[] = [];
  for (const [i, context] of contexts.entries()) {
    const found = links.get(context.source) ?? [];
    const issue = bindingIssue(context, found, collecting, seen.get(context.source));
    if (issue !== null) issues.push(`contexts.${String(i)}.${issue[0]}: ${issue[1]}`);
    if (!seen.has(context.source)) seen.set(context.source, i);
    positions.push(positionOf(links, context.source));
  }
  const sorted = positions.every((position, i) => (positions[i - 1] ?? -1) < position);
  if (issues.length === 0 && !sorted) issues.push("contexts: must be in snapshot order");
  return issues;
}

/**
 * Reads a screening snapshot of either version under the collecting policy's `branchPrefix`:
 * schema 1 (the metadata snapshot, checked by `parseCorrectionSnapshot`; no contexts) or schema 2
 * (`{ schema, snapshot, contexts }`, strict, each context bound to exactly one thread start of its
 * pull request, an agent one, that a human started on or after the snapshot's `since`, each once,
 * in snapshot order). Throws a `CorrectionSnapshotError` whose lines name key paths, never a text.
 */
export function parseCorrectionScreening(
  input: unknown,
  branchPrefix: string,
): CorrectionScreening {
  const version = versionSchema.safeParse(input);
  if (!version.success) throw new CorrectionSnapshotError(issueLines(version.error.issues));
  if (version.data.schema === 1) return { snapshot: parseCorrectionSnapshot(input), contexts: [] };
  const result = envelopeSchema.safeParse(input);
  if (!result.success) throw new CorrectionSnapshotError(issueLines(result.error.issues));
  const issues = bindingIssues(result.data, branchPrefix);
  if (issues.length > 0) throw new CorrectionSnapshotError(issues);
  return { snapshot: result.data.snapshot, contexts: result.data.contexts };
}

/**
 * The schema-2 text of `screening`: the snapshot as `serializeCorrectionSnapshot` writes it under
 * `snapshot`, then `contexts` in snapshot order (pull number, then thread), keys `pull`, `source`,
 * `body`, `diffHunk`; two-space indent and a final newline, so equal data gives equal text.
 */
export function serializeCorrectionScreening(screening: CorrectionScreening): string {
  const links = referents(screening.snapshot);
  const contexts = [...screening.contexts]
    .sort((a, b) => positionOf(links, a.source) - positionOf(links, b.source))
    .map(({ pull, source, body, diffHunk }) => ({ pull, source, body, diffHunk }));
  const canonical = {
    schema: CORRECTION_SCREENING_SCHEMA,
    snapshot: canonicalSnapshot(screening.snapshot),
    contexts,
  };
  return `${JSON.stringify(canonical, null, 2)}\n`;
}

/**
 * The screening snapshot of `data`: the metadata snapshot `buildCorrectionSnapshot` makes, and a
 * context for each thread start `snapshotCorrections` would queue for `data.since` and
 * `branchPrefix` whose usable text the pull request collected last holds. Every other text (a
 * bot's, an earlier thread's, another pull request's, a blank one) is dropped. Throws a
 * `CorrectionSnapshotError` when the data breaks the schema.
 */
export function buildCorrectionScreening(
  data: CollectedScreening,
  branchPrefix: string,
): CorrectionScreening {
  const snapshot = buildCorrectionSnapshot(data);
  const texts = new Map(
    latestPulls(data).map((pull) => [pull.number, new Map(pull.texts.map((t) => [t.source, t]))]),
  );
  const contexts = eligibleThreadStarts(snapshot, data.since, branchPrefix).flatMap(
    ({ pull, thread }) => {
      const found = texts.get(pull.number)?.get(thread.url);
      if (found === undefined || !usableText(found.body) || !usableText(found.diffHunk)) return [];
      return [
        { pull: pull.number, source: thread.url, body: found.body, diffHunk: found.diffHunk },
      ];
    },
  );
  const text = serializeCorrectionScreening({ snapshot, contexts });
  return parseCorrectionScreening(JSON.parse(text), branchPrefix);
}

/** A review thread start with its context: where it is, and what its first comment says. */
export interface ReviewCandidate {
  readonly source: string;
  readonly date: string;
  readonly path: string;
  readonly line: number | null;
  readonly body: string;
  readonly diffHunk: string;
}

/** The review candidates of one pull request, in thread order. */
export interface PullCandidates {
  readonly number: number;
  readonly reviews: readonly ReviewCandidate[];
}

/**
 * What `screening` gives for `since` and `branchPrefix`, both applied again: `signals`, exactly the
 * entries `snapshotCorrections` gives for its snapshot, and per pull request in snapshot order the
 * review candidates: each eligible thread start whose context `screening` holds, matched by its
 * pull request and source, never by position or text. Without contexts, `pulls` is empty.
 */
export function screeningCandidates(
  screening: CorrectionScreening,
  since: string,
  branchPrefix: string,
): { readonly signals: Correction[]; readonly pulls: PullCandidates[] } {
  const contexts = new Map(screening.contexts.map((context) => [context.source, context]));
  const pulls: { number: number; reviews: ReviewCandidate[] }[] = [];
  for (const { pull, thread } of eligibleThreadStarts(screening.snapshot, since, branchPrefix)) {
    const context = contexts.get(thread.url);
    if (context?.pull !== pull.number) continue;
    const { url: source, createdAt, path, line } = thread;
    const { body, diffHunk } = context;
    const review = { source, date: createdAt.slice(0, 10), path, line, body, diffHunk };
    const last = pulls.at(-1);
    if (last?.number === pull.number) last.reviews.push(review);
    else pulls.push({ number: pull.number, reviews: [review] });
  }
  return { signals: snapshotCorrections(screening.snapshot, since, branchPrefix), pulls };
}
