import { z } from "zod";
import { valuesIssues } from "./baseline-values.ts";
import type { MeasuredValues } from "./baseline-values.ts";

/** Violation counts: repo-relative POSIX file path → ESLint rule id → count (≥ 1). */
export type ViolationCounts = ReadonlyMap<string, ReadonlyMap<string, number>>;

/**
 * `.aletha/baseline.json`: the violations that may remain, per file and rule, and under `cleared`
 * the rules the baseline still knows although none of their counts is left. Schema version 1 holds
 * counts only; version 2 also holds the measured value of every violation of a measured rule.
 */
export interface Baseline {
  readonly schema: 1 | 2;
  readonly counts: ViolationCounts;
  /** Rule ids without a count in any file that stay known (`knownRules`); never a counted rule. */
  readonly cleared: ReadonlySet<string>;
  /** The measured values, one per count of a measured rule; `null` in a schema 1 baseline. */
  readonly values: MeasuredValues | null;
}

/** The parts of a baseline that decide which rules it knows. */
export type KnownCounts = Pick<Baseline, "counts" | "cleared">;

/** Invalid baseline or ESLint results; `issues` holds one `<key path>: <message>` line per problem. */
export class RatchetInputError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "RatchetInputError";
    this.issues = issues;
  }
}

/**
 * A repo-relative POSIX path in canonical form: not empty, no leading `/`, and no empty, `.` or
 * `..` segment (so no trailing `/` and no `//`).
 */
export function isRepoPath(path: string): boolean {
  if (path === "" || path.startsWith("/")) return false;
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

const REPO_PATH_MESSAGE =
  "expected a repo-relative POSIX path (no leading /, no empty, . or .. segment)";
const PROTO = "__proto__";

const RULE_ID_MESSAGE = "expected a non-empty rule id";

/** A record parse skips a `__proto__` key without an issue; reject it instead of dropping it. */
function refuseProto(input: unknown, ctx: z.RefinementCtx): void {
  if (typeof input !== "object" || input === null) return;
  for (const [file, rules] of Object.entries(input as Record<string, unknown>)) {
    const inRules = typeof rules === "object" && rules !== null && Object.hasOwn(rules, PROTO);
    if (file === PROTO || inRules) {
      const path = file === PROTO ? [file] : [file, PROTO];
      ctx.addIssue({ code: "custom", path, message: `unsupported key ${PROTO}` });
    }
  }
}

/** File → rule → `entry`, with canonical file keys, non-empty rule ids and no empty file. */
function perFileAndRule<T extends z.ZodType>(entry: T) {
  return z
    .unknown()
    .superRefine(refuseProto)
    .pipe(
      z.record(
        z.string().refine(isRepoPath, REPO_PATH_MESSAGE),
        z
          .record(z.string().min(1, RULE_ID_MESSAGE), entry)
          .refine(
            (rules) => Object.keys(rules).length > 0,
            "expected at least one rule; omit the file",
          ),
      ),
    );
}

const baselineSchema = z
  .strictObject({
    schema: z.union([z.literal(1), z.literal(2)]),
    counts: perFileAndRule(
      z.number().int().positive("expected a positive integer; zero counts are omitted"),
    ),
    values: perFileAndRule(
      z
        .array(z.number().int().positive("expected a positive integer"))
        .min(1, "expected at least one value; omit the rule"),
    ).optional(),
    cleared: z
      .array(z.string().min(1, RULE_ID_MESSAGE))
      .min(1, "expected at least one rule id; omit the key")
      .optional(),
  })
  // A cleared rule is listed once and has no count left: one place per rule.
  .superRefine(({ counts, cleared = [] }, ctx) => {
    const seen = new Set<string>();
    cleared.forEach((rule, index) => {
      const path = ["cleared", index];
      if (seen.has(rule)) ctx.addIssue({ code: "custom", path, message: `duplicate ${rule}` });
      seen.add(rule);
      const file = Object.keys(counts).find((key) => {
        const rules = counts[key] ?? {};
        return Object.hasOwn(rules, rule) && (rules[rule] ?? 0) > 0;
      });
      if (file === undefined) return;
      const message = `${rule} still has a count in ${file}; a rule is cleared only when no file has one`;
      ctx.addIssue({ code: "custom", path, message });
    });
  })
  // Schema 2 holds one measured value per count of a measured rule; schema 1 holds none.
  .superRefine(({ schema, counts, values }, ctx) => {
    if (schema === 1 && values !== undefined) {
      const message = "a schema 1 baseline holds no measured values; they need schema 2";
      ctx.addIssue({ code: "custom", path: ["values"], message });
    }
    if (schema === 1) return;
    for (const { path, message } of valuesIssues(counts, values ?? {})) {
      ctx.addIssue({ code: "custom", path: [...path], message });
    }
  });

const eslintMessageSchema = z.object({
  ruleId: z.string().min(1, "expected a non-empty rule id or null").nullable(),
  message: z.string(),
  line: z.number().int().optional(),
  column: z.number().int().optional(),
});

const eslintResultsSchema = z
  .array(
    z.object({
      filePath: z.string().min(1),
      messages: z.array(eslintMessageSchema),
    }),
  )
  .min(1, "lists no linted file; run eslint with -f json over the files the baseline covers");

/** One message of an ESLint result (`eslint -f json`); other fields are ignored. */
type EslintMessage = z.infer<typeof eslintMessageSchema>;
/** One linted file of `eslint -f json` output; `filePath` as ESLint wrote it (usually absolute). */
type EslintResult = z.infer<typeof eslintResultsSchema>[number];

/** `counts."src/a.ts".eqeqeq`: identifier-like segments bare, others JSON-quoted. */
export function keyPath(path: readonly PropertyKey[]): string {
  if (path.length === 0) return "(root)";
  return path
    .map((segment) =>
      typeof segment === "number" || /^[A-Za-z_$][\w$]*$/.test(String(segment))
        ? String(segment)
        : JSON.stringify(String(segment)),
    )
    .join(".");
}

/** `schema`'s parse of `input`, or a `RatchetInputError` with one `<key path>: <message>` per issue. */
export function parseWith<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  throw new RatchetInputError(
    result.error.issues.map((issue) => {
      const message =
        issue.code === "invalid_key"
          ? `invalid key: ${issue.issues.map((inner) => inner.message).join("; ")}`
          : issue.message;
      return `${keyPath(issue.path)}: ${message}`;
    }),
  );
}

