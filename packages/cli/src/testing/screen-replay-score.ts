// Counts of an offline screening replay (#1132), for tests only: per family, stratum, split and
// trial band of `readNoul`, and clear-no misses as measured only where an approved recording
// answered a labelled correction. A trial band is never a production cutoff. Labels are
// interpreted here only; `screen-replay-fixture.ts` just validates and digests them.
import { readNoul } from "@aletha/core";
import {
  checkCorpus,
  type Corpus,
  type Group,
  type Item,
  type Observation,
  type Recordings,
} from "./screen-replay-fixture.ts";

type Label = Item["label"];
type Verdict = "yes" | "unsure" | "no" | "unavailable";

/** A trial band of `readNoul`, never a production cutoff. */
export interface Band {
  readonly name: string;
  readonly noBelow: number;
  readonly yesAbove: number;
}

export const TRIAL_BANDS: readonly Band[] = [
  { name: "0.30-0.70", noBelow: 0.3, yesAbove: 0.7 },
  { name: "0.10-0.90", noBelow: 0.1, yesAbove: 0.9 },
  { name: "0.05-0.95", noBelow: 0.05, yesAbove: 0.95 },
];

const FIELDS = [
  "n",
  "correction",
  "not-correction",
  "ambiguous",
  "yes",
  "unsure",
  "no",
  "unavailable",
  "falsePositives",
  "clearNoMisses",
  "positivesNotAdded",
  "answeredCorrections",
] as const;
/** `no` is what a review start's advice excludes; everything else it retains. */
export type Tally = Record<(typeof FIELDS)[number], number>;

function add(tally: Tally, label: Label, verdict: Verdict): void {
  tally.n += 1;
  tally[label] += 1;
  tally[verdict] += 1;
  if (label === "not-correction" && verdict === "yes") tally.falsePositives += 1;
  if (label === "correction" && verdict === "no") tally.clearNoMisses += 1;
  if (label === "correction" && verdict !== "yes") tally.positivesNotAdded += 1;
  if (label === "correction" && verdict !== "unavailable") tally.answeredCorrections += 1;
}

function verdict(p: number | null, band: Band | null): Verdict {
  return p === null || band === null ? "unavailable" : readNoul(p, band.noBelow, band.yesAbove);
}

/** Each item's p, when `observations` cover the corpus exactly; else no partial score. */
function covering(corpus: Corpus, observations: readonly Observation[]) {
  const ids = checkCorpus(corpus).flatMap(({ items }) => items.map(({ id }) => id));
  const p = new Map(observations.map(({ id, p: value }) => [id, value]));
  if (p.size !== ids.length || !ids.every((id) => p.has(id))) {
    throw new Error("replay: the observations do not cover the corpus; no partial score");
  }
  return p;
}

/**
 * Counts by `<family> <stratum> <split> band=<band>`, a proxy under `band=none`, all unavailable.
 * The observations must cover every item exactly: no partial score.
 */
export function score(corpus: Corpus, observations: readonly Observation[], bands = TRIAL_BANDS) {
  const p = covering(corpus, observations);
  const rows = new Map<string, Tally>();
  for (const { family, stratum, split, items } of corpus.groups) {
    for (const band of stratum === "proxy" ? [null] : bands) {
      const key = `${family} ${stratum} ${split} band=${band?.name ?? "none"}`;
      const tally = rows.get(key) ?? (Object.fromEntries(FIELDS.map((f) => [f, 0])) as Tally);
      rows.set(key, tally);
      for (const { id, label } of items) add(tally, label, verdict(p.get(id) ?? null, band));
    }
  }
  return new Map([...rows].sort(([a], [b]) => a.localeCompare(b)));
}

/** Which true-stratum misses `measuredMisses` counts: one family and split under one band. */
export interface Scope {
  readonly band: Band;
  readonly family: Group["family"];
  readonly split: Group["split"];
}

/**
 * Clear-no misses of labelled corrections in the true stratum of `scope`, or why they are not
 * measured: no approved recording, or no labelled correction answered there. Never a zero for
 * missing data.
 */
