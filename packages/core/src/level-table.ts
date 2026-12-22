import { z } from "zod";
import { issueLines } from "./github-snapshot.ts";
import { SUMMARY_COLUMNS } from "./metrics-summary.ts";
import type { SummaryColumn } from "./metrics-summary.ts";
import { REPO_SIGNALS } from "./repo-signals.ts";
import type { RepoSignal } from "./repo-signals.ts";

// K-1 maturity levels as data: the table the owner confirmed on 2026-11-25 (#23), written in
// `docs/architecture/maturity-levels.md`, and its schema. `level.ts` judges a row of
// `metrics summary` and the repository signals of one tree against it. Pure.

/** Columns of `metrics summary` that are no measured value of the repository. */
const NOT_A_MEASUREMENT = ["date", "window_days"] as const;

/** The columns of token cost: no level depends on them (#256; filled from usage files, #636). */
const TOKEN_COST = ["tokens_per_change", "token_changes", "cost_per_change_usd"] as const;

/** A column a criterion or a demotion trigger may read. */
export type LevelColumn = Exclude<
  SummaryColumn,
  (typeof NOT_A_MEASUREMENT)[number] | (typeof TOKEN_COST)[number]
>;

/** A text `levelText` prints on one line: not blank, no line break, no blanks around it. */
const oneLine = z
  .string()
  .regex(/^\S(.*\S)?$/u, "must be one line of text without blanks around it");

const readsSchema = z.string().transform((value, context): LevelColumn => {
  const refuse = (message: string) => {
    context.addIssue({ code: "custom", message });
    return z.NEVER;
  };
  if ((TOKEN_COST as readonly string[]).includes(value)) {
    return refuse("no level criterion reads token cost (#256)");
  }
  if ((NOT_A_MEASUREMENT as readonly string[]).includes(value)) {
    return refuse(`\`${value}\` is no measured value of \`metrics summary\``);
  }
  if (!(SUMMARY_COLUMNS as readonly string[]).includes(value)) {
    return refuse(`\`${value}\` is no column of \`metrics summary\``);
  }
  return value as LevelColumn;
});

const opSchema = z.enum([">=", "<=", "<", ">"]);
const thresholdSchema = z.number().min(0);

/** `<column> <op> <threshold>`: rates are fractions, as `metrics summary` prints them. */
const measureSchema = z.strictObject({
  reads: readsSchema,
  op: opSchema,
  threshold: thresholdSchema,
});

const signalSchema = z.string().transform((value, context): RepoSignal => {
  const signal = REPO_SIGNALS.find((name) => name === value);
  if (signal !== undefined) return signal;
  context.addIssue({
    code: "custom",
    message: `\`${value}\` is no repository signal (${REPO_SIGNALS.join(", ")})`,
  });
  return z.NEVER;
});

/** One comparison of a summary column with a threshold. */
export type LevelMeasure = z.infer<typeof measureSchema>;

/** One comparison of a repository signal's value (`repoSignals`) with a threshold. */
export interface SignalMeasure {
  signal: RepoSignal;
  op: LevelMeasure["op"];
  threshold: number;
}

/**
 * What a criterion is measured by: a column (`reads`) or a repository signal (`signal`), exactly
 * one of the two. A demotion trigger reads a column only (`measureSchema`).
 */
const criterionMeasureSchema = z
  .strictObject({
    reads: readsSchema.optional(),
    signal: signalSchema.optional(),
    op: opSchema,
    threshold: thresholdSchema,
  })
  .transform(({ reads, signal, op, threshold }, context): LevelMeasure | SignalMeasure => {
    if (reads !== undefined && signal === undefined) return { reads, op, threshold };
    if (signal !== undefined && reads === undefined) return { signal, op, threshold };
    context.addIssue({
      code: "custom",
      message:
        reads === undefined
          ? "needs `reads` (a column of `metrics summary`) or `signal` (a repository signal)"
          : "holds both `reads` and `signal`: a criterion is measured by a column or by a repository signal, not by both",
    });
    return z.NEVER;
  });

const criterionSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "must be kebab-case"),
  text: oneLine,
  measure: criterionMeasureSchema.nullable(),
});

/**
 * The sample of each column that is a rate: the column that counts what it is a rate of. A rate
 * over fewer than the table's `minSample` of them meets no criterion and triggers no demotion.
 * The counts themselves (`changes`, `evidence_changes`, …) have no sample.
 */
export const RATE_SAMPLES: Readonly<Partial<Record<LevelColumn, LevelColumn>>> = {
  revert_rate: "changes",
  evidence_share: "changes",
  media_evidence_share: "changes",
  ci_minutes_per_change: "changes",
  flake_rate: "ci_runs",
  lead_time_p50_hours: "lead_time_n",
  lead_time_p90_hours: "lead_time_n",
  trust_rate: "trust_sample",
};

const levelSchema = z.strictObject({
  level: z.number(),
  name: oneLine,
  unlocks: z.array(oneLine),
  criteria: z.array(criterionSchema),
});

type Issues = z.core.$RefinementCtx;
type ParsedLevels = readonly z.infer<typeof levelSchema>[];

