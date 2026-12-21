// What the answers of one screening batch (L-1, #1131) may change (#1134): leave out a review
// start after a clear no, propose an untagged comment after a clear yes, nothing else. Both need
// bands calibrated on evidence. None qualifies yet (#1132), so `SCREENING_CALIBRATION` says so:
// whatever a model answers, every row stays and none is added. Setting bands is #1225.
// Pure: no request, policy, queue or output here. docs/architecture/correction-loop.md,
// "Screening bands".
import type { ScreeningBatch } from "./correction-screen-request.ts";
import type { Correction } from "./correction.ts";
import { readNoul, type DecisionResult } from "./decision.ts";

/** The two cutoffs, compared at full precision; a probability on a cutoff changes nothing. */
export interface ScreeningBands {
  /** A review start answered strictly below is a clear no. */
  readonly noBelow: number;
  /** An untagged comment answered strictly above is a clear yes. */
  readonly yesAbove: number;
}

/** Held-out counts of one source under its band, by labels given before any answer existed. */
export interface ScreeningPopulation {
  readonly corrections: number;
  readonly others: number;
  /** Labelled corrections the model answered with a clear no; must be 0. */
  readonly clearNoMisses: number;
  /** Items the band acts on: review starts left out, lines added. */
  readonly acted: number;
}

/** What bands rest on: approved answers of one model to labelled items of this repository. */
export interface ScreeningEvidence {
  readonly origin: "recorded" | "synthetic" | "proxy";
  /** Who approved the recordings for this use, and when. */
  readonly approval: string;
  /** The answering model and version; the bands hold for no other. */
  readonly model: string;
  readonly reviews: ScreeningPopulation;
  readonly lines: ScreeningPopulation;
}

/** Marks bands `calibrateScreening` accepted; not exported, so no literal elsewhere has it. */
const SUPPORTED = Symbol("supported by evidence");

export type ScreeningCalibration =
  | { readonly calibrated: false }
  | {
      readonly calibrated: true;
      readonly bands: ScreeningBands;
      readonly model: string;
      readonly [SUPPORTED]: true;
    };

/** The shipped state: no bands, since no qualified evidence exists (owner decision on #1134). */
export const SCREENING_CALIBRATION: ScreeningCalibration = { calibrated: false };

/** Why bands cannot be used. */
export class ScreeningBandError extends Error {
  constructor(problem: string) {
    super(`screening bands: ${problem}`);
    this.name = "ScreeningBandError";
  }
}

/** `latest` or `preview` as a part of an ID: the model behind it moves. */
const MOVING = /(?:^|[-_:.])(?:latest|preview)(?=$|[-_:.])/i;
/** A dotted number, or a number that is a part of its own: `1.0`, `v3`, `20261101`; not `7b`. */
const VERSION = /\d+\.\d+|(?:^|[-_:])v?\d+(?=$|[-_:])/i;

/** Whether the model ID `id` names one fixed version, as evidence about a model must. */
export function namesFixedModel(id: string): boolean {
  return VERSION.test(id) && !MOVING.test(id);
}

const isBand = (p: number): boolean => p > 0 && p < 1;

/** Why the counts of `name` support no band; `actable` is the most items its band can act on. */
function populationProblem(
  name: string,
  { corrections, others, clearNoMisses, acted }: ScreeningPopulation,
  actable: number,
): string | null {
  const counts = [corrections, others, clearNoMisses, acted];
  if (!counts.every((n) => Number.isSafeInteger(n) && n >= 0)) return `${name}: invalid counts`;
  if (corrections === 0) return `${name}: no labelled correction`;
  if (others === 0) return `${name}: no labelled non-correction`;
  if (clearNoMisses > corrections || acted > actable) return `${name}: counts above the population`;
  if (clearNoMisses > 0) return `${name}: ${String(clearNoMisses)} correction(s) answered no`;
  return acted === 0 ? `${name}: the band never acts` : null;
}

