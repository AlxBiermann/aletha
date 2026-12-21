// Offline replay of transcript screening (L-4, #1152): the production requests of #1147 for whole
// sessions, answered only by recordings bound to them, and the counts of the answers against the
// owner's labels (correction-transcript-labels.ts). Every evaluated session is held out: no row
// about one is a known source, an example or an option. No expected answer reaches a request or a
// prediction. A recording that does not fit ends the replay; nothing takes its place.
// Pure: the caller reads the files and hands in sha256. docs/architecture/correction-loop.md,
// "Transcript replay".
import { z } from "zod";
import { namesFixedModel } from "./correction-screen-result.ts";
import { correctionShortlist } from "./correction-shortlist.ts";
import {
  readTranscriptClass,
  readTranscriptScreen,
  transcriptProposal,
  transcriptScreens,
  type TranscriptProposal,
  type TranscriptStep,
} from "./correction-transcript-advice.ts";
import {
  joinTranscriptLabels,
  TRANSCRIPT_STANDINGS,
  TranscriptReplayError,
  type TranscriptLabelJoin,
  type TranscriptLabels,
  type TranscriptStanding,
} from "./correction-transcript-labels.ts";
import type { TranscriptCandidate } from "./correction-transcript.ts";
import type { Correction } from "./correction.ts";
import { decisionRequestSchema, parseDecisionResponse, type DecisionResult } from "./decision.ts";

/** sha256 of a text (UTF-8) as 64 lowercase hex characters. */
type Sha256 = (text: string) => string;

/** What the decision client says when a sent request got no usable answer. */
const UNAVAILABLE =
  /^(?:timeout|network error|body read failed|invalid JSON|invalid response|HTTP [1-5]\d\d)$/;

const bound = {
  stage: z.enum(["screen", "class"]),
  /** The source of the human turn asked about. */
  turn: z.string().min(1),
  /** `sha256:<hex>` of the exact request body. */
  request: z.string().regex(/^sha256:[0-9a-f]{64}$/),
};
const nonblank = z.string().regex(/\S/);

const recordingsSchema = z.strictObject({
  schema: z.literal(1),
  /** `recorded` from a model; `synthetic` ones only show that the replay counts correctly. */
  origin: z.enum(["recorded", "synthetic"]),
  /** Who approved using them for this evaluation, and when. */
  approval: nonblank.optional(),
  /** The model name in every request body. */
  requestModel: nonblank,
  /** The model and version every reply names, never a moving alias. */
  model: z.string().refine(namesFixedModel),
  recordings: z.array(
    z.union([
      z.strictObject({ ...bound, reply: z.unknown() }),
      z.strictObject({ ...bound, unavailable: z.string().regex(UNAVAILABLE) }),
    ]),
  ),
});

/** Recorded answers, one per request, in request order. */
export type TranscriptRecordings = z.infer<typeof recordingsSchema>;

const FORMAT_FIX =
  'write the recordings as docs/architecture/correction-loop.md, "Transcript replay", shows them';
const RECORD_FIX = "record every request of this replay again, in its order; nothing was scored";

/** Reads the recordings from their JSON text; throws a `TranscriptReplayError`. */
export function parseTranscriptRecordings(text: string): TranscriptRecordings {
  try {
    return recordingsSchema.parse(JSON.parse(text));
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof z.ZodError)) throw error;
    throw new TranscriptReplayError("the recordings are not valid", FORMAT_FIX);
  }
}

/** Whether a replay of `recordings` may measure a provider: recorded from one, and approved. */
export function approvedRecordings({ origin, approval }: TranscriptRecordings): boolean {
  return origin === "recorded" && approval !== undefined;
}

/** Hands out the recordings one by one, each only for the request it was made for. */
class Tape {
  readonly #recordings: TranscriptRecordings;
  readonly #sha256: Sha256;
  #next = 0;

  constructor(recordings: TranscriptRecordings, sha256: Sha256) {
    this.#recordings = recordings;
    this.#sha256 = sha256;
  }

