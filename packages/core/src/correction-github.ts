// The snapshot `trellis correct fetch` writes: pull requests of every state with their reviews and
// the starts of their review threads, as links and metadata only (no text, no login). Pure; the
// CLI fetches and writes it; `collect --github` (#298) is to read it.
import { z } from "zod";
import { isIsoDate } from "./correction.ts";
import { REPO_NAME, issueLines, timestamp } from "./github-snapshot.ts";

/** The `schema` version of the snapshot `trellis correct fetch` writes. */
export const CORRECTION_SNAPSHOT_SCHEMA = 1;

/** Where `correct fetch` writes the snapshot by default, from the repository root; git-ignored. */
export const CORRECTION_SNAPSHOT_PATH = ".trellis/.cache/corrections/github.json";

/**
 * Who wrote a review or started a thread, never their login: `pr-author` is the pull request's
 * own author, `bot` an app or a `[bot]` account, `unknown` a deleted account.
 */
export const AUTHOR_KINDS = ["human", "pr-author", "bot", "unknown"] as const;
export type AuthorKind = (typeof AUTHOR_KINDS)[number];

/** The submitted review states; a `PENDING` review (a draft) is never stored. */
export const REVIEW_STATES = ["APPROVED", "CHANGES_REQUESTED", "COMMENTED", "DISMISSED"] as const;

/** A pull request's state: `closed` is closed without a merge. */
export const PULL_STATES = ["open", "closed", "merged"] as const;

/** A link to the review, comment or pull request on GitHub, where its text keeps its access rules. */
const link = z.url({ protocol: /^https?$/ });
const author = z.enum(AUTHOR_KINDS);

const reviewSchema = z.strictObject({
  url: link,
  state: z.enum(REVIEW_STATES),
  submittedAt: timestamp,
  author,
});

/** A review thread, by its first comment: replies continue the same signal. */
const threadSchema = z.strictObject({
  url: link,
  createdAt: timestamp,
  path: z.string().min(1),
  line: z.number().int().positive().nullable(),
  author,
});

/** `a` before `b` by the instant `at`, then by `url`: the order reviews and threads are written in. */
function byDate<T extends { readonly url: string }>(at: (item: T) => string) {
  return (a: T, b: T): number =>
    Date.parse(at(a)) - Date.parse(at(b)) || (a.url < b.url ? -1 : a.url > b.url ? 1 : 0);
}

/** True when `order` puts every item of `items` strictly after the one before: sorted, each once. */
function sortedBy<T>(order: (a: T, b: T) => number): (items: readonly T[]) => boolean {
  return (items) => items.every((item, i) => i === 0 || order(items[i - 1] as T, item) < 0);
}

const reviewOrder = byDate((review: { url: string; submittedAt: string }) => review.submittedAt);
const threadOrder = byDate((thread: { url: string; createdAt: string }) => thread.createdAt);

/** Open has neither close time, closed only `closedAt`, merged has `mergedAt`. */
function consistent(pull: {
  state: (typeof PULL_STATES)[number];
  closedAt: string | null;
  mergedAt: string | null;
}): boolean {
  if (pull.state === "open") return pull.closedAt === null && pull.mergedAt === null;
  if (pull.state === "closed") return pull.closedAt !== null && pull.mergedAt === null;
  return pull.mergedAt !== null;
}

const pullSchema = z
  .strictObject({
    number: z.number().int().positive(),
    url: link,
    headRefName: z.string().min(1),
    state: z.enum(PULL_STATES),
    createdAt: timestamp,
    closedAt: timestamp.nullable(),
    mergedAt: timestamp.nullable(),
    reviews: z
      .array(reviewSchema)
      .refine(sortedBy(reviewOrder), "must be sorted by submittedAt, then url, each once"),
    threads: z
      .array(threadSchema)
      .refine(sortedBy(threadOrder), "must be sorted by createdAt, then url, each once"),
  })
  .refine(consistent, {
    message:
      "must match closedAt and mergedAt: open has neither, closed only closedAt, merged has mergedAt",
    path: ["state"],
  });

