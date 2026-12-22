/**
 * The JSON of `aletha level --format json` (#649): its schema and the document of one evaluation.
 * Rendered from the evaluation the text is rendered from, so the two cannot disagree. A change of
 * a key or its meaning gets a new `schema` number. Conformance cases: `fixtures/level/json/`.
 */
import { z } from "zod";
import { levelWindow } from "./level.ts";
import type { EffectiveLevel } from "./level-effective.ts";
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

const levelNumber = z.number().int().nonnegative();

/** The level in force on `date` (`EffectiveLevel`): what an automation asks for. */
const inForce = z.strictObject({
  /** Null when no level is in force. */
  level: levelNumber.nullable(),
  /** One line of text; its wording may change. */
  why: z.string().min(1),
  /** The confirmation in `.aletha/policy.json` at the judged commit; null without one. */
  confirmed: z
    .strictObject({ level: levelNumber, by: z.string().min(1), at: z.iso.date() })
    .nullable(),
  /** The override that raised the level; `until` is its last day. Null when none did. */
  override: z
    .strictObject({
      level: levelNumber,
      grantedBy: z.string().min(1),
      grantedAt: z.iso.date(),
      until: z.iso.date(),
      reason: z.string().min(1),
      see: z.string().min(1),
    })
    .nullable(),
  /** The level to confirm next; null without one and while the demotion rule is triggered. */
  proposed: levelNumber.nullable(),
  /** Why the required checks were not read; `level` then does not count them. Null when read. */
  requiredChecksUnread: z.string().min(1).nullable(),
});

/** The document `aletha level --format json` prints. */
export const levelJsonSchema = z.strictObject({
  schema: z.literal(2),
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
  inForce,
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

function inForceJson(effective: EffectiveLevel): LevelJson["inForce"] {
  const { level: raisedTo, why, confirmed, override, proposed, requiredChecksUnread } = effective;
  return {
    level: raisedTo,
    why,
    confirmed:
      confirmed === null
        ? null
        : { level: confirmed.confirmed, by: confirmed.confirmedBy, at: confirmed.confirmedAt },
    override:
      override === null || raisedTo === null
        ? null
        : {
            level: raisedTo,
            grantedBy: override.grantedBy,
            grantedAt: override.grantedAt,
            until: override.until,
            reason: override.reason,
            see: override.see,
          },
    proposed,
    requiredChecksUnread,
  };
}

/**
 * `evaluation` as the text of its JSON document, two-space indent and a final newline. `row` is
 * the row it was computed from, `effective` the level in force it gives, `githubSnapshot` the
 * snapshot's line, or null without one.
 */
export function levelJson(
  evaluation: LevelEvaluation,
  row: SummaryRow,
  effective: EffectiveLevel,
  githubSnapshot: string | null,
): string {
  const { days, start } = levelWindow(evaluation, row);
  const { levels, reached, capped, demotion, signalLimits } = evaluation;
  const document: LevelJson = {
    schema: 2,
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
    inForce: inForceJson(effective),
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