/** Level numbers are `0, 1, 2, …` in order. */
function checkLevelNumbers(levels: ParsedLevels, context: Issues): void {
  levels.forEach((level, index) => {
    if (level.level === index) return;
    context.addIssue({
      code: "custom",
      path: ["levels", index, "level"],
      message: `must be ${String(index)}: levels are numbered 0, 1, 2, … in order`,
    });
  });
}

/** A criterion `id` is used once in the whole table. */
function checkCriterionIds(levels: ParsedLevels, context: Issues): void {
  const seen = new Set<string>();
  levels.forEach((level, index) => {
    level.criteria.forEach((criterion, position) => {
      if (seen.has(criterion.id)) {
        context.addIssue({
          code: "custom",
          path: ["levels", index, "criteria", position, "id"],
          message: `\`${criterion.id}\` is used twice in the table`,
        });
      }
      seen.add(criterion.id);
    });
  });
}

const tableSchema = z
  .strictObject({
    schema: z.literal(1),
    windowDays: z.number().int().min(1).max(3660),
    minSample: z.number().int().min(1),
    levels: z.array(levelSchema).min(1),
    demotion: z.strictObject({
      to: z.number(),
      when: z.array(measureSchema).min(1),
    }),
  })
  .superRefine((table, context) => {
    checkLevelNumbers(table.levels, context);
    checkCriterionIds(table.levels, context);
    if (!table.levels.some((level) => level.level === table.demotion.to)) {
      context.addIssue({
        code: "custom",
        path: ["demotion", "to"],
        message: `${String(table.demotion.to)} is no level of the table`,
      });
    }
  });

/** What a criterion is measured by: a summary column or a repository signal. */
export type CriterionMeasure = LevelMeasure | SignalMeasure;
/** One criterion of a level; `measure` is `null` when no measurement is defined. */
export type LevelCriterion = z.infer<typeof criterionSchema>;
/** One maturity level. */
export type Level = z.infer<typeof levelSchema>;
/**
 * The level table: the levels in order, the period they are judged over, the smallest sample a
 * rate is judged from (`minSample`, see `RATE_SAMPLES`), the demotion rule.
 */
export type LevelTable = z.infer<typeof tableSchema>;

/** Invalid level table; `issues` holds one `<dotted.key.path>: <message>` line per problem. */
export class LevelTableError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "LevelTableError";
    this.issues = issues;
  }
}

/** Validates a level table; throws a `LevelTableError` naming each key path. */
export function parseLevelTable(input: unknown): LevelTable {
  const result = tableSchema.safeParse(input);
  if (result.success) return result.data;
  throw new LevelTableError(issueLines(result.error.issues));
}

/**
 * The confirmed table. A different threshold is a change of one number here and of the table in
 * `docs/architecture/maturity-levels.md`. The five signal criteria read `repoSignals`
 * (`docs/architecture/level-signals.md`): met there means the files are in the judged tree.
 */
const LEVEL_TABLE = {
  schema: 1,
  windowDays: 30,
  minSample: 20,
  levels: [
    {
      level: 0,
      name: "Verified",
      unlocks: [],
      criteria: [
        {
          id: "verify-skill-ran",
          text: "the verify skill ran end to end",
          measure: { signal: "verified-features", op: ">=", threshold: 1 },
        },
        {
          id: "evidence-merged",
          text: "first PR with evidence merged",
          measure: { reads: "evidence_changes", op: ">=", threshold: 1 },
        },
      ],
    },
    {
      level: 1,
      name: "Guarded",
      unlocks: [],
      criteria: [
        {
          id: "presets-baseline",
          text: "presets in baseline mode",
          measure: { signal: "ratchet-baseline", op: ">=", threshold: 1 },
        },
        {
          id: "stop-gate",
          text: "stop gate active",
          measure: { signal: "stop-hooks", op: ">=", threshold: 1 },
        },
        {
          id: "required-checks",
          text: "required checks active",
          measure: { signal: "gate-workflows", op: ">=", threshold: 1 },
        },
      ],
    },
    {
      level: 2,
      name: "Proven",
      unlocks: [],
      criteria: [
        {
          id: "evidence-share",
          text: "evidence share ≥ 90 %",
          measure: { reads: "evidence_share", op: ">=", threshold: 0.9 },
        },
        {
          id: "correction-class-enforced",
          text: "≥ 1 correction class enforced as a check",
          measure: { signal: "enforced-classes", op: ">=", threshold: 1 },
        },
        {
          id: "flake-rate",
          text: "flake rate < 2 %",
          measure: { reads: "flake_rate", op: "<", threshold: 0.02 },
        },
      ],
    },
    {
      level: 3,
      name: "Parallel",
      unlocks: ["auto-merge on a path allowlist", "parallel agents"],
      criteria: [
        {
          id: "revert-rate",
          text: "revert rate ≤ 2 % over 30 days",
          measure: { reads: "revert_rate", op: "<=", threshold: 0.02 },
        },
      ],
    },
    {
      level: 4,
      name: "Factory",
      unlocks: ["signal automations", "release fuzzing"],
      criteria: [],
    },
  ],
  demotion: {
    to: 2,
    when: [
      { reads: "revert_rate", op: ">", threshold: 0.02 },
      { reads: "flake_rate", op: ">", threshold: 0.02 },
    ],
  },
};

/** The built-in level table, checked by its own schema; a fresh copy per call. */
export function levelTable(): LevelTable {
  return parseLevelTable(LEVEL_TABLE);
}