/** The first reason `bands` have no support in `evidence`; null when they have. */
function bandProblem(bands: ScreeningBands, evidence: ScreeningEvidence): string | null {
  if (!isBand(bands.noBelow) || !isBand(bands.yesAbove)) return "each must lie between 0 and 1";
  if (evidence.origin !== "recorded") return `${evidence.origin} answers are no evidence`;
  if (!/\S/.test(evidence.approval)) return "the recordings are not approved";
  if (!namesFixedModel(evidence.model)) return "the evidence names no fixed model version";
  const { reviews, lines } = evidence;
  return (
    // Without a miss, every review start left out is one of the others.
    populationProblem("reviews", reviews, reviews.others + reviews.clearNoMisses) ??
    populationProblem("lines", lines, lines.corrections + lines.others)
  );
}

/**
 * `bands` as a calibration for the model `evidence` measured. Throws a `ScreeningBandError` unless
 * the evidence is recorded, approved, of one fixed model version, and holds, for reviews and lines
 * each, counts that fit together, labelled corrections and others, no correction answered with a
 * clear no, and something the band acts on.
 */
export function calibrateScreening(
  bands: ScreeningBands,
  evidence: ScreeningEvidence,
): ScreeningCalibration {
  const problem = bandProblem(bands, evidence);
  if (problem !== null) throw new ScreeningBandError(problem);
  return { calibrated: true, bands, model: evidence.model, [SUPPORTED]: true };
}

/** One answer acted on: which question, about which source, with which probability. */
export interface ScreeningAct {
  readonly question: string;
  readonly source: string;
  readonly probability: number;
}

/** What one batch changes; every row it does not name stays as collected. */
export interface ScreeningAdvice {
  /** Review starts with a clear no, in question order: not queued by this run. */
  readonly omissions: readonly ScreeningAct[];
  /** Untagged comments with a clear yes, in question order, each as its proposed row. */
  readonly additions: readonly (ScreeningAct & { readonly row: Correction })[];
}

const NOTHING: ScreeningAdvice = { omissions: [], additions: [] };

/** The probability of each question of `batch`; null unless the reply answers exactly those. */
function probabilities(
  { bindings }: ScreeningBatch,
  { answers }: DecisionResult,
): Map<string, number> | null {
  const found = new Map<string, number>();
  for (const [name, answer] of Object.entries(answers)) {
    if (!bindings.has(name) || answer.type !== "noul") return null;
    found.set(name, answer.noul);
  }
  return found.size === bindings.size ? found : null;
}

/**
 * Reads what `decide` returned for `batch`, matched by question name: only a whole reply of the
 * calibrated model counts, and a skip, a missing, extra or differently typed answer or another
 * model changes nothing for the whole batch. A review start strictly below `noBelow` is an
 * omission, an untagged comment strictly above `yesAbove` an addition; every other answer changes
 * nothing. Sources and rows are the batch's own, never the reply's. Without a calibration (the
 * default) nothing is ever omitted or added.
 */
export function readScreeningBatch(
  batch: ScreeningBatch,
  result: DecisionResult | { readonly skipped: string } | undefined,
  calibration: ScreeningCalibration = SCREENING_CALIBRATION,
): ScreeningAdvice {
  if (!calibration.calibrated || result === undefined || "skipped" in result) return NOTHING;
  const answers = result.model === calibration.model ? probabilities(batch, result) : null;
  return answers === null ? NOTHING : applied(batch, answers, calibration.bands);
}

/** What the probabilities `answers` of a whole reply change under `bands`. */
function applied(
  batch: ScreeningBatch,
  answers: ReadonlyMap<string, number>,
  { noBelow, yesAbove }: ScreeningBands,
): ScreeningAdvice {
  const omissions: ScreeningAct[] = [];
  const additions: (ScreeningAct & { row: Correction })[] = [];
  for (const [question, binding] of batch.bindings) {
    const probability = answers.get(question) ?? NaN;
    const act = { question, source: binding.source, probability };
    if (binding.kind === "review") {
      if (readNoul(probability, noBelow, 1) === "no") omissions.push(act);
    } else if (readNoul(probability, 0, yesAbove) === "yes") {
      additions.push({ ...act, row: binding.addition });
    }
  }
  return { omissions, additions };
}
