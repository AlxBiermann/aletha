// Transcript advice (L-4, #1147): the pure decision steps for the validated candidates of one
// normalized session (#1145). Per new human turn one private `noul` asks whether the human
// corrects the agent's work, seeing only that turn's text and the agent text right before it.
// Only a clear yes yields a queue row, always `unclassified`, and then the guarded class
// suggestion of #1104 for the human text alone against the queue as read before the run: advice
// to show next to the row, never its class. Every request is bounded on the wire, model included.
// Pure: no client, transport, policy lookup, queue IO or session reading here; the caller sends
// each request through `decide` and hands back what it returned for that request.
import {
  buildCorrectionSuggestion,
  readCorrectionSuggestion,
  type CorrectionSuggestion,
} from "./correction-suggest.ts";
import type { TranscriptCandidate } from "./correction-transcript.ts";
import { newCorrections, parseCorrection, UNCLASSIFIED, type Correction } from "./correction.ts";
import {
  decisionRequestSchema,
  readNoul,
  type DecisionRequest,
  type DecisionResult,
} from "./decision.ts";

/**
 * The most UTF-8 bytes of a complete request on the wire, `JSON.stringify` of the model, state and
 * questions together, escapes included: a conservative byte budget, no claim about tokens. A larger
 * request is not sent, never cut, split or changed to fit.
 */
export const TRANSCRIPT_REQUEST_MAX_BYTES = 8_192;

/** The one question asked about each human turn, the instructions of its `noul`. */
export const TRANSCRIPT_QUESTION = "Does the human correct the agent's work in this message?";

/** The note of every row a clear yes yields: fixed, never a copy of the conversation. */
export const TRANSCRIPT_NOTE = "transcript: possible human correction; review locally";

/** The name of the one question on the wire; fixed, never derived from a text. */
const QUESTION_NAME = "correction";

const NO_CLASSES = "no classes";
const NO_AGREEMENT = "no agreement";

/** What a step hands the `decide` entry, which adds the model. */
export type TranscriptRequest = Omit<DecisionRequest, "model">;

interface Skip {
  readonly skipped: string;
}

/**
 * A request to send with its wire size, or why nothing is sent: `too large` over
 * `TRANSCRIPT_REQUEST_MAX_BYTES`, `no classes` when the queue has no class to suggest.
 */
export type TranscriptStep =
  | { readonly request: TranscriptRequest; readonly bytes: number }
  | { readonly skipped: "too large"; readonly bytes: number }
  | { readonly skipped: typeof NO_CLASSES };

/** One run's context, the same for every step: the queue as read before the run, the model. */
export interface TranscriptRun {
  readonly queued: readonly Correction[];
  readonly model: string;
}

/**
 * The screening step of one candidate. The candidate stays local and binds the answer; the run
 * it was built in binds the class step to the same pre-run queue and model.
 */
export interface TranscriptScreen {
  readonly candidate: TranscriptCandidate;
  readonly step: TranscriptStep;
  readonly run: TranscriptRun;
}

/** A clear yes: its row for the queue and the class step for the human text. */
export interface TranscriptSignal {
  readonly row: Correction;
  readonly step: TranscriptStep;
}

/** What one screen's answer says; only `yes` carries a signal. */
export type TranscriptScreenOutcome =
  | { readonly verdict: "no" | "unsure" }
  | { readonly verdict: "unavailable"; readonly reason: string }
  | { readonly verdict: "yes"; readonly signal: TranscriptSignal };

/**
 * A signal's row, unchanged, and the class proposed to show with it, or null and why: the step's
 * skip, `no agreement` (a veto, a low probability or a disagreement of both orders) or the skip
 * of the reply (`invalid response` among them).
 */
export type TranscriptClassAdvice =
  | { readonly row: Correction; readonly proposal: CorrectionSuggestion }
  | { readonly row: Correction; readonly proposal: null; readonly reason: string };

const encoder = new TextEncoder();

/** `request` as a step: its complete wire size with `model`, sent only within the bound. */
function bounded(model: string, request: TranscriptRequest): TranscriptStep {
  const wire = decisionRequestSchema.safeParse({ model, ...request });
  if (!wire.success) throw new TypeError("transcript advice needs a valid decision request");
  const bytes = encoder.encode(JSON.stringify(wire.data)).length;
  return bytes > TRANSCRIPT_REQUEST_MAX_BYTES
    ? { skipped: "too large", bytes }
    : { request, bytes };
}

