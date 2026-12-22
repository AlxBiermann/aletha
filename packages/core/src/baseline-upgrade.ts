import { z } from "zod";
import type { LintReport } from "./baseline-admit.ts";
import { compareValues, valueChanges } from "./baseline-values.ts";
import {
  RatchetInputError,
  clearedRules,
  compareCounts,
  knownRules,
  parseBaseline,
  parseWith,
} from "./baseline.ts";
import type { Baseline, CountChange } from "./baseline.ts";
import { GATE_CONFIG_PATH } from "./gate-config.ts";
import { PACKAGE_MANAGERS } from "./init-detect.ts";
import { RATCHET_ESLINT_CONFIG_PATH } from "./init-gate.ts";
import { LINT_PRESET_ROWS } from "./lint-preset-rows.ts";
import { matchingFiles } from "./policy-paths.ts";

export const UPGRADE_PATH = ".aletha/ratchet-upgrade.json";
export const UPGRADE_MAX_BYTES = 4 * 1024 * 1024;

// The gate's admission folder is not a wildcard here: only the exact files the presets use, and
// the files a preset names by a glob (every `Cargo.toml`).
const pins = [
  RATCHET_ESLINT_CONFIG_PATH,
  "package.json",
  ...Object.values(PACKAGE_MANAGERS).flatMap(({ lockfiles }) => lockfiles),
  ...Object.values(LINT_PRESET_ROWS).flatMap(({ configs, steps, also }) => [
    ...configs.map(({ path }) => path),
    ...[...steps, ...(also ? [also.step] : [])].flatMap(({ admission }) => admission),
  ]),
];
const globs = pins.filter((path) => path.includes("*"));
const paths = new Set(pins.filter((path) => !path.includes("*")));

// A preset can pin a plugin in the gate itself. Reviewing the gate is never a config-only upgrade.
paths.delete(GATE_CONFIG_PATH);

/** A glob's file as git names it: no empty, `.` or `..` segment. */
function isPin(path: string): boolean {
  if (paths.has(path)) return true;
  const named = path.split("/").every((segment) => !/^\.{0,2}$/.test(segment));
  return named && matchingFiles([path], globs).length > 0;
}

const oid = z
  .string()
  .regex(/^(?!0+$)[0-9a-f]{40}(?:[0-9a-f]{24})?$/, "expected a full Git object id");
const change = z.strictObject({
  path: z.string().refine(isPin, "not a ratchet config or linter pin"),
  blob: oid,
});
const proposal = z.strictObject({
  schema: z.literal(1),
  from: oid,
  reason: z.string().regex(/\S/, "give a nonblank reason"),
  changes: z.array(change).min(1),
  static: z.unknown().optional(),
  exec: z.unknown().optional(),
});

function refuse(message: string): never {
  throw new RatchetInputError([message]);
}

function measured(base: Baseline): LintReport {
  if (base.values === null)
    refuse("expected schema 2; migrate the baseline separately with --measure");
  return { counts: base.counts, values: base.values };
}

function snapshot(input: unknown, name: string): LintReport {
  try {
    const parsed = parseBaseline(input);
    if (parsed.cleared.size > 0) refuse("a scratch snapshot cannot have cleared rules");
    return measured(parsed);
  } catch (error) {
    if (!(error instanceof RatchetInputError)) throw error;
    throw new RatchetInputError(error.issues.map((issue) => `${name}: ${issue}`));
  }
}

function checkBefore(base: LintReport, before: LintReport): void {
  const counts = compareCounts(before.counts, base.counts);
  const values = valueChanges(before.values, base.values);
  const mismatch = counts.grown[0] ?? counts.shrunk[0] ?? values.grown[0] ?? values.shrunk[0];
  if (mismatch !== undefined) {
    refuse(
      `--before differs from the base at ${mismatch.file}: ${mismatch.rule}; rerun all old tools or lower slack separately`,
    );
  }
}

type Entries<T> = ReadonlyMap<string, ReadonlyMap<string, T>>;

