import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import {
  GITHUB_SNAPSHOT_PATH,
  SAMPLES_PATH,
  SampleError,
  approvedBefore,
  ciGap,
  drawSample,
  drawWindow,
  openSamples,
  orderPostMergeSample,
  parseSamples,
  sampleStatus,
  serializeSample,
} from "@aletha/core";
import type { ChangeRow, SampleRecord, SampleView } from "@aletha/core";
import { workTreeTop } from "../local/index.ts";
import { MetricsFailure, readChanges, readSnapshot } from "../metrics/index.ts";
import { CockpitFailure, cockpitContext, dayOf, guarded } from "./repository.ts";
import type { CockpitContext } from "./repository.ts";

const COMMAND = "cockpit sample";
export const DEFAULT_SAMPLE_SIZE = "3";
export const DEFAULT_SAMPLE_WINDOW = "7";
const MAX_SIZE = 1000;
const MAX_WINDOW = 3660;

/** The options that decide the day's draw: `record` must name the ones the sample was drawn with. */
export interface DrawOptions {
  readonly on?: string;
  readonly size: string;
  readonly window: string;
  readonly github?: string;
  readonly ref: string;
}

export interface SampleOptions extends DrawOptions {
  readonly status?: boolean;
}

export interface RecordOptions extends DrawOptions {
  readonly outcome: SampleRecord["outcome"];
  readonly note?: string;
}

const refuse = (...lines: string[]): never => {
  throw new CockpitFailure(lines.map((line, i) => (i === 0 ? `${COMMAND}: ${line}` : line)));
};

function wholeNumber(option: string, value: string, max: number): number {
  const number = /^\d{1,6}$/.test(value) ? Number(value) : 0;
  if (number >= 1 && number <= max) return number;
  return refuse(`${option} must be a whole number from 1 to ${String(max)}, got "${value}"`);
}

/** The records of `.aletha/samples.jsonl` under `root` and the file's text; none without a file. */
function readRecords(root: string): { text: string; records: SampleRecord[] } {
  const path = join(root, SAMPLES_PATH);
  if (!existsSync(path)) return { text: "", records: [] };
  const text = readFileSync(path, "utf8");
  try {
    return { text, records: parseSamples(text) };
  } catch (error) {
    if (!(error instanceof SampleError)) throw error;
    return refuse(
      `${SAMPLES_PATH} is invalid; nothing drawn or written:`,
      ...error.issues.map((issue) => `  ${issue}`),
      "fix: correct each named line; an outcome is never recorded twice",
    );
  }
}

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** `--github`, or the default file at the repository `root`, as seen from `cwd`. */
const snapshotFile = ({ github }: DrawOptions, root: string, cwd: string) =>
  github ?? relative(cwd, join(root, GITHUB_SNAPSHOT_PATH));

/** One day's draw: its days, its sample, how many changes were eligible, and the records. */
interface DaySample {
  readonly root: string;
  /** `<owner>/<name>` of the snapshot. */
  readonly repo: string;
  readonly on: string;
  readonly days: { readonly first: string; readonly last: string };
  readonly sample: readonly ChangeRow[];
  readonly eligible: number;
  /** Changes nobody can tell the approval of. */
  readonly unknown: number;
  readonly records: readonly SampleRecord[];
  readonly text: string;
}

/**
 * Draws the sample of the day `on` from the first-parent history of `ref` and the approvals of a
 * `metrics fetch` snapshot. Refuses a snapshot that does not cover the days of the draw: a change
 * without a known approval would look like one nobody approved.
 */
function daySample(options: DrawOptions, on: string, cwd: string): DaySample {
  const size = wholeNumber("--size", options.size, MAX_SIZE);
  const window = wholeNumber("--window", options.window, MAX_WINDOW);
  const root = workTreeTop(cwd);
  const { text, records } = readRecords(root);
  const github = snapshotFile(options, root, cwd);
  const { repo, ci } = readSnapshot(COMMAND, github, cwd);
  const days = drawWindow(on, window);
  const gap = ciGap(ci, days.first, on);
  if (gap !== null) {
    refuse(
      `the draw of ${on} needs the approvals of ${days.first} to ${days.last}, and ${gap}`,
      `fix: aletha metrics fetch --since ${days.first}`,
    );
  }
  const { order, unknown } = drawSample({
    changes: readChanges(options.ref, cwd).rows,
    approved: (row) => approvedBefore(row, ci.pulls),
    samples: records,
    on,
    window,
    sha256,
  });
  const { sample } = orderPostMergeSample({ draw: order, size, bundles: [], audits: [] });
  const counts = { eligible: order.length, unknown: unknown.length };
  return { root, repo, on, days, sample, ...counts, records, text };
}

/** The options `record` needs to draw the same sample again, as typed; none for the defaults. */
function repeated({ size, window, github, ref }: DrawOptions): string {
  const parts = [
    size === DEFAULT_SAMPLE_SIZE ? "" : ` --size ${size}`,
    window === DEFAULT_SAMPLE_WINDOW ? "" : ` --window ${window}`,
    github === undefined ? "" : ` --github ${shellWord(github)}`,
    ref === "main" ? "" : ` --ref ${shellWord(ref)}`,
  ];
  return parts.join("");
}