  /** The recorded outcome of `step`; undefined when production would not have sent it. */
  answer(
    stage: "screen" | "class",
    turn: string,
    step: TranscriptStep,
  ): DecisionResult | { skipped: string } | undefined {
    if ("skipped" in step) return undefined;
    const { requestModel, model, recordings } = this.#recordings;
    const at = this.#next++;
    const refuse = (problem: string) =>
      new TranscriptReplayError(`recording ${String(at + 1)} ${problem}`, RECORD_FIX);
    const recording = recordings[at];
    if (recording === undefined) throw refuse("is missing");
    if (recording.stage !== stage) throw refuse("is of the other step");
    if (recording.turn !== turn) throw refuse("is of another turn");
    const request = decisionRequestSchema.parse({ model: requestModel, ...step.request });
    if (recording.request !== `sha256:${this.#sha256(JSON.stringify(request))}`) {
      throw refuse("was made for another request");
    }
    if ("unavailable" in recording) return { skipped: recording.unavailable };
    const result = parseDecisionResponse(request, recording.reply);
    if (result === undefined) throw refuse("holds no answer to its request");
    if (result.model !== model) throw refuse("names another answering model");
    return result;
  }

  end(): void {
    const extra = this.#recordings.recordings.length - this.#next;
    if (extra > 0) {
      throw new TranscriptReplayError(`${String(extra)} surplus recording(s)`, RECORD_FIX);
    }
  }
}

/** What production would have shown for one turn, without any label. */
interface Prediction {
  readonly turn: string;
  readonly verdict: "yes" | "no" | "unsure" | "unavailable";
  /** Of a yes only. */
  readonly proposal: TranscriptProposal | null;
  /** The classes the class step could choose from. */
  readonly offered: readonly string[];
}

function predict(
  candidates: readonly TranscriptCandidate[],
  queued: readonly Correction[],
  model: string,
  tape: Tape,
): Prediction[] {
  return transcriptScreens(candidates, { queued, model }).map((screen) => {
    const { source: turn, window } = screen.candidate;
    const outcome = readTranscriptScreen(screen, tape.answer("screen", turn, screen.step));
    if (outcome.verdict !== "yes") {
      return { turn, verdict: outcome.verdict, proposal: null, offered: [] };
    }
    const { signal } = outcome;
    const advice = readTranscriptClass(signal, tape.answer("class", turn, signal.step));
    const offered = correctionShortlist(window.human, queued).map((option) => option.class);
    return { turn, verdict: "yes", proposal: transcriptProposal(advice), offered };
  });
}

/** How many turns of one population got each screening outcome. */
export interface TranscriptVerdicts {
  readonly turns: number;
  readonly yes: number;
  readonly no: number;
  readonly unsure: number;
  readonly unavailable: number;
}

/** Counts only: no text, class, source, session or model. */
export interface TranscriptScore {
  readonly sessions: number;
  /** Queue rows about none of these sessions. */
  readonly unmatched: number;
  /** By what is known about the turn; only `correction` and `not-correction` are ground truth. */
  readonly screening: Readonly<Record<TranscriptStanding, TranscriptVerdicts>>;
  /** The class step on the confirmed corrections screening answered yes to (`eligible`). */
  readonly classes: {
    readonly eligible: number;
    readonly exact: number;
    readonly wrong: number;
    readonly abstained: number;
    readonly unavailable: number;
    /** Of the eligible ones, whatever their outcome: the confirmed class was no option. */
    readonly notOffered: number;
  };
}

function classOutcome(proposal: TranscriptProposal | null, expected: string | null) {
  if (proposal === null || proposal.advice === "unavailable") return "unavailable";
  if (proposal.advice === "none") return "abstained";
  return proposal.class === expected ? "exact" : "wrong";
}