/** Validates parsed JSON against the baseline schema; throws a `RatchetInputError` per key path. */
export function parseBaseline(input: unknown): Baseline {
  const { schema, counts, values, cleared = [] } = parseWith(baselineSchema, input);
  const maps = <T>(record: Record<string, Record<string, T>>) =>
    new Map(Object.entries(record).map(([file, rules]) => [file, new Map(Object.entries(rules))]));
  return {
    schema,
    counts: maps(counts),
    cleared: new Set(cleared),
    values: schema === 1 ? null : maps(values ?? {}),
  };
}

/** The rule ids with a positive count in at least one file of `counts`. */
function countedRules(counts: ViolationCounts): Set<string> {
  const rules = new Set<string>();
  for (const perFile of counts.values()) {
    for (const [rule, count] of perFile) if (count > 0) rules.add(rule);
  }
  return rules;
}

const byKey = ([a]: readonly [string, unknown], [b]: readonly [string, unknown]): number =>
  a < b ? -1 : a > b ? 1 : 0;

/** The JSON object of `map`, files and rules sorted by code unit, without the entries `render` drops. */
function block<T>(
  map: ReadonlyMap<string, ReadonlyMap<string, T>>,
  render: (value: T) => string | null,
): string {
  const files = [...map].sort(byKey).flatMap(([file, rules]) => {
    const entries = [...rules].sort(byKey).flatMap(([rule, value]) => {
      const text = render(value);
      return text === null ? [] : [`      ${JSON.stringify(rule)}: ${text}`];
    });
    return entries.length === 0
      ? []
      : [`    ${JSON.stringify(file)}: {\n${entries.join(",\n")}\n    }`];
  });
  return files.length === 0 ? "{}" : `{\n${files.join(",\n")}\n  }`;
}

/**
 * The canonical text of a baseline holding `counts` and `cleared`: files and rules sorted by code
 * unit, zero counts and files without counts left out, 2-space JSON with a trailing newline. The
 * `cleared` key follows `counts` only when a cleared rule has no count (sorted, each once), so a
 * baseline without one keeps the bytes it had before the key existed. Equal input gives equal
 * bytes. Written by hand: a JS object would put integer-like keys first, in numeric order.
 * Without `values` the text is schema 1; with them it is schema 2, the key `values` after `counts`
 * and each list descending on one line. The caller passes the values of the same lint run as
 * `counts` (`measureViolations`), so every list is as long as its count.
 */
export function serializeBaseline(
  counts: ViolationCounts,
  cleared: ReadonlySet<string> = new Set(),
  values: MeasuredValues | null = null,
): string {
  const body = block(counts, (count) => (count > 0 ? String(count) : null));
  const lists =
    values &&
    block(values, (list) =>
      list.length > 0 ? `[${[...list].sort((a, b) => b - a).join(", ")}]` : null,
    );
  const measured = lists === null ? "" : `,\n  "values": ${lists}`;
  const counted = countedRules(counts);
  const zero = [...cleared].filter((rule) => !counted.has(rule)).sort();
  const list = zero.map((rule) => `    ${JSON.stringify(rule)}`).join(",\n");
  const tail = zero.length === 0 ? "" : `,\n  "cleared": [\n${list}\n  ]`;
  const schema = lists === null ? "1" : "2";
  return `{\n  "schema": ${schema},\n  "counts": ${body}${measured}${tail}\n}\n`;
}

/** Validates parsed `eslint -f json` output; throws a `RatchetInputError` per problem. */
export function parseEslintResults(input: unknown): EslintResult[] {
  return parseWith(eslintResultsSchema, input);
}

/**
 * A message without a rule id, reported by ESLint itself (a parse error, an unused disable
 * directive, an ignored file); no baseline can allow it.
 */
