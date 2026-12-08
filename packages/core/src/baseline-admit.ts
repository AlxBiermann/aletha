import { compareValues } from "./baseline-values.ts";
import type { MeasuredValues, ValueChange } from "./baseline-values.ts";
import type { CountChange, ViolationCounts } from "./baseline.ts";

/** What one lint run reports: counts per file and rule, and the measured values of each. */
export interface LintReport {
  readonly counts: ViolationCounts;
  readonly values: MeasuredValues;
}

/** The measured values of one file and rule that a config change admitted, sorted descending. */
export interface AdmittedValues {
  readonly file: string;
  readonly rule: string;
  readonly values: readonly number[];
}

/**
 * `list` split into the values `removed` holds (`taken`, each as often as `removed` holds it) and
 * the rest, both in `list`'s order.
 */
function without(
  list: readonly number[],
  removed: readonly number[],
): { readonly rest: number[]; readonly taken: number[] } {
  const left = [...removed];
  const rest: number[] = [];
  const taken: number[] = [];
  for (const value of list) {
    const index = left.indexOf(value);
    if (index === -1) {
      rest.push(value);
      continue;
    }
    left.splice(index, 1);
    taken.push(value);
  }
  return { rest, taken };
}

/** Each entry of `now` mapped by `pick` against the same file and rule of `before`; empty results dropped. */
function perEntry<T>(
  now: ReadonlyMap<string, ReadonlyMap<string, T>>,
  before: ReadonlyMap<string, ReadonlyMap<string, T>>,
  pick: (now: T, before: T | undefined) => T | null,
): Map<string, Map<string, T>> {
  const result = new Map<string, Map<string, T>>();
  for (const [file, rules] of now) {
    const added = new Map<string, T>();
    for (const [rule, value] of rules) {
      const kept = pick(value, before.get(file)?.get(rule));
      if (kept !== null) added.set(rule, kept);
    }
    if (added.size > 0) result.set(file, added);
  }
  return result;
}

/**
 * What a config change adds, from two lint runs of the same tree: `now` with the new config,
 * `before` with the previous one. Per file and rule it adds `max(0, now − before)` counts and the
 * measured values `now` holds that `before` lacks, as often as it lacks them (sorted descending).
 */
export function configAdded(now: LintReport, before: LintReport): LintReport {
  return {
    counts: perEntry(now.counts, before.counts, (count, old) => {
      const added = count - (old ?? 0);
      return added > 0 ? added : null;
    }),
    values: perEntry(now.values, before.values, (list, old) => {
      const { rest } = without(list, old ?? []);
      return rest.length > 0 ? rest : null;
    }),
  };
}

/**
 * Splits `grown` (from `compareCounts`) by `added` (`configAdded`'s counts): a change passes when
 * its rise, `current − allowed`, is at most what the config change adds for its file and rule;
 * every other change is refused. Both keep `grown`'s order.
 */
export function admitAddedCounts(
  grown: readonly CountChange[],
  added: ViolationCounts,
): { readonly admitted: readonly CountChange[]; readonly refused: readonly CountChange[] } {
  const admitted: CountChange[] = [];
  const refused: CountChange[] = [];
  for (const change of grown) {
    const allowance = added.get(change.file)?.get(change.rule) ?? 0;
    (change.current - change.allowed <= allowance ? admitted : refused).push(change);
  }
  return { admitted, refused };
}

/** Orders map entries by key, code unit order. */
function byKey([a]: readonly [string, unknown], [b]: readonly [string, unknown]): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Compares the lists of every file and rule `allowed` holds, as `valueChanges` does, after taking
 * from each `current` list the values `added` (`configAdded`'s values) holds for it. `grown` and
 * `shrunk` hold what the rest is above and below `allowed`; `admitted` the values taken from a
 * list that does not fit `allowed` (`compareValues`) before they were taken. All sorted by file,
 * then rule.
 */
export function admitAddedValues(
  current: MeasuredValues,
  allowed: MeasuredValues,
  added: MeasuredValues,
): {
  readonly grown: readonly ValueChange[];
  readonly shrunk: readonly ValueChange[];
  readonly admitted: readonly AdmittedValues[];
} {
  const grown: ValueChange[] = [];
  const shrunk: ValueChange[] = [];
  const admitted: AdmittedValues[] = [];
  for (const [file, rules] of [...allowed].sort(byKey)) {
    for (const [rule, limit] of [...rules].sort(byKey)) {
      const list = current.get(file)?.get(rule) ?? [];
      const { rest, taken } = without(list, added.get(file)?.get(rule) ?? []);
      const { above, below } = compareValues(rest, limit);
      grown.push(...above.map((pair) => ({ file, rule, ...pair })));
      shrunk.push(...below.map((pair) => ({ file, rule, ...pair })));
      const fits = compareValues(list, limit).fits;
      if (!fits && taken.length > 0) admitted.push({ file, rule, values: taken });
    }
  }
  return { grown, shrunk, admitted };
}
