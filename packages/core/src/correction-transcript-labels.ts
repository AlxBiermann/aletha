// The labels of a transcript replay (L-4, #1152): a frozen projection of the correction queue and
// the owner's own reviews of single human turns, joined to those turns by exact source only: never
// by a similar note, a date or an answer. Only a review makes a label. A queue row alone does not
// (its class may come from the model's own proposal), and a turn without a row is no negative.
// Pure; errors are fixed texts that quote no input. docs/architecture/correction-loop.md,
// "Transcript replay".
import { z } from "zod";
import type { TranscriptCandidate } from "./correction-transcript.ts";
import {
  DISMISSED,
  UNCLASSIFIED,
  CorrectionError,
  occurrenceOf,
  parseCorrectionQueue,
  type Correction,
} from "./correction.ts";

/** Why a replay is refused whole, with the fix: fixed texts, counts and positions only. */
export class TranscriptReplayError extends Error {
  readonly fix: string;

  constructor(refused: string, fix: string) {
    super(refused);
    this.name = "TranscriptReplayError";
    this.fix = fix;
  }
}

const reviewSchema = z.strictObject({
  /** The source of the human turn, `transcript:<harness>:<session>:turn:<n>`. */
  turn: z.string().min(1),
  label: z.enum(["correction", "not-correction", "ambiguous"]),
  /** The `source` of the queue row about this turn; null: the row with the turn's own source. */
  entry: z.string().min(1).nullable(),
});

const labelsSchema = z.strictObject({
  schema: z.literal(1),
  entries: z.array(z.unknown()),
  reviews: z.array(reviewSchema),
});

/** One turn as the owner judged it. */
export type TranscriptReview = z.infer<typeof reviewSchema>;

/** The queue rows at one point in time and the owner's reviews. */
export interface TranscriptLabels {
  readonly entries: readonly Correction[];
  readonly reviews: readonly TranscriptReview[];
}

/**
 * What is known about one turn. `correction` and `not-correction` are the owner's reviews, the
 * only ground truth; `ambiguous` is one too, without a verdict. `untriaged`: its queue row has no
 * class yet, or an old signal kind; `unreviewed`: a row, but no review; `absent`: neither.
 */
export const TRANSCRIPT_STANDINGS = [
  "correction",
  "not-correction",
  "ambiguous",
  "untriaged",
  "unreviewed",
  "absent",
] as const;
export type TranscriptStanding = (typeof TRANSCRIPT_STANDINGS)[number];

/** What is known about one turn; `expected` is the class of a confirmed correction. */
interface TurnLabel {
  readonly standing: TranscriptStanding;
  readonly expected: string | null;
}

/** The labels of every turn of the evaluated sessions, and the queue a replay may use. */
export interface TranscriptLabelJoin {
  /** By turn source. */
  readonly turns: ReadonlyMap<string, TurnLabel>;
  /** Queue rows about no turn of the evaluated sessions. */
  readonly unmatched: number;
  /** The queue without any row about an evaluated session: all a request may be built from. */
  readonly queued: readonly Correction[];
}

/** Classes that say nothing about a mistake: waiting for triage, or a signal kind of old rows. */
const UNDECIDED: ReadonlySet<string> = new Set([UNCLASSIFIED, "revert", "workaround-comment"]);

const LABELS_FIX =
  'write the labels file as docs/architecture/correction-loop.md, "Transcript replay", shows it';
const REVIEW_FIX = "correct the review and replay again; nothing was scored";

const conflict = (what: string) => new TranscriptReplayError(what, REVIEW_FIX);

/** Reads the labels from their JSON text, all or nothing; throws a `TranscriptReplayError`. */
export function parseTranscriptLabels(text: string): TranscriptLabels {
  try {
    const { entries, reviews } = labelsSchema.parse(JSON.parse(text));
    const lines = entries.map((entry) => JSON.stringify(entry)).join("\n");
    return { entries: parseCorrectionQueue(lines), reviews };
  } catch (error) {
    const known = [SyntaxError, z.ZodError, CorrectionError].some((kind) => error instanceof kind);
    if (!known) throw error;
    throw new TranscriptReplayError("the labels are not valid", LABELS_FIX);
  }
}

/** `transcript:<harness>:<session>:turn:`, the start of every source of the turn's session. */
const sessionOf = (source: string): string => source.slice(0, source.lastIndexOf(":") + 1);