const snapshotSchema = z.strictObject({
  schema: z.literal(CORRECTION_SNAPSHOT_SCHEMA),
  repo: z.string().regex(REPO_NAME, "must be <owner>/<name>"),
  since: z.string().refine(isIsoDate, "must be a YYYY-MM-DD date"),
  fetchedAt: timestamp,
  pulls: z.array(pullSchema).refine(
    sortedBy((a: { number: number }, b: { number: number }) => a.number - b.number),
    "must be sorted by number, each once",
  ),
});

/** A snapshot file of `trellis correct fetch`. */
export type CorrectionSnapshot = z.infer<typeof snapshotSchema>;
/** A pull request of the snapshot, with its reviews and review threads. */
export type CorrectionPull = z.infer<typeof pullSchema>;
/** A submitted review: its link, state, time and author kind. */
export type CorrectionReview = z.infer<typeof reviewSchema>;
/** A review thread by its first comment: link, time, file, line (null: none) and author kind. */
export type CorrectionThread = z.infer<typeof threadSchema>;

/** Invalid snapshot; `issues` holds one `<dotted.key.path>: <message>` line per problem. */
export class CorrectionSnapshotError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "CorrectionSnapshotError";
    this.issues = issues;
  }
}

/**
 * Validates parsed JSON against the snapshot schema; throws a `CorrectionSnapshotError` naming
 * each key path. Every reader of the file parses it with this.
 */
export function parseCorrectionSnapshot(input: unknown): CorrectionSnapshot {
  const result = snapshotSchema.safeParse(input);
  if (result.success) return result.data;
  throw new CorrectionSnapshotError(issueLines(result.error.issues));
}

/** A pull request as fetched: with `updatedAt`, which decides whether it is kept, never written. */
export type CollectedPull = CorrectionPull & { readonly updatedAt: string };

/** What `correct fetch` collected; pulls may repeat (pages shift while read) and carry extra keys. */
export interface CollectedSignals {
  readonly repo: string;
  readonly since: string;
  readonly fetchedAt: string;
  readonly pulls: readonly CollectedPull[];
}

function canonicalPull(pull: CorrectionPull) {
  return {
    number: pull.number,
    url: pull.url,
    headRefName: pull.headRefName,
    state: pull.state,
    createdAt: pull.createdAt,
    closedAt: pull.closedAt,
    mergedAt: pull.mergedAt,
    reviews: [...pull.reviews].sort(reviewOrder).map((review) => ({
      url: review.url,
      state: review.state,
      submittedAt: review.submittedAt,
      author: review.author,
    })),
    threads: [...pull.threads].sort(threadOrder).map((thread) => ({
      url: thread.url,
      createdAt: thread.createdAt,
      path: thread.path,
      line: thread.line,
      author: thread.author,
    })),
  };
}

/**
 * The snapshot text of `data`: keys in schema order, pulls by number, reviews by `submittedAt`
 * and threads by `createdAt` (then `url`), two-space indent, a final newline; equal data gives
 * equal text.
 */
export function serializeCorrectionSnapshot(
  data: Omit<CollectedSignals, "pulls"> & { readonly pulls: readonly CorrectionPull[] },
): string {
  const canonical = {
    schema: CORRECTION_SNAPSHOT_SCHEMA,
    repo: data.repo,
    since: data.since,
    fetchedAt: data.fetchedAt,
    pulls: [...data.pulls].sort((a, b) => a.number - b.number).map(canonicalPull),
  };
  return `${JSON.stringify(canonical, null, 2)}\n`;
}

/**
 * The snapshot of `data`: the pull requests updated from `since` (00:00Z) on, each number once
 * (the last one collected wins), checked against the schema. Throws a `CorrectionSnapshotError`
 * when the data breaks it.
 */
export function buildCorrectionSnapshot(data: CollectedSignals): CorrectionSnapshot {
  const from = Date.parse(`${data.since}T00:00:00Z`);
  const pulls = new Map(
    data.pulls
      .filter((pull) => Date.parse(pull.updatedAt) >= from)
      .map((pull) => [pull.number, pull]),
  );
  const text = serializeCorrectionSnapshot({ ...data, pulls: [...pulls.values()] });
  return parseCorrectionSnapshot(JSON.parse(text));
}
