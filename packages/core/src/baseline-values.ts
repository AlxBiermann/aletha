/**
 * Measured values: repo-relative POSIX file path → measured rule id → the values of that file's
 * violations of the rule, sorted descending. A list, not a map by function name: a renamed
 * function keeps its place.
 */
export type MeasuredValues = ReadonlyMap<string, ReadonlyMap<string, readonly number[]>>;

const LIMIT = String.raw` Maximum allowed is \d+\.$`;

/**
 * The ESLint threshold rules whose message carries the measured size, each with the whole message
 * as ESLint 10 writes it (`node_modules/eslint/lib/rules/<rule>.js`); group 1 is the value. The
 * patterns match a whole message, so a changed text is unreadable instead of silently unmeasured.
 */
const MEASURED: ReadonlyMap<string, RegExp> = new Map([
  ["complexity", new RegExp(String.raw`^[^]+ has a complexity of (\d+)\.${LIMIT}`, "u")],
  ["max-depth", new RegExp(String.raw`^Blocks are nested too deeply \((\d+)\)\.${LIMIT}`, "u")],
  ["max-lines", new RegExp(String.raw`^File has too many lines \((\d+)\)\.${LIMIT}`, "u")],
  [
    "max-lines-per-function",
    new RegExp(String.raw`^[^]+ has too many lines \((\d+)\)\.${LIMIT}`, "u"),
  ],
  ["max-params", new RegExp(String.raw`^[^]+ has too many parameters \((\d+)\)\.${LIMIT}`, "u")],
]);

/** Whether `rule` is one of the threshold rules whose violations have a measured value. */
export function isMeasuredRule(rule: string): boolean {
  return MEASURED.has(rule);
}

/**
 * The number in `message` of the measured rule `rule` (the complexity, depth, parameter or line
 * count ESLint found), or `null` when the message is not in the rule's wording or `rule` is not
 * measured.
 */
