import { z } from "zod";

/** Repo-relative path of the correction queue. */
export const CORRECTIONS_PATH = ".trellis/corrections.jsonl";

/**
 * Reserved class of a collected signal nobody has classified yet; the `correct` skill or a human
 * gives it a real class or `DISMISSED`.
 */
export const UNCLASSIFIED = "unclassified";

/** Reserved class of a signal judged not to be a correction; it stays queued so `collect` skips it. */
export const DISMISSED = "dismissed";

const RESERVED_CLASSES: ReadonlySet<string> = new Set([UNCLASSIFIED, DISMISSED]);

const CLASS_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const DATE_MESSAGE = "must be a YYYY-MM-DD date";
const CLASS_MESSAGE = "must be kebab-case (a-z, 0-9, -)";
const SOURCE_MESSAGE = "must be a non-empty PR, issue, or commit URL";
const NOTE_MESSAGE = "must be a non-empty string";
const RULE_MESSAGE = 'must be null or the enforcer (for example "gate:lint")';

/** True for a real calendar date written `YYYY-MM-DD`. */
export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// The same constraints and messages as the Stage 0 check `tools/gate/checks/corrections.mjs`;
// `fixtures/corrections/cases.json` pins both to the same verdicts. Unknown keys are allowed there
// and dropped here.
const correctionSchema = z.object({
  date: z.string({ error: DATE_MESSAGE }).refine(isIsoDate, DATE_MESSAGE),
  class: z.string({ error: CLASS_MESSAGE }).regex(CLASS_PATTERN, CLASS_MESSAGE),
  source: z
    .string({ error: SOURCE_MESSAGE })
    .refine((value) => value.trim() !== "", SOURCE_MESSAGE),
  note: z.string({ error: NOTE_MESSAGE }).refine((value) => value.trim() !== "", NOTE_MESSAGE),
  rule: z.string({ error: RULE_MESSAGE }).nullable(),
});

/** One line of `.trellis/corrections.jsonl`. */
export type Correction = z.infer<typeof correctionSchema>;

/**
 * One problem: `line` is the 1-based queue line (`null` for a single entry), `key` the entry key
 * (`null` when the line as a whole is wrong).
 */
export interface CorrectionIssue {
  readonly line: number | null;
  readonly key: string | null;
  readonly message: string;
}

/** Invalid queue or entry; `issues` holds one problem per line and key. */
export class CorrectionError extends Error {
  readonly issues: readonly CorrectionIssue[];

  constructor(issues: readonly CorrectionIssue[]) {
    super(issues.map(formatCorrectionIssue).join("\n"));
    this.name = "CorrectionError";
    this.issues = issues;
  }
}

/** `line <n>: <key>: <message>`, leaving out what the issue does not have. */
export function formatCorrectionIssue({ line, key, message }: CorrectionIssue): string {
  return [line === null ? null : `line ${String(line)}`, key, message]
    .filter((part) => part !== null)
    .join(": ");
}

/** Issues of one parsed queue entry, at most one per key, in schema order. */
function entryIssues(input: unknown, line: number | null): CorrectionIssue[] {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return [{ line, key: null, message: "must be a JSON object" }];
  }
  const result = correctionSchema.safeParse(input);
  if (result.success) return [];
  const seen = new Set<string>();
  const issues: CorrectionIssue[] = [];
  for (const issue of result.error.issues) {
    const key = issue.path.map(String).join(".");
    if (seen.has(key)) continue;
    seen.add(key);
    issues.push({ line, key, message: issue.message });
  }
  return issues;
}

/** Validates one entry (parsed JSON); throws a `CorrectionError` naming each invalid key. */
export function parseCorrection(input: unknown): Correction {
  const issues = entryIssues(input, null);
  if (issues.length > 0) throw new CorrectionError(issues);
  return correctionSchema.parse(input);
}

/**
 * Parses the queue text: one JSON object per line, no empty line, no line equal to an earlier one
 * (a union merge of two branches that added the same line); CRLF and a missing final newline are
 * accepted, an empty text is an empty queue. Throws a `CorrectionError` naming every invalid line
 * and key; a duplicate names the line it repeats.
 */
export function parseCorrectionQueue(text: string): Correction[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  const entries: Correction[] = [];
  const issues: CorrectionIssue[] = [];
  const firstLine = new Map<string, number>();
  lines.forEach((raw, index) => {
    const line = index + 1;
    if (raw.trim() === "") {
      issues.push({ line, key: null, message: "empty line; one JSON object per line" });
      return;
    }
    const first = firstLine.get(raw);
    if (first !== undefined) {
      issues.push({
        line,
        key: null,
        message: `duplicate of line ${String(first)}; delete one of them`,
      });
      return;
    }
    firstLine.set(raw, line);
    let input: unknown;
    try {
      input = JSON.parse(raw) as unknown;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      issues.push({ line, key: null, message: `invalid JSON (${reason})` });
      return;
    }
    const lineIssues = entryIssues(input, line);
    if (lineIssues.length > 0) issues.push(...lineIssues);
    else entries.push(correctionSchema.parse(input));
  });
  if (issues.length > 0) throw new CorrectionError(issues);
  return entries;
}

/** One queue line with its newline, keys in the order the `correct` skill shows. */
export function serializeCorrection({ date, class: kind, source, note, rule }: Correction): string {
  return `${JSON.stringify({ date, class: kind, source, note, rule })}\n`;
}

/**
 * The text to append to a queue whose current text is `existing` so that it ends with `entries`:
 * a newline first when the last line lacks one. Empty when there is nothing to append.
 */
export function queueAppendix(existing: string, entries: readonly Correction[]): string {
  if (entries.length === 0) return "";
  const separator = existing === "" || existing.endsWith("\n") ? "" : "\n";
  return separator + entries.map(serializeCorrection).join("");
}

/** The `candidates` whose `source` is neither in `queued` nor earlier among the candidates. */
export function newCorrections(
  queued: readonly Correction[],
  candidates: readonly Correction[],
): Correction[] {
  const sources = new Set(queued.map(({ source }) => source));
  return candidates.filter(({ source }) => {
    if (sources.has(source)) return false;
    sources.add(source);
    return true;
  });
}

/** A class the report lists and how many entries it has. */
export interface ClassCount {
  readonly class: string;
  readonly count: number;
}

/**
 * Classes with at least two entries, none of them enforced (`rule: null`): the ones the `correct`
 * skill turns into a ticket. Most entries first, then by class name. The reserved classes
 * `UNCLASSIFIED` and `DISMISSED` are never listed, however many entries they have.
 */
export function unenforcedClasses(entries: readonly Correction[]): ClassCount[] {
  const byClass = new Map<string, { count: number; enforced: boolean }>();
  for (const entry of entries) {
    if (RESERVED_CLASSES.has(entry.class)) continue;
    const current = byClass.get(entry.class) ?? { count: 0, enforced: false };
    current.count += 1;
    current.enforced ||= entry.rule !== null;
    byClass.set(entry.class, current);
  }
  return [...byClass]
    .filter(([, { count, enforced }]) => count >= 2 && !enforced)
    .map(([name, { count }]) => ({ class: name, count }))
    .sort((a, b) => b.count - a.count || (a.class < b.class ? -1 : a.class > b.class ? 1 : 0));
}

/** How many entries still wait for triage: those with the class `UNCLASSIFIED`. */
export function awaitingTriage(entries: readonly Correction[]): number {
  return entries.filter((entry) => entry.class === UNCLASSIFIED).length;
}