/** A file can occur in both rows; a rule id cannot, even in different files. */
function union<T>(left: Entries<T>, right: Entries<T>): Entries<T> {
  const result = new Map(left);
  for (const [file, rules] of right) {
    const other = left.get(file);
    result.set(file, other === undefined ? rules : new Map([...other, ...rules]));
  }
  return result;
}

function combined(first: LintReport | undefined, second: LintReport | undefined): LintReport {
  if (first === undefined) return second ?? refuse("give at least one phase: --static or --exec");
  if (second === undefined) return first;
  const rules = knownRules({ counts: first.counts, cleared: new Set() });
  for (const entries of second.counts.values()) {
    for (const rule of entries.keys()) {
      if (rules.has(rule)) refuse(`rule ${rule} occurs in both static and exec`);
    }
  }
  return { counts: union(first.counts, second.counts), values: union(first.values, second.values) };
}

/** Both lists descend. Consume each old value exactly once, including duplicates. */
function extraValues(now: readonly number[], old: readonly number[], where: string): number[] {
  let matched = 0;
  const extra: number[] = [];
  for (const value of now) {
    if (value === old[matched]) matched++;
    else extra.push(value);
  }
  if (matched !== old.length) refuse(`${where}: a grown count must retain every old measurement`);
  return extra;
}

interface Addition extends CountChange {
  readonly measurements: readonly number[];
}

function additions(base: Baseline, next: LintReport): Addition[] {
  const old = measured(base);
  const { grown } = compareCounts(next.counts, old.counts);
  const known = knownRules(base);
  for (const [file, rules] of next.values) {
    for (const [rule, list] of rules) {
      const limit = old.values.get(file)?.get(rule) ?? [];
      if (list.length <= limit.length && !compareValues(list, limit).fits) {
        refuse(`${file}: ${rule}: existing measured value grew`);
      }
    }
  }
  if (!grown.some(({ rule }) => known.has(rule))) {
    refuse("no count of a known rule rose; use --admit-new-rules for new rules alone");
  }
  return grown.map((count) => {
    const { file, rule } = count;
    const list = next.values.get(file)?.get(rule) ?? [];
    const limit = old.values.get(file)?.get(rule) ?? [];
    return { ...count, measurements: extraValues(list, limit, `${file}: ${rule}`) };
  });
}

/** Read the same bounded document the planner emits. Git must independently bind it to the base. */
export function parseBaselineUpgrade(text: string, base: Baseline) {
  if (
    text.length > UPGRADE_MAX_BYTES ||
    new TextEncoder().encode(text).length > UPGRADE_MAX_BYTES
  ) {
    refuse(`proposal exceeds ${String(UPGRADE_MAX_BYTES)} bytes`);
  }
  const record = parseWith(proposal, JSON.parse(text));
  const { from, reason, changes } = record;
  let previous = "";
  for (const { path, blob } of changes) {
    if (path <= previous) refuse("changes must have unique paths in sorted order");
    if (blob.length !== from.length)
      refuse(`${path}: blob and commit must use the same hash format`);
    previous = path;
  }
  const first = record.static === undefined ? undefined : snapshot(record.static, "static");
  const second = record.exec === undefined ? undefined : snapshot(record.exec, "exec");
  const next = combined(first, second);
  const target: Baseline = { schema: 2, ...next, cleared: clearedRules(base, next.counts) };
  return {
    from,
    reason,
    changes,
    static: first,
    exec: second,
    target,
    additions: additions(base, next),
  };
}

/** Compare all of the old run (except historical cleared rules), then validate the exact output. */
export function planBaselineUpgrade(
  base: Baseline,
  before: unknown,
  candidate: Omit<z.input<typeof proposal>, "schema">,
) {
  checkBefore(measured(base), snapshot(before, "--before"));
  const text = `${JSON.stringify({ schema: 1, ...candidate }, null, 2)}\n`;
  const { additions } = parseBaselineUpgrade(text, base);
  return { text, additions };
}
