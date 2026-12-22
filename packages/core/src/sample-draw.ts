import { z } from "zod";
import { isIsoDate } from "./correction.ts";
import { commitSha, issueLines } from "./github-snapshot.ts";
import type { SnapshotPull } from "./github-snapshot.ts";
import { pullOfChange } from "./metrics-ci.ts";
import { addDays } from "./metrics-summary.ts";
import type { ChangeRow } from "./metrics.ts";

// K-3's sample after the merge: which merged changes a person looks at again, and what came of it
// (`.aletha/samples.jsonl`). Pure. The draw is a function of the day, the history before that day
// and what was reviewed before it, so running it again gives the same list and nobody can pick.
// docs/architecture/cockpit-pages.md, "Post-merge sample".

/** The record of the reviewed samples, repo-relative; append-only, one JSON object per line. */
export const SAMPLES_PATH = ".aletha/samples.jsonl";

export const SAMPLE_OUTCOMES = ["ok", "finding"] as const;

const isoDate = z.string().refine(isIsoDate, "must be a YYYY-MM-DD date");

const sampleSchema = z
  .strictObject({
    schema: z.literal(1),
    /** The merged commit, full SHA. */
    commit: commitSha,
    /** The day of the draw it was in. */
    drawn: isoDate,
    /** The day the outcome was recorded. */
    reviewed: isoDate,
    outcome: z.enum(SAMPLE_OUTCOMES),
  })
  .refine(({ drawn, reviewed }) => drawn <= reviewed, {
    path: ["reviewed"],
    message: "must not be before `drawn`",
  });

/** One reviewed sample: a line of `.aletha/samples.jsonl`. */
export type SampleRecord = z.infer<typeof sampleSchema>;

/** Invalid record file; `issues` holds one `line <n>: …` line per problem. */
export class SampleError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "SampleError";
    this.issues = issues;
  }
}

/** One line of the file, or its problems without their line number. */
function parsedLine(raw: string): SampleRecord | readonly string[] {
  let input: unknown;
  try {
    input = JSON.parse(raw);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return ["is not JSON"];
  }
  const result = sampleSchema.safeParse(input);
  return result.success ? result.data : issueLines(result.error.issues);
}

/**
 * The records of the file's `text` in its order; throws a `SampleError` naming each invalid line
 * and each second record of a commit: an outcome stands once it is written.
 */
export function parseSamples(text: string): SampleRecord[] {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  const records: SampleRecord[] = [];
  const issues: string[] = [];
  lines.forEach((raw, index) => {
    const at = `line ${String(index + 1)}`;
    const parsed = parsedLine(raw);
    if (!("commit" in parsed)) {
      issues.push(...parsed.map((issue) => `${at}: ${issue}`));
      return;
    }
    if (records.some(({ commit }) => commit === parsed.commit)) {
      issues.push(`${at}: commit: a second outcome for ${parsed.commit}`);
    }
    records.push(parsed);
  });
  if (issues.length > 0) throw new SampleError(issues);
  return records;
}

/** `record` as a line of the file, keys in schema order. */
export function serializeSample({ commit, drawn, reviewed, outcome }: SampleRecord): string {
  return `${JSON.stringify({ schema: 1, commit, drawn, reviewed, outcome })}\n`;
}

/** What the draw reads of a merged change. */
export interface MergedChange {
  /** Full SHA of the commit on the main line. */
  readonly commit: string;
  /** ISO 8601 in UTC. */
  readonly mergedAt: string;
}

export interface DrawInput<C extends MergedChange> {
  readonly changes: readonly C[];
  /** Whether a person approved the change before it was merged; null when nobody can tell. */
  readonly approved: (change: C) => boolean | null;
  readonly samples: readonly SampleRecord[];
  /** The day of the draw, `YYYY-MM-DD` in UTC. */
  readonly on: string;
  /** Whole days before `on` whose merges are eligible, at least 1. */
  readonly window: number;
  /** Hex sha256 of a text; injected so that core needs no builtin. */
  readonly sha256: (text: string) => string;
}