function scored(
  predictions: readonly Prediction[],
  { turns, unmatched }: TranscriptLabelJoin,
  sessions: number,
): TranscriptScore {
  const none = () => ({ turns: 0, yes: 0, no: 0, unsure: 0, unavailable: 0 });
  const screening = Object.fromEntries(
    TRANSCRIPT_STANDINGS.map((standing) => [standing, none()]),
  ) as Record<TranscriptStanding, ReturnType<typeof none>>;
  const classes = { eligible: 0, exact: 0, wrong: 0, abstained: 0, unavailable: 0, notOffered: 0 };
  for (const { turn, verdict, proposal, offered } of predictions) {
    const { standing, expected } = turns.get(turn) ?? { standing: "absent", expected: null };
    screening[standing].turns += 1;
    screening[standing][verdict] += 1;
    if (standing !== "correction" || verdict !== "yes") continue;
    classes.eligible += 1;
    classes[classOutcome(proposal, expected)] += 1;
    if (expected === null || !offered.includes(expected)) classes.notOffered += 1;
  }
  return { sessions, unmatched, screening, classes };
}

/** What one replay counted, and whether it measures a provider. */
export interface TranscriptReplayResult {
  /** Approved recordings of a model and at least one confirmed label; else a control. */
  readonly measured: boolean;
  /** What a measurement still needs. */
  readonly missing: readonly string[];
  readonly score: TranscriptScore;
}

/**
 * Replays the production screening and class steps of `sessions`, in order, and counts the
 * outcomes per kind of label. Throws a `TranscriptReplayError` without any score when a label
 * contradicts another, or a recording is missing, surplus, out of order, of another request, turn,
 * step or model, or no answer to its request.
 */
export function replayTranscriptScreening(
  sessions: readonly (readonly TranscriptCandidate[])[],
  labels: TranscriptLabels,
  recordings: TranscriptRecordings,
  sha256: Sha256,
): TranscriptReplayResult {
  const join = joinTranscriptLabels(labels, sessions);
  const tape = new Tape(recordings, sha256);
  const predictions = sessions.flatMap((candidates) =>
    predict(candidates, join.queued, recordings.requestModel, tape),
  );
  tape.end();
  const score = scored(predictions, join, sessions.length);
  const labelled = score.screening.correction.turns + score.screening["not-correction"].turns;
  const missing = [
    ...(approvedRecordings(recordings) ? [] : ["approved recordings of a model"]),
    ...(labelled > 0 ? [] : ["reviewed labels"]),
  ];
  return { measured: missing.length === 0, missing, score };
}

/** `<name>=<n>/<of>` for each count but the total. */
function shares(counts: Readonly<Record<string, number>>, of: number, names: readonly string[]) {
  return names.map((name) => `${name}=${String(counts[name] ?? 0)}/${String(of)}`).join(" ");
}

const VERDICTS = ["yes", "unsure", "no", "unavailable"];

/**
 * The aggregate as lines: counts with their denominators, never a percentage or a rate of an
 * empty population. The first line says whether anything was measured.
 */
export function transcriptReplayReport({
  measured,
  missing,
  score: { sessions, unmatched, screening, classes },
}: TranscriptReplayResult): string[] {
  const { correction, "not-correction": negative, ...unlabelled } = screening;
  const others = Object.entries(unlabelled).map(
    ([standing, counts]) =>
      `${standing}: ${String(counts.turns)} turn(s), ${VERDICTS.map((name) => `${name}=${String(counts[name as keyof TranscriptVerdicts])}`).join(" ")}; no label, not scored`,
  );
  return [
    measured
      ? "transcript replay: measured on these labelled turns only, not a rate of other sessions"
      : `transcript replay: not measured; missing: ${missing.join(", ")}`,
    `sessions=${String(sessions)} queue rows about no turn=${String(unmatched)}`,
    correction.turns === 0
      ? "corrections: not measured (no confirmed correction)"
      : `corrections: ${shares({ ...correction }, correction.turns, VERDICTS)}`,
    negative.turns === 0
      ? "not corrections: not measured (no reviewed negative)"
      : `not corrections: false-positives=${String(negative.yes)}/${String(negative.turns)} ${shares({ ...negative }, negative.turns, VERDICTS.slice(1))}`,
    classes.eligible === 0
      ? "classes: not measured (no confirmed correction answered yes)"
      : `classes: ${shares({ ...classes }, classes.eligible, ["exact", "wrong", "abstained", "unavailable"])} not-offered=${String(classes.notOffered)}/${String(classes.eligible)}`,
    ...others,
  ];
}