export function measuredMisses(
  corpus: Corpus,
  recorded: Recordings,
  observations: readonly Observation[],
  { band, family, split }: Scope,
): number | string {
  if (recorded.origin !== "recorded" || (recorded.approval?.trim() ?? "") === "") {
    return `not measured (origin ${recorded.origin}: no approved independent recording)`;
  }
  const p = covering(corpus, observations);
  const answered = corpus.groups
    .filter((group) => group.stratum === "true" && group.family === family && group.split === split)
    .flatMap(({ items }) =>
      items.filter(({ id, label }) => label === "correction" && typeof p.get(id) === "number"),
    );
  if (answered.length === 0) return UNMEASURED;
  return answered.filter(({ id }) => verdict(p.get(id) ?? null, band) === "no").length;
}

/** What a count of misses reads where no labelled correction was answered: never a zero. */
export const UNMEASURED = "not measured (no labelled correction answered)";

function row(key: string, tally: Tally, family: string, stratum: string): string {
  const counts = `n=${String(tally.n)} corrections=${String(tally.correction)} non-corrections=${String(tally["not-correction"])} ambiguous=${String(tally.ambiguous)}`;
  if (stratum === "proxy")
    return `${key}: ${counts} unavailable=${String(tally.unavailable)} (not asked: no attached hunk)`;
  const answers = `yes=${String(tally.yes)} unsure=${String(tally.unsure)} no=${String(tally.no)} unavailable=${String(tally.unavailable)}`;
  const shown =
    family === "lines"
      ? `added=${String(tally.yes)} not-added=${String(tally.n - tally.yes)} positives not added=${String(tally.positivesNotAdded)}`
      : `retained=${String(tally.n - tally.no)} excluded=${String(tally.no)}`;
  // Without an answered labelled correction a row has no misses to count, not zero of them.
  const misses = tally.answeredCorrections === 0 ? UNMEASURED : String(tally.clearNoMisses);
  return `${key}: ${counts} ${answers} ${shown} false-positives=${String(tally.falsePositives)} clear-no misses=${misses}`;
}

/** The aggregate: counts by provenance, measured results apart, no text and no identifier. */
export function report(corpus: Corpus, recorded: Recordings, observations: readonly Observation[]) {
  const count = (family: string, stratum: string) =>
    corpus.groups
      .filter((group) => group.family === family && group.stratum === stratum)
      .reduce((sum, { items }) => sum + items.length, 0);
  const held = corpus.groups.filter(({ split }) => split === "held-out").length;
  const { inventory } = corpus.provenance;
  const lines = [
    `screening replay: reviews=${String(count("reviews", "true"))} lines=${String(count("lines", "true"))} proxies=${String(count("reviews", "proxy"))} synthetic=${String(count("reviews", "synthetic") + count("lines", "synthetic"))} groups dev=${String(corpus.groups.length - held)} held-out=${String(held)}`,
    `inventory: merged pull requests=${String(inventory.mergedPulls)} review thread starts=${String(inventory.reviewThreadStarts)} review records=${String(inventory.reviewRecords)} untagged lines in history=${String(inventory.untaggedLines)}`,
    `recordings: origin=${recorded.origin} model=${recorded.model}${recorded.origin === "recorded" ? "" : " (pipeline counts only, never a provider measurement)"}`,
  ];
  for (const [key, tally] of score(corpus, observations)) {
    const [family = "", stratum = ""] = key.split(" ");
    lines.push(row(key, tally, family, stratum));
  }
  if (count("reviews", "true") === 0) {
    lines.push("reviews true: n=0 not measured (no GitHub review thread start in the corpus)");
  }
  for (const family of ["lines", "reviews"] as const) {
    for (const split of ["dev", "held-out"] as const) {
      for (const band of TRIAL_BANDS) {
        const missed = measuredMisses(corpus, recorded, observations, { band, family, split });
        lines.push(
          `measured clear-no misses ${family} ${split} band=${band.name}: ${String(missed)}`,
        );
      }
    }
  }
  return lines.join("\n");
}