export function measuredValue(rule: string, message: string): number | null {
  const value = Number(MEASURED.get(rule)?.exec(message)?.[1]);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** A message of a measured rule whose value could not be read. */
export interface UnreadableValue {
  readonly file: string;
  readonly rule: string;
  readonly line: number | undefined;
  readonly message: string;
}

/** The measured values of the messages, and the measured-rule messages without a readable value. */
interface Measured {
  readonly values: MeasuredValues;
  readonly unreadable: readonly UnreadableValue[];
}

interface MeasuredMessage {
  readonly ruleId: string | null;
  readonly message: string;
  readonly line?: number | undefined;
}

/**
 * Reads the value of every message of a measured rule, per file and rule, each list sorted
 * descending; a file listed twice adds up. `file` is the repo-relative path, as in
 * `countViolations`, so each list is as long as that file's count of the rule.
 */
export function measureViolations(
  results: readonly { readonly file: string; readonly messages: readonly MeasuredMessage[] }[],
): Measured {
  const values = new Map<string, Map<string, number[]>>();
  const unreadable: UnreadableValue[] = [];
  const measured = results.flatMap(({ file, messages }) =>
    messages.flatMap(({ ruleId, message, line }) =>
      ruleId !== null && isMeasuredRule(ruleId) ? [{ file, rule: ruleId, line, message }] : [],
    ),
  );
  for (const entry of measured) {
    const value = measuredValue(entry.rule, entry.message);
    if (value === null) {
      unreadable.push(entry);
      continue;
    }
    const rules = values.get(entry.file) ?? new Map<string, number[]>();
    rules.set(entry.rule, [...(rules.get(entry.rule) ?? []), value]);
    values.set(entry.file, rules);
  }
  for (const rules of values.values())
    for (const list of rules.values()) list.sort((a, b) => b - a);
  return { values, unreadable };
}

/** A current value next to the allowed value at the same position of two descending lists. */
interface ValuePair {
  readonly current: number;
  readonly allowed: number;
}

/**
 * Compares two descending lists position by position. `above` holds the pairs whose current value
 * exceeds the allowed one, `below` those under it, in list order. `current` fits when it is not
 * longer than `allowed` and nothing is above; a longer list is a grown count, which
 * `compareCounts` reports.
 */
export function compareValues(
  current: readonly number[],
  allowed: readonly number[],
): {
  readonly fits: boolean;
  readonly above: readonly ValuePair[];
  readonly below: readonly ValuePair[];
} {
  const pairs = current.flatMap((value, index) => {
    const limit = allowed[index];
    return limit === undefined ? [] : [{ current: value, allowed: limit }];
  });
  const above = pairs.filter((pair) => pair.current > pair.allowed);
  const below = pairs.filter((pair) => pair.current < pair.allowed);
  return { fits: current.length <= allowed.length && above.length === 0, above, below };
}

/** One measured value of a file and rule that differs from the allowed value at its position. */
export interface ValueChange {
  readonly file: string;
  readonly rule: string;
  readonly current: number;
  readonly allowed: number;
}

/**
 * Compares the lists of every file and rule both maps hold (`compareValues`). `grown` holds the
 * values above `allowed`, `shrunk` those below it, each sorted by file, then rule (code unit
 * order), then position. An entry only one side holds differs in its count, not in a value.
 */
export function valueChanges(
  current: MeasuredValues,
  allowed: MeasuredValues,
): { readonly grown: readonly ValueChange[]; readonly shrunk: readonly ValueChange[] } {
  const grown: ValueChange[] = [];
  const shrunk: ValueChange[] = [];
  for (const file of [...allowed.keys()].sort()) {
    const before = allowed.get(file) ?? new Map<string, readonly number[]>();
    const now = current.get(file) ?? new Map<string, readonly number[]>();
    for (const rule of [...before.keys()].sort()) {
      const { above, below } = compareValues(now.get(rule) ?? [], before.get(rule) ?? []);
      grown.push(...above.map((pair) => ({ file, rule, ...pair })));
      shrunk.push(...below.map((pair) => ({ file, rule, ...pair })));
    }
  }
  return { grown, shrunk };
}

/** A fault of a baseline's `values` against its `counts`: the key path and what is wrong there. */
interface ValuesIssue {
  readonly path: readonly string[];
  readonly message: string;
}

type CountRecord = Readonly<Record<string, Readonly<Record<string, number>>>>;
type ValueRecord = Readonly<Record<string, Readonly<Record<string, readonly number[]>>>>;

function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/** What is wrong with the list `values.<file>.<rule>`, given the count of that file and rule. */
function listFault(rule: string, list: readonly number[], count: number): string | null {
  if (!isMeasuredRule(rule)) {
    return `${rule} is not a measured rule (${[...MEASURED.keys()].join(", ")}); only its count is kept`;
  }
  if (list.some((value, index) => value > (list[index - 1] ?? value))) {
    return "expected the values sorted descending";
  }
  if (list.length !== count) {
    return `expected ${String(count)} value(s), one per count of ${rule} in this file; found ${String(list.length)}`;
  }
  return null;
}

/**
 * The faults of `values` against `counts` (both as parsed JSON records): a list of a rule that is
 * not measured, one not sorted descending, one whose length differs from the count of its file
 * and rule (a list without a count included), and a measured rule with a count and no list.
 */
export function valuesIssues(counts: CountRecord, values: ValueRecord): ValuesIssue[] {
  const issues: ValuesIssue[] = [];
  for (const [file, rules] of Object.entries(values)) {
    for (const [rule, list] of Object.entries(rules)) {
      const fault = listFault(rule, list, own(own(counts, file) ?? {}, rule) ?? 0);
      if (fault !== null) issues.push({ path: ["values", file, rule], message: fault });
    }
  }
  for (const [file, rules] of Object.entries(counts)) {
    const lists = own(values, file) ?? {};
    const missing = Object.keys(rules).filter(
      (rule) => isMeasuredRule(rule) && own(lists, rule) === undefined,
    );
    for (const rule of missing) {
      const message = `${rule} has a count in this file and no measured values`;
      issues.push({ path: ["values", file, rule], message });
    }
  }
  return issues;
}
