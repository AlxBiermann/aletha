import { createHash } from "node:crypto";
import {
  PolicyError,
  effectiveLevel,
  evaluateLevels,
  levelJson,
  levelTable,
  levelText,
  parsePolicy,
  repoSignals,
  signalPaths,
  withRequiredChecks,
} from "@aletha/core";
import type {
  DemotionResult,
  EffectiveLevel,
  LevelEvaluation,
  LevelPolicy,
  SummaryRow,
} from "@aletha/core";
import {
  MetricsFailure,
  TREE_TEXT_BOUNDS,
  readSummary,
  readTreeFiles,
  readTreeTexts,
} from "../metrics/index.ts";

/** The output formats of `aletha level`. */
export const LEVEL_FORMATS = ["text", "json"] as const;

export interface LevelOptions {
  readonly ref: string;
  readonly until?: string;
  /** `--window`; the command's default is the level table's `windowDays`. */
  readonly window: string;
  /** `--min-sample`; the command's default is the level table's `minSample`. */
  readonly minSample: string;
  readonly github?: string;
  readonly format: (typeof LEVEL_FORMATS)[number];
}

/** The sha256 of a text as UTF-8: for a file that is valid UTF-8, the hash of its bytes. */
function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

type TreeFiles = ReturnType<typeof readTreeFiles>;

/** The policy file of a commit's tree, as `files` lists it. */
const POLICY = ".aletha/policy.json";

/**
 * The policy among `files`, the tree of the judged commit: `null` without one, and why it cannot be
 * used when it is no JSON, breaks the schema or is above the size bound. Never the working
 * directory's: a confirmation counts once it is merged.
 */
function policyIn(files: TreeFiles, cwd: string): LevelPolicy {
  if (!files.some(({ path }) => path === POLICY)) return null;
  const text = readTreeTexts(files, [POLICY], cwd, TREE_TEXT_BOUNDS)[POLICY];
  if (text === undefined) return { unreadable: "its text was not read" };
  try {
    return parsePolicy(JSON.parse(text));
  } catch (error) {
    if (error instanceof SyntaxError) return { unreadable: "it is not JSON" };
    if (error instanceof PolicyError) return { unreadable: error.issues[0] ?? "it is invalid" };
    throw error;
  }
}

type Summary = ReturnType<typeof readSummary>;

/** What the command and the cockpit show: the levels of a row, and the one in force on its day. */
interface Judgement {
  readonly evaluation: LevelEvaluation;
  readonly effective: EffectiveLevel;
}

/**
 * How to judge a row of `summary`: its levels by the tree of the commit the summary was read from
 * and by its snapshot, and the level in force on a day by that tree's policy. The signals' paths
 * come from the commit's listing and the texts from its blobs; the working directory is never read.
 */
function judgeOf({ sha, spec, snapshot }: Summary, cwd: string) {
  const builtIn = levelTable();
  const table = { ...builtIn, minSample: Math.max(builtIn.minSample, spec.minSample) };
  const files = readTreeFiles(sha, cwd);
  const paths = files.map((file) => file.path);
  const texts = readTreeTexts(files, signalPaths(paths), cwd, TREE_TEXT_BOUNDS);
  const required = snapshot === null ? null : snapshot.requiredChecks;
  const signals = withRequiredChecks(repoSignals({ paths, texts }, sha256), required);
  const policy = policyIn(files, cwd);
  return (row: SummaryRow, on = row.date): Judgement => {
    const evaluation = evaluateLevels(table, row, signals);
    return { evaluation, effective: effectiveLevel({ evaluation, policy, on }) };
  };
}

/** `judgeOf` for one row on its own day. */
export function judge(summary: Summary, row: SummaryRow, cwd: string): Judgement {
  return judgeOf(summary, cwd)(row);
}

/** What an automation asks before it acts: see `levelNow`. */
interface NowOptions {
  /** The commit of the default branch to judge. */
  readonly ref: string;
  /** The snapshot file of `metrics fetch`. */
  readonly github: string;
  /** The last day the snapshot holds completely, at most `today`. */
  readonly measured: string;
  readonly today: string;
}

/** The level in force today, the evaluation of the measured day, and each demotion rule judged. */
export interface LevelNow extends Judgement {
  /** The rule on the measured day, and on today, whose reverts count at once. */
  readonly demotions: readonly DemotionResult[];
  /** Today's row. */
  readonly today: SummaryRow;
}

/**
 * The level in force on the day `today` for a command that acts on it, with the table's window and
 * sample. The numbers are those of `measured`, because CI runs of a day still going on are
 * incomplete; a confirmation, an override and its end count on `today`. Reverts are read from git, so
 * the demotion rule is judged on `today` too. Throws the reader's `MetricsFailure`.
 */
export function levelNow({ ref, github, measured, today }: NowOptions, cwd: string): LevelNow {
  const { windowDays, minSample } = levelTable();
  const days = (Date.parse(today) - Date.parse(measured)) / 86_400_000 + 1;
  const input = {
    until: today,
    window: String(windowDays),
    days: String(days),
    minSample: String(minSample),
  };
  const summary = readSummary(ref, input, cwd, github);
  const [first, last] = [summary.rows[0], summary.rows.at(-1)];
  if (first === undefined || last === undefined) throw new Error("level: the summary has no row");
  const judged = judgeOf(summary, cwd);
  const { evaluation, effective } = judged(first, today);
  const demotions = [evaluation.demotion, judged(last).evaluation.demotion];
  return { evaluation, effective, demotions, today: last };
}

/** The output of a judgement in `format`; text starts with the snapshot's line, when given. */
function render(
  { evaluation, effective }: Judgement,
  row: SummaryRow,
  snapshot: string | null,
  format: LevelOptions["format"],
): string {
  if (format === "json") return levelJson(evaluation, row, effective, snapshot);
  const text = `${levelText(evaluation, row, effective)}\n`;
  return snapshot === null ? text : `${snapshot}\n\n${text}`;
}

/**
 * `aletha level`: judges the row of `--until` that `aletha metrics summary` computes for the same
 * options, and the repository signals of the tree of the commit `--ref` names, against the level
 * table and prints every level's criteria with status and measured value, the reached level, the
 * level in force by the policy of that tree with a proposal to confirm a higher one, the demotion
 * rule and what each signal does not show, as text or as the JSON of `levelJson`; with
 * `--github` the snapshot's line comes first and the checks it says the default branch requires
 * decide `gate-workflows`. `--min-sample` above the table's `minSample` raises the smallest sample a rate is judged
 * from; a lower one changes the row's rates only, never the table's rule. Displays only: exit 0
 * whatever the levels say. A refusal of the reader goes to stderr unchanged (its lines start with
 * `metrics summary:` and name the shared option), exit 1. Read-only and offline. Returns the exit
 * code.
 */
export function runLevel(options: LevelOptions, cwd = process.cwd()): number {
  const input = {
    // The default `--until`: today in UTC.
    until: options.until ?? new Date().toISOString().slice(0, 10),
    window: options.window,
    days: "1",
    minSample: options.minSample,
  };
  try {
    const summary = readSummary(options.ref, input, cwd, options.github ?? null);
    const row = summary.rows[0];
    if (row === undefined) throw new Error("level: the summary of one day has no row");
    const judgement = judge(summary, row, cwd);
    process.stdout.write(render(judgement, row, summary.snapshot?.line ?? null, options.format));
    return 0;
  } catch (error) {
    if (!(error instanceof MetricsFailure)) throw error;
    for (const line of error.lines) console.error(line);
    return 1;
  }
}