/** The rows by source; a source of two rows is null, since no review can say which it means. */
function rowsBySource(entries: readonly Correction[]): Map<string, Correction | null> {
  const rows = new Map<string, Correction | null>();
  for (const row of entries) rows.set(row.source, rows.has(row.source) ? null : row);
  return rows;
}

/** The reviews by turn, each about an evaluated turn and with a row of its own. */
function reviewsByTurn(
  reviews: readonly TranscriptReview[],
  turns: ReadonlySet<string>,
): Map<string, TranscriptReview> {
  const byTurn = new Map(reviews.map((review) => [review.turn, review]));
  if (byTurn.size < reviews.length) throw conflict("two reviews name the same turn");
  const bound = reviews.map(({ turn, entry }) => entry ?? turn);
  if (new Set(bound).size < bound.length) throw conflict("two reviews name the same queue row");
  if (reviews.some(({ turn }) => !turns.has(turn))) {
    throw conflict("a review names a turn that is in none of the sessions");
  }
  return byTurn;
}

/** The label `review` gives with its queue row `row`; refuses a row that says otherwise. */
function reviewed({ label }: TranscriptReview, row: Correction | undefined): TurnLabel {
  if (label === "ambiguous") return { standing: label, expected: null };
  if (row !== undefined && UNDECIDED.has(row.class))
    return { standing: "untriaged", expected: null };
  const recorded = row !== undefined && row.class !== DISMISSED;
  if (recorded !== (label === "correction")) {
    throw conflict(
      label === "correction"
        ? "a review calls a turn a correction without a classified queue row"
        : "a review calls a turn no correction although its queue row has a class",
    );
  }
  return { standing: label, expected: recorded ? row.class : null };
}

/** The label of a turn from its own row, the row its review names (the same by default) and it. */
function labelOf(
  own: Correction | undefined,
  named: Correction | undefined,
  review: TranscriptReview | undefined,
): TurnLabel {
  if (review === undefined) {
    if (own === undefined) return { standing: "absent", expected: null };
    return { standing: UNDECIDED.has(own.class) ? "untriaged" : "unreviewed", expected: null };
  }
  if (review.entry !== null && named === undefined) {
    throw conflict("a review names a queue row that is not there");
  }
  if (own !== undefined && own.class !== named?.class && !UNDECIDED.has(own.class)) {
    throw conflict("two queue rows of one turn have different classes");
  }
  return reviewed(review, named);
}

/** `transcript:<harness>:<session>:turn:` of every session of `sessions`, each given once. */
function sessionsGiven(sessions: readonly (readonly TranscriptCandidate[])[]): Set<string> {
  const given = sessions.flatMap(([first]) => (first ? [sessionOf(first.source)] : []));
  const evaluated = new Set(given);
  if (evaluated.size < given.length) throw conflict("a session is given twice");
  return evaluated;
}

/**
 * Joins `labels` to the turns of the evaluated `sessions`, by exact source, and takes every row
 * about one of these sessions out of the queue: rows with a source in them, rows a review names
 * and rows of the same occurrence (`occurrenceOf`) as either. Refuses (`TranscriptReplayError`)
 * a session given twice, a source of two rows, a review of an unknown turn or row, two reviews of
 * one, and a review its row contradicts.
 */
export function joinTranscriptLabels(
  { entries, reviews }: TranscriptLabels,
  sessions: readonly (readonly TranscriptCandidate[])[],
): TranscriptLabelJoin {
  const evaluated = sessionsGiven(sessions);
  const sources = sessions.flatMap((candidates) => candidates.map(({ source }) => source));
  const rows = rowsBySource(entries);
  const byTurn = reviewsByTurn(reviews, new Set(sources));
  const rowOf = (source: string): Correction | undefined => {
    const row = rows.get(source);
    if (row === null) throw conflict("two queue rows share the source of a labelled turn");
    return row;
  };
  const about = new Set<string>();
  const turns = new Map<string, TurnLabel>();
  for (const source of sources) {
    const own = rowOf(source);
    const review = byTurn.get(source);
    const named = rowOf(review?.entry ?? source);
    for (const row of [own, named]) if (row !== undefined) about.add(occurrenceOf(row.source).key);
    turns.set(source, labelOf(own, named, review));
  }
  const unmatched = entries.filter(({ source }) => !about.has(occurrenceOf(source).key));
  const queued = unmatched.filter(({ source }) => !evaluated.has(sessionOf(source)));
  return { turns, unmatched: unmatched.length, queued };
}