/** `text` as one shell word. */
function shellWord(text: string): string {
  return /^[\w./-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`;
}

const pullText = ({ pr }: ChangeRow) => (pr === null ? "no pull request" : `#${String(pr)}`);

/** The text of the day's sample: its days, one line per change, and how to record an outcome. */
function sampleLines(day: DaySample, options: DrawOptions): string[] {
  const { on, days, sample, eligible, unknown, records } = day;
  const lines = sample.map((row) => {
    const done = records.find(({ commit }) => commit === row.commit);
    const state = done === undefined ? "open" : `reviewed ${done.reviewed}: ${done.outcome}`;
    return `${row.commit} ${pullText(row)} merged ${row.mergedAt.slice(0, 10)} ${state}`;
  });
  const left =
    unknown === 0
      ? []
      : [
          `${String(unknown)} left out: the snapshot does not say whether their approvals count; fix: aletha metrics fetch --since ${days.first}`,
        ];
  const next = `record one: aletha cockpit sample record <commit> --on ${on}${repeated(options)} --outcome ok|finding [--note "<sentence>"]`;
  return [
    `sample of ${on}: ${String(sample.length)} of ${String(eligible)} changes merged ${days.first} to ${days.last} without an approval that counts`,
    ...lines,
    ...left,
    ...(sample.length === 0 ? [] : [next]),
  ];
}

function statusLine({ records, sample }: DaySample): string {
  const { drawn, reviewed, open, findings, findingShare } = sampleStatus(records, sample);
  const share =
    findingShare === null
      ? "no finding share yet"
      : `${String(findings)} of ${String(reviewed)} with a finding (${findingShare.toFixed(4)})`;
  return `samples: ${String(drawn)} drawn, ${String(reviewed)} reviewed, ${String(open)} open; ${share}`;
}

/** `aletha cockpit sample [--status]`: prints the day's sample or its status; writes nothing. */
export function runSample(options: SampleOptions, context: CockpitContext = cockpitContext()) {
  return guarded(context, () => {
    const day = daySample(options, dayOf(COMMAND, options.on, context), context.cwd);
    const lines = options.status === true ? [statusLine(day)] : sampleLines(day, options);
    for (const line of lines) context.log(line);
  });
}

/** The change of the day's sample `commit` names, in full or by its first 7 or more digits. */
function drawnChange({ sample, on }: DaySample, commit: string): ChangeRow {
  const named = /^[0-9a-f]{7,40}$/.test(commit)
    ? sample.filter((row) => row.commit.startsWith(commit))
    : [];
  const [row] = named;
  if (row !== undefined && named.length === 1) return row;
  return refuse(
    `"${commit}" is not in the sample of ${on}; nothing written`,
    `fix: name a commit \`aletha cockpit sample --on ${on}\` prints, with the same options`,
  );
}

/** The line that queues the finding as a correction, with the merged commit as its source. */
function correctionLine(repo: string, commit: string, note: string): string {
  const source = `https://github.com/${repo}/commit/${commit}`;
  return `aletha correct add --class unclassified --source ${shellWord(source)} --note ${shellWord(note)}`;
}

/** `aletha cockpit sample record <commit>`: appends the outcome of a drawn change, once. */
export function runRecord(
  commit: string,
  options: RecordOptions,
  context: CockpitContext = cockpitContext(),
) {
  return guarded(context, () => {
    const note = options.note?.trim() ?? "";
    if (options.outcome === "finding" && (note === "" || /[\r\n]/.test(note))) {
      refuse('a finding needs --note "<sentence>", on one line; nothing written');
    }
    const day = daySample(options, dayOf(COMMAND, options.on, context), context.cwd);
    const row = drawnChange(day, commit);
    const earlier = day.records.find((record) => record.commit === row.commit);
    if (earlier !== undefined) {
      refuse(
        `${row.commit} was reviewed on ${earlier.reviewed}: ${earlier.outcome}; nothing written`,
      );
    }
    const reviewed = context.now().toISOString().slice(0, 10);
    const { outcome } = options;
    const line = serializeSample({
      schema: 1,
      commit: row.commit,
      drawn: day.on,
      reviewed,
      outcome,
    });
    const path = join(day.root, SAMPLES_PATH);
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, day.text === "" || day.text.endsWith("\n") ? line : `\n${line}`);
    context.log(`recorded ${outcome} for ${row.commit} (${pullText(row)}): ${SAMPLES_PATH}`);
    if (outcome === "finding") {
      context.log("queue it as a correction, with a class of its own if you know one:");
      context.log(correctionLine(day.repo, row.commit, note));
    }
  });
}

/**
 * The day's open samples for the queue page, drawn with the defaults. A repository without a
 * metrics snapshot still has a queue, so a refusal becomes the page's words.
 */
export function sampleView(on: string, github: string | undefined, cwd: string): SampleView {
  const { first } = drawWindow(on, Number(DEFAULT_SAMPLE_WINDOW));
  const fetch = `aletha metrics fetch --since ${first}`;
  if (github === undefined && !existsSync(join(workTreeTop(cwd), GITHUB_SNAPSHOT_PATH))) {
    return { why: `No sample was drawn: nobody fetched the merged changes yet. Run ${fetch}.` };
  }
  const defaults = { size: DEFAULT_SAMPLE_SIZE, window: DEFAULT_SAMPLE_WINDOW, ref: "main" };
  const drawn = { ...defaults, ...(github === undefined ? {} : { github }) };
  try {
    const day = daySample(drawn, on, cwd);
    const open = openSamples(day.records, day.sample);
    const options = repeated(drawn);
    return { on, options, open, status: sampleStatus(day.records, day.sample) };
  } catch (error) {
    if (!(error instanceof MetricsFailure || error instanceof CockpitFailure)) throw error;
    return { why: `No sample was drawn. ${error.lines.join(". ")}` };
  }
}