/** The row a clear yes on `candidate` yields, in the queue's key order. */
function signalRow({ source, date }: TranscriptCandidate): Correction {
  return parseCorrection({ date, class: UNCLASSIFIED, source, note: TRANSCRIPT_NOTE, rule: null });
}

function screenRequest({ window }: TranscriptCandidate): TranscriptRequest {
  return {
    state: JSON.stringify({ human: window.human, agent: window.agent }),
    questions: { [QUESTION_NAME]: { type: "noul", instructions: TRANSCRIPT_QUESTION } },
  };
}

/**
 * One screening step per candidate whose source the queue does not hold under any class
 * (dismissed and reclassified rows too), in order; a source given twice is asked once, at its
 * first. Each request asks only `TRANSCRIPT_QUESTION`, and its state holds only the human text
 * and the agent text before it or null: no source, date, other turn or queue. Inputs are not
 * changed.
 */
export function transcriptScreens(
  candidates: readonly TranscriptCandidate[],
  run: TranscriptRun,
): TranscriptScreen[] {
  const { queued, model } = run;
  const byRow = new Map(candidates.map((candidate) => [signalRow(candidate), candidate] as const));
  return newCorrections(queued, [...byRow.keys()]).flatMap((row) => {
    const candidate = byRow.get(row);
    return candidate === undefined
      ? []
      : [{ candidate, step: bounded(model, screenRequest(candidate)), run }];
  });
}

/** The probability of the one screening answer, or why there is none. */
function screenAnswer(result: DecisionResult | Skip | undefined): number | Skip {
  if (result === undefined) return { skipped: "invalid response" };
  if ("skipped" in result) return result;
  const names = Object.keys(result.answers);
  const answer = result.answers[QUESTION_NAME];
  if (names.length !== 1 || answer?.type !== "noul") return { skipped: "invalid response" };
  return answer.noul;
}

/**
 * Reads what `decide` returned for `screen`'s request (undefined when the reply did not match
 * it). Only a probability strictly above 0.7 (`readNoul`) is a yes, and only a yes yields a
 * signal: the `unclassified` row with the candidate's source and date and `TRANSCRIPT_NOTE`, and
 * the class step that asks #1104's batch for the human text alone against the screen's pre-run
 * queue, bounded with its model. An unsent screen is unavailable, whatever `result` says.
 */
export function readTranscriptScreen(
  { candidate, step, run }: TranscriptScreen,
  result: DecisionResult | Skip | undefined,
): TranscriptScreenOutcome {
  if ("skipped" in step) return { verdict: "unavailable", reason: step.skipped };
  const answer = screenAnswer(result);
  if (typeof answer !== "number") return { verdict: "unavailable", reason: answer.skipped };
  const verdict = readNoul(answer);
  if (verdict !== "yes") return { verdict };
  const { queued, model } = run;
  const request = buildCorrectionSuggestion(candidate.window.human, queued);
  const classStep: TranscriptStep =
    request === undefined ? { skipped: NO_CLASSES } : bounded(model, request);
  return { verdict, signal: { row: signalRow(candidate), step: classStep } };
}

/**
 * Reads what `decide` returned for `signal`'s class step (undefined when the reply did not match
 * it) with `readCorrectionSuggestion`: a class both orders agree on, at the lower probability, is
 * a proposal to show. The row stays as it is in every case.
 */
export function readTranscriptClass(
  { row, step }: TranscriptSignal,
  result: DecisionResult | Skip | undefined,
): TranscriptClassAdvice {
  if ("skipped" in step) return { row, proposal: null, reason: step.skipped };
  const proposal = readCorrectionSuggestion(result);
  if (proposal === null) return { row, proposal: null, reason: NO_AGREEMENT };
  if ("skipped" in proposal) return { row, proposal: null, reason: proposal.skipped };
  return { row, proposal };
}

/** What may be shown next to a clear yes: advice, never the row's class. */
export type TranscriptProposal =
  /** Both orders agree on a class of the queue. */
  | ({ readonly advice: "class" } & CorrectionSuggestion)
  /** The model answered without agreement, or the queue has no class to offer. */
  | { readonly advice: "none" }
  /** No usable answer, and why. */
  | { readonly advice: "unavailable"; readonly reason: string };

/** `advice` as what may be shown: an abstention apart from an answer that never came. */
export function transcriptProposal(advice: TranscriptClassAdvice): TranscriptProposal {
  if (advice.proposal !== null) return { advice: "class", ...advice.proposal };
  const { reason } = advice;
  const abstained = reason === NO_AGREEMENT || reason === NO_CLASSES;
  return abstained ? { advice: "none" } : { advice: "unavailable", reason };
}
