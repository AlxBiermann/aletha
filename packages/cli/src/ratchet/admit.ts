import { admitAddedCounts, admitAddedValues, configAdded } from "@aletha/core";
import type {
  AdmittedRule,
  AdmittedValues,
  CountChange,
  LintReport,
  MeasuredValues,
  ValueChange,
} from "@aletha/core";
import { RatchetFailure } from "./failure.ts";
import { readEslintReport } from "./inputs.ts";
import { sizeChanges } from "./values.ts";
import type { Offenders } from "./values.ts";

/** The options `--admit-from` depends on, as one ratchet run holds them. */
interface AdmitFromUsage {
  readonly admitFrom?: string | undefined;
  readonly sarif: readonly string[];
  readonly base?: string | undefined;
  readonly admit: boolean;
  readonly measure: boolean;
  readonly files?: readonly string[] | undefined;
}

/** What the config change admitted: the counts above the reference, and the values taken out. */
interface ConfigAdmitted {
  readonly counts: readonly CountChange[];
  readonly values: readonly AdmittedValues[];
}

/** What is above the reference after the config change's admission, what is below it, and the admitted. */
export interface Judged extends Offenders {
  readonly shrunk: readonly ValueChange[];
  readonly admitted: ConfigAdmitted;
}

const CLASHES: readonly (readonly [
  string,
  (usage: AdmitFromUsage, init: boolean) => boolean,
  string,
])[] = [
  [
    "--admit-new-rules",
    ({ admit }) => admit,
    "--admit-from admits what the config change adds, new rules included",
  ],
  [
    "--files",
    ({ files }) => files !== undefined,
    "--files judges the listed files against their own baseline entries",
  ],
  ["--init", (_usage, init) => init, "--init records every count"],
  [
    "--measure",
    ({ measure }) => measure,
    "admit the config change first, then write the measured values",
  ],
  [
    "--sarif",
    ({ sarif }) => sarif.length > 0,
    "the previous config's run covers ESLint only, so every SARIF count would look added",
  ],
];

/**
 * Refuses `--admit-from` next to an option it excludes, and on `check` without `--base`: plain
 * `check` compares with the working baseline, which `update --admit-from` writes.
 */
export function refuseAdmitFrom(action: "check" | "update" | "init", usage: AdmitFromUsage): void {
  if (usage.admitFrom === undefined) return;
  const clash = CLASHES.find(([, applies]) => applies(usage, action === "init"));
  if (clash !== undefined) {
    const [option, , why] = clash;
    throw new RatchetFailure([`ratchet: --admit-from and ${option} exclude each other; ${why}`]);
  }
  if (action === "check" && usage.base === undefined) {
    throw new RatchetFailure([
      "ratchet check: --admit-from needs --base <ref>; check alone compares with the working baseline, which `aletha ratchet update --admit-from` writes",
    ]);
  }
}

/**
 * What the config change adds (`configAdded`): `now` against the ESLint JSON report at
 * `admitFrom`, the same tree linted with the previous config; `null` without `--admit-from`.
 */
export function readAdded(admitFrom: string | undefined, now: LintReport): LintReport | null {
  return admitFrom === undefined ? null : configAdded(now, readEslintReport(admitFrom));
}

/**
 * Judges the counts in `grown` and the measured values of `current` against `allowed`: without
 * `added`, every grown count and value is above; with it, what the config change adds passes
 * (`admitAddedCounts`, `admitAddedValues`). A schema 1 side (`null`) has no values to judge.
 */
export function judgeGrown(
  added: LintReport | null,
  grown: readonly CountChange[],
  current: MeasuredValues | null,
  allowed: MeasuredValues | null,
): Judged {
  if (added === null) {
    const sized = sizeChanges(current, allowed);
    const admitted = { counts: [], values: [] };
    return { counts: grown, values: sized.grown, shrunk: sized.shrunk, admitted };
  }
  const counts = admitAddedCounts(grown, added.counts);
  const values = admitAddedValues(current ?? new Map(), allowed ?? new Map(), added.values);
  return {
    counts: counts.refused,
    values: values.grown,
    shrunk: values.shrunk,
    admitted: { counts: counts.admitted, values: values.admitted },
  };
}

/** One line per admitted count, then one per admitted value, each starting with `prefix`. */
export function admittedLines({ counts, values }: ConfigAdmitted, prefix: string): string[] {
  const head = `${prefix}admitted by the config change:`;
  return [
    ...counts.map(
      ({ file, rule, current, allowed }) =>
        `${head} ${file}: ${rule} ${String(allowed)} → ${String(current)}`,
    ),
    ...values.flatMap(({ file, rule, values: taken }) =>
      taken.map((value) => `${head} ${file}: ${rule} value ${String(value)}`),
    ),
  ];
}

/** The admission lines of a written `update` and their parts of its summary. */
export interface UpdateAdmitted {
  readonly lines: readonly string[];
  readonly parts: readonly string[];
}

/**
 * The admission lines of a written `update` (each new rule, each count and value the config
 * change admitted) and their parts of the summary, each only with its option.
 */
export function updateAdmitted(
  { admit, admitFrom }: Pick<AdmitFromUsage, "admit" | "admitFrom">,
  rules: readonly AdmittedRule[],
  config: ConfigAdmitted,
): UpdateAdmitted {
  const ruleLines = rules.map(
    ({ rule, count, files }) =>
      `admitted: ${rule} ${String(count)} count(s) in ${String(files)} file(s)`,
  );
  const parts = [
    ...(admit ? [`${String(rules.length)} new rule(s) admitted`] : []),
    ...(admitFrom === undefined
      ? []
      : [`${String(config.counts.length)} count(s) admitted by the config change`]),
  ];
  return { lines: [...ruleLines, ...admittedLines(config, "")], parts };
}
