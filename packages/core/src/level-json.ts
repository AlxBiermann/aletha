/**
 * The JSON of `aletha level --format json` (#649): its schema and the document of one evaluation.
 * Rendered from the evaluation the text is rendered from, so the two cannot disagree. A change of
 * a key or its meaning gets a new `schema` number. Conformance cases: `fixtures/level/json/`.
 */
import { z } from "zod";
import { levelWindow } from "./level.ts";
import type { CriterionResult, LevelEvaluation } from "./level.ts";
import type { SummaryRow } from "./metrics-summary.ts";

const op = z.enum([">=", "<=", "<", ">"]);

/** A column of `aletha metrics summary`, or a repository signal. */
const measure = z.union([
  z.strictObject({ reads: z.string().min(1), op, threshold: z.number() }),
  z.strictObject({ signal: z.string().min(1), op, threshold: z.number() }),
]);

const criterion = z.strictObject({
  id: z.string().min(1),
  text: z.string().min(1),
  measure: measure.nullable(),
  status: z.enum(["met", "open", "not measured"]),
  /** The column's or the signal's value; rates are fractions with four decimals. */
  value: z.number().nullable(),
  /** Set when the criterion is open because its rate rests on fewer than `needs`. */
  smallSample: z
    .strictObject({ column: z.string().min(1), value: z.number(), needs: z.number() })
    .nullable(),
  /** The signal's one line; null for a column. */
  detail: z.string().nullable(),
});

const level = z.strictObject({
  level: z.number().int().nonnegative(),
  name: z.string().min(1),
  unlocks: z.array(z.string().min(1)),
  met: z.boolean(),
  criteria: z.array(criterion),
});

const trigger = z.strictObject({
  reads: z.string().min(1),
  op,
  threshold: z.number(),
  status: z.enum(["triggered", "not triggered", "not measured", "sample too small"]),
  value: z.number().nullable(),
});

/** The document `aletha level --format json` prints. */
export const levelJsonSchema = z.strictObject({
  schema: z.literal(1),
  /** The judged day, in UTC, and the window that ends on it. */
  date: z.iso.date(),
  windowDays: z.number().int().positive(),
  windowStart: z.iso.date(),
  /** The merged changes in the window; null when not measured. */
  changes: z.number().int().nonnegative().nullable(),
  /** The line that names the `--github` snapshot; null without one. */
  githubSnapshot: z.string().min(1).nullable(),
  levels: z.array(level),
  /** The highest level met together with every level below it; null when level 0 is open. */
  reached: z.number().int().nonnegative().nullable(),
  /** Whether the demotion rule lowered `reached`. */
  capped: z.boolean(),
  demotion: z.strictObject({
    to: z.number().int().nonnegative(),
    triggered: z.boolean(),
    triggers: z.array(trigger),
  }),
  /** Per signal that was read, what it does not show. */
  signalLimits: z.record(z.string(), z.string()),
});

export type LevelJson = z.infer<typeof levelJsonSchema>;

function criterionJson(judged: CriterionResult): LevelJson["levels"][number]["criteria"][number] {
  const { id, text, measure: measured, status, value, smallSample, detail } = judged;
  return { id, text, measure: measured, status, value, smallSample, detail };
}

/**
 * `evaluation` as the text of its JSON document, two-space indent and a final newline. `row` is
 * the row it was computed from, `githubSnapshot` the snapshot's line, or null without one.
 */
export function levelJson(
  evaluation: LevelEvaluation,
  row: SummaryRow,
  githubSnapshot: string | null,
): string {
  const { days, start } = levelWindow(evaluation, row);
  const { levels, reached, capped, demotion, signalLimits } = evaluation;
  const document: LevelJson = {
    schema: 1,
    date: row.date,
    windowDays: days,
    windowStart: start,
    changes: row.changes,
    githubSnapshot,
    levels: levels.map((judged) => ({
      level: judged.level,
      name: judged.name,
      unlocks: [...judged.unlocks],
      met: judged.met,
      criteria: judged.criteria.map(criterionJson),
    })),
    reached,
    capped,
    demotion: {
      to: demotion.to,
      triggered: demotion.triggered,
      triggers: demotion.triggers.map(({ reads, op: compared, threshold, status, value }) => ({
        reads,
        op: compared,
        threshold,
        status,
        value,
      })),
    },
    signalLimits: { ...signalLimits },
  };
  return `${JSON.stringify(document, null, 2)}\n`;
}
