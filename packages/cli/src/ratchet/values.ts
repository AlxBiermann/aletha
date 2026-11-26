import { valueChanges } from "@aletha/core";
import type {
  Baseline,
  CountChange,
  MeasuredValues,
  UnreadableValue,
  ValueChange,
} from "@aletha/core";
import { located, messageLines } from "./messages.ts";
import type { MessageIndex } from "./messages.ts";

export const FIX_VALUE =
  "fix: an existing violation grew: bring the function or file back to its recorded value or " +
  "below; the baseline only shrinks";
const FIX_BASE_VALUE =
  "fix: the baseline only shrinks: restore these values from the base and shrink the function " +
  "or file instead; raising the baseline is an owner decision";
const FIX_SCHEMA =
  "fix: keep the measured values: restore the baseline from the base, then lower it with " +
  "`aletha ratchet update`";

/** What is above the baseline: counts per file and rule, and measured values of existing ones. */
export interface Offenders {
  readonly counts: readonly CountChange[];
  readonly values: readonly ValueChange[];
}

/**
 * The measured values of `current` above and below those of `allowed`; none when either side is a
 * schema 1 baseline (`null`), which holds counts only.
 */
export function sizeChanges(current: MeasuredValues | null, allowed: MeasuredValues | null) {
  return valueChanges(current ?? new Map(), allowed ?? new Map());
}

/** One refusal line per message of a measured rule whose number cannot be read. */
export function unreadableLines(unreadable: readonly UnreadableValue[]): string[] {
  return unreadable.map(
    ({ file, rule, line, message }) =>
      `ratchet: cannot read the measured value of ${rule} in ${located(file, line, undefined)}: ${JSON.stringify(message)}`,
  );
}

/**
 * One line per measured value above the baseline. The ESLint messages of a file and rule follow
 * its last value line, unless the count line of the same file and rule already showed them.
 */
export function valueLines({ counts, values }: Offenders, messages: MessageIndex): string[] {
  const shown = new Set(counts.map(({ file, rule }) => `${file}\0${rule}`));
  return values.flatMap((change, index) => {
    const { file, rule, current, allowed } = change;
    const line = `${file}: ${rule} value ${String(current)} > ${String(allowed)} allowed`;
    const next = values[index + 1];
    const last = next?.file !== file || next.rule !== rule;
    return last && !shown.has(`${file}\0${rule}`)
      ? [line, ...messageLines(change, messages)]
      : [line];
  });
}

/** The notice of `check` for a schema 1 baseline, which is judged by counts only. */
export function schemaNotice(path: string): string {
  return `ratchet: ${path} is schema 1 and holds no measured values: an existing violation can still grow; write them with \`aletha ratchet update --eslint-json <file> --measure\``;
}

/** The baseline being judged (`path` as given), the base ref, and `<ref>:<repo path>`. */
export interface Where {
  readonly path: string;
  readonly ref: string;
  readonly spec: string;
}

/**
 * The refusal of a schema 1 baseline whose base is schema 2 (the values would be dropped), or no
 * lines. A schema 1 base under a schema 2 baseline is the change that writes the values.
 */
export function droppedValuesLines(
  branch: Baseline,
  base: Baseline,
  { path, spec }: Where,
): string[] {
  if (branch.values !== null || base.values === null) return [];
  return [
    `ratchet check failed: ${path} is schema 1 and ${spec} is schema 2: the measured values would be dropped`,
    FIX_SCHEMA,
  ];
}

/** One line per measured value above the base's, a summary and the fix; no lines without one. */
export function baseValueLines(
  grown: readonly ValueChange[],
  { path, ref, spec }: Where,
): string[] {
  if (grown.length === 0) return [];
  return [
    ...grown.map(
      ({ file, rule, current, allowed }) =>
        `${file}: ${rule} value ${String(current)} > ${String(allowed)} allowed on ${ref}`,
    ),
    `ratchet check failed: ${String(grown.length)} measured value(s) of ${path} above ${spec}`,
    FIX_BASE_VALUE,
  ];
}