export interface RuleLessMessage {
  readonly file: string;
  readonly line: number | undefined;
  readonly column: number | undefined;
  readonly message: string;
}

/** Counts of the messages with a rule id, and the messages without one. */
interface CountedViolations {
  readonly counts: ViolationCounts;
  readonly ruleLess: readonly RuleLessMessage[];
}

/**
 * Counts every message with a `ruleId` per file and rule, whatever its severity; a file listed twice
 * adds up. `file` is the repo-relative path the caller derived from `filePath`.
 */
export function countViolations(
  results: readonly { readonly file: string; readonly messages: readonly EslintMessage[] }[],
): CountedViolations {
  const counts = new Map<string, Map<string, number>>();
  const ruleLess: RuleLessMessage[] = [];
  for (const { file, messages } of results) {
    for (const { ruleId, message, line, column } of messages) {
      if (ruleId === null) {
        ruleLess.push({ file, line, column, message });
        continue;
      }
      const rules = counts.get(file) ?? new Map<string, number>();
      rules.set(ruleId, (rules.get(ruleId) ?? 0) + 1);
      counts.set(file, rules);
    }
  }
  return { counts, ruleLess };
}

/** One file/rule entry whose count differs between `current` and `allowed`. */
export interface CountChange {
  readonly file: string;
  readonly rule: string;
  readonly current: number;
  readonly allowed: number;
}

/** Visit every key on either side once, in code unit order, for both files and rules. */
function sortedKeys(
  current: ReadonlyMap<string, unknown> | undefined,
  allowed: ReadonlyMap<string, unknown> | undefined,
): string[] {
  const keys = new Set(current?.keys());
  if (allowed !== undefined) for (const key of allowed.keys()) keys.add(key);
  return [...keys].sort();
}

/**
 * Compares `current` against `allowed`; a missing entry counts as 0. `grown` holds the entries above
 * `allowed`, `shrunk` those below it, each sorted by file, then rule (code unit order). Works on
 * any two count maps: ESLint counts against a baseline, or one baseline against another.
 */
export function compareCounts(
  current: ViolationCounts,
  allowed: ViolationCounts,
): { readonly grown: readonly CountChange[]; readonly shrunk: readonly CountChange[] } {
  const grown: CountChange[] = [];
  const shrunk: CountChange[] = [];
  for (const file of sortedKeys(current, allowed)) {
    const now = current.get(file);
    const before = allowed.get(file);
    for (const rule of sortedKeys(now, before)) {
      const count = now?.get(rule) ?? 0;
      const limit = before?.get(rule) ?? 0;
      if (count > limit) grown.push({ file, rule, current: count, allowed: limit });
      else if (count < limit) shrunk.push({ file, rule, current: count, allowed: limit });
    }
  }
  return { grown, shrunk };
}

/** Every rule id `baseline` knows: a rule with a count in some file, or one under `cleared`. */
export function knownRules({ counts, cleared }: KnownCounts): Set<string> {
  return new Set([...countedRules(counts), ...cleared]);
}

/**
 * The `cleared` rules of the baseline that replaces `before` with `counts`: every rule `before`
 * knows that has no count left in `counts`. A rule stays known after its last violation is fixed,
 * so it can never come back as a new rule.
 */
export function clearedRules(before: KnownCounts, counts: ViolationCounts): Set<string> {
  const counted = countedRules(counts);
  return new Set([...knownRules(before)].filter((rule) => !counted.has(rule)));
}

/**
 * The rules `base` knows and `branch` does not, sorted by code unit. A baseline that drops a known
 * rule (from `cleared`, say) would let a later admission take it in as new.
 */
export function forgottenRules(base: KnownCounts, branch: KnownCounts): string[] {
  const kept = knownRules(branch);
  return [...knownRules(base)].filter((rule) => !kept.has(rule)).sort();
}

/** A rule that entered the baseline: its counts summed over the files that have one. */
export interface AdmittedRule {
  readonly rule: string;
  readonly count: number;
  readonly files: number;
}

/**
 * Splits `grown` (from `compareCounts`) by `known`, the rules of the reference baseline. The
 * changes of a rule `known` lacks are admitted, summed per rule and sorted by rule id (code unit
 * order); every change of a known rule is refused, in `grown`'s order. So admitting never raises a
 * count of a rule the reference baseline knows.
 */
export function admitNewRules(
  grown: readonly CountChange[],
  known: ReadonlySet<string>,
): { readonly admitted: readonly AdmittedRule[]; readonly refused: readonly CountChange[] } {
  const totals = new Map<string, { count: number; files: number }>();
  const refused: CountChange[] = [];
  for (const change of grown) {
    if (known.has(change.rule)) {
      refused.push(change);
      continue;
    }
    const total = totals.get(change.rule) ?? { count: 0, files: 0 };
    totals.set(change.rule, { count: total.count + change.current, files: total.files + 1 });
  }
  const admitted = [...totals]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([rule, total]) => ({ rule, ...total }));
  return { admitted, refused };
}