export interface Draw<C> {
  /** Every eligible change in the order drawn. */
  readonly order: readonly C[];
  /** Changes of the window left out because nobody can tell whether a person approved them. */
  readonly unknown: readonly C[];
}

/**
 * Whether a person who may write approved the merged head of `row` before its merge, by the pull
 * requests of a `metrics fetch` snapshot; an approval on the evidence counts as one. An approval by
 * anyone else or of an older head does not: a second account of the author could give it. A direct
 * push has no approval. Null when the snapshot lacks the change's pull request, was written before
 * approvals were fetched, or does not say this of an approval that would decide.
 */
export function approvedBefore(row: ChangeRow, pulls: readonly SnapshotPull[]): boolean | null {
  const pull = pullOfChange(pulls, row);
  if (pull === null) return row.pr === null ? false : null;
  if (pull.review === undefined) return null;
  const merged = Date.parse(pull.mergedAt);
  const answers = pull.review.approvals
    .filter(({ submittedAt }) => Date.parse(submittedAt) <= merged)
    .map(({ mayWrite, onMergedHead }) => {
      if (mayWrite === false || onMergedHead === false) return false;
      return mayWrite === undefined || onMergedHead === undefined ? null : true;
    });
  if (answers.includes(true)) return true;
  return answers.includes(null) ? null : false;
}

/** The first and the last day whose merges the draw of `on` holds. */
export function drawWindow(on: string, window: number): { first: string; last: string } {
  return { first: addDays(on, -window), last: addDays(on, -1) };
}

/**
 * The draw of the day `on`: the changes merged in the `window` whole days before it that no person
 * approved and nobody had reviewed before that day, ordered by the sha256 of `<on>:<commit>`. Days
 * are whole and past, and only outcomes from before `on` count, so neither a merge nor an outcome
 * of the same day changes the list. The hash gives every change the same chance.
 */
export function drawSample<C extends MergedChange>(input: DrawInput<C>): Draw<C> {
  const { changes, approved, samples, on, window, sha256 } = input;
  const { first, last } = drawWindow(on, window);
  const done = new Set(samples.filter(({ reviewed }) => reviewed < on).map(({ commit }) => commit));
  const inWindow = changes.filter(({ commit, mergedAt }) => {
    const day = mergedAt.slice(0, 10);
    return first <= day && day <= last && !done.has(commit);
  });
  const keyed = inWindow
    .filter((change) => approved(change) === false)
    .map((change) => ({ change, key: sha256(`${on}:${change.commit}`) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return {
    order: keyed.map(({ change }) => change),
    unknown: inWindow.filter((change) => approved(change) === null),
  };
}

/** How the sample stands on one day. */
export interface SampleStatus {
  /** Reviewed ones and those of the day's sample that are open. */
  readonly drawn: number;
  readonly reviewed: number;
  readonly open: number;
  readonly findings: number;
  /** Findings over reviewed, a fraction; null while nothing is reviewed. */
  readonly findingShare: number | null;
}

/** The status from every record and the `sample` of the day. */
export function sampleStatus(
  samples: readonly SampleRecord[],
  sample: readonly MergedChange[],
): SampleStatus {
  const reviewed = samples.length;
  const open = openSamples(samples, sample).length;
  const findings = samples.filter(({ outcome }) => outcome === "finding").length;
  const findingShare = reviewed === 0 ? null : findings / reviewed;
  return { drawn: reviewed + open, reviewed, open, findings, findingShare };
}

/** The changes of `sample` without an outcome. */
export function openSamples<C extends MergedChange>(
  samples: readonly SampleRecord[],
  sample: readonly C[],
): C[] {
  return sample.filter(({ commit }) => !samples.some((record) => record.commit === commit));
}
