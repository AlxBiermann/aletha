import { describe, expect, it } from "vitest";
import { LevelTableError, RATE_SAMPLES, levelTable, parseLevelTable } from "./index.ts";

/** The lines `parseLevelTable` refuses `input` with. */
function issuesOf(input: unknown): readonly string[] {
  try {
    parseLevelTable(input);
  } catch (error) {
    if (error instanceof LevelTableError) {
      expect(error.message).toBe(error.issues.join("\n"));
      return error.issues;
    }
    throw error;
  }
  return [];
}

/** A measure whose `reads`, `signal` and `op` are plain strings, so a test can break them. */
interface PlainMeasure {
  reads?: string;
  signal?: string;
  op: string;
  threshold: number;
}

/** The level table as plain data. */
interface PlainTable {
  schema: number;
  windowDays: number;
  minSample: number;
  levels: {
    level: number;
    name: string;
    unlocks: string[];
    criteria: { id: string; text: string; measure: PlainMeasure | null }[];
  }[];
  demotion: { to: number; when: PlainMeasure[] };
}

/** The built-in table as plain data. */
function plainTable(): PlainTable {
  return levelTable();
}

/** The built-in table, changed by `change`. */
function changed(change: (table: PlainTable) => void): PlainTable {
  const table = plainTable();
  change(table);
  return table;
}

/** The measure of the built-in table's only level 3 criterion, `revert_rate <= 0.02`. */
function revertMeasure(table: PlainTable): PlainMeasure {
  const measure = table.levels[3]?.criteria[0]?.measure;
  if (!measure) throw new Error("the built-in table has no level 3 measure");
  return measure;
}

/** The measure of the built-in table's first criterion, `verified-features >= 1`. */
function verifyMeasure(table: PlainTable): PlainMeasure {
  const measure = table.levels[0]?.criteria[0]?.measure;
  if (!measure) throw new Error("the built-in table has no level 0 measure");
  return measure;
}

describe("levelTable", () => {
  it("holds the five confirmed levels, the 30-day period, the minimum sample of 20 and the demotion to level 2", () => {
    const table = levelTable();
    expect(table.schema).toBe(1);
    expect(table.windowDays).toBe(30);
    expect(table.minSample).toBe(20);
    expect(table.levels.map((level) => `${String(level.level)} ${level.name}`)).toEqual([
      "0 Verified",
      "1 Guarded",
      "2 Proven",
      "3 Parallel",
      "4 Factory",
    ]);
    expect(table.levels.map((level) => level.unlocks)).toEqual([
      [],
      [],
      [],
      ["auto-merge on a path allowlist", "parallel agents"],
      ["signal automations", "release fuzzing"],
    ]);
    expect(table.demotion).toEqual({
      to: 2,
      when: [
        { reads: "revert_rate", op: ">", threshold: 0.02 },
        { reads: "flake_rate", op: ">", threshold: 0.02 },
      ],
    });
  });

  it("measures four criteria by a column and five by a signal, and gives level 4 none", () => {
    const measures = levelTable().levels.map((level) =>
      level.criteria.map((criterion) => {
        const measure = criterion.measure;
        if (measure === null) return `${criterion.id}: none`;
        const source = "signal" in measure ? `signal ${measure.signal}` : measure.reads;
        return `${criterion.id}: ${source} ${measure.op} ${String(measure.threshold)}`;
      }),
    );
    expect(measures).toEqual([
      ["verify-skill-ran: signal verified-features >= 1", "evidence-merged: evidence_changes >= 1"],
      [
        "presets-baseline: signal ratchet-baseline >= 1",
        "stop-gate: signal stop-hooks >= 1",
        "required-checks: signal gate-workflows >= 1",
      ],
      [
        "evidence-share: evidence_share >= 0.9",
        "correction-class-enforced: signal enforced-classes >= 1",
        "flake-rate: flake_rate < 0.02",
      ],
      ["revert-rate: revert_rate <= 0.02"],
      [],
    ]);
  });

  it("gives every rate its sample and no count one", () => {
    expect(RATE_SAMPLES).toEqual({
      revert_rate: "changes",
      evidence_share: "changes",
      media_evidence_share: "changes",
      ci_minutes_per_change: "changes",
      flake_rate: "ci_runs",
      lead_time_p50_hours: "lead_time_n",
      lead_time_p90_hours: "lead_time_n",
      trust_rate: "trust_sample",
    });
  });

  it("returns a fresh copy per call", () => {
    const first = levelTable();
    first.windowDays = 7;
    expect(levelTable().windowDays).toBe(30);
  });
});

describe("parseLevelTable", () => {
  it("accepts the built-in table and returns it unchanged", () => {
    expect(parseLevelTable(plainTable())).toEqual(levelTable());
  });

  it("accepts a column in place of a signal, a signal in place of a column, `null` and a different threshold and sample", () => {
    const table = changed((draft) => {
      const first = draft.levels[0]?.criteria[0];
      if (first) first.measure = { reads: "changes", op: ">", threshold: 0 };
      const second = draft.levels[0]?.criteria[1];
      if (second) second.measure = { signal: "stop-hooks", op: ">", threshold: 1 };
      const third = draft.levels[1]?.criteria[0];
      if (third) third.measure = null;
      revertMeasure(draft).threshold = 0.05;
      draft.minSample = 1;
    });
    const parsed = parseLevelTable(table);
    expect(parsed.levels[0]?.criteria.map((criterion) => criterion.measure)).toEqual([
      { reads: "changes", op: ">", threshold: 0 },
      { signal: "stop-hooks", op: ">", threshold: 1 },
    ]);
    expect(parsed.levels[1]?.criteria[0]?.measure).toBeNull();
    expect(parsed.levels[3]?.criteria[0]?.measure?.threshold).toBe(0.05);
    expect(parsed.minSample).toBe(1);
  });

  it.each([
    ["an unknown key of the table", { ...plainTable(), maxSample: 5 }, "maxSample: unknown key"],
    [
      "a table without `minSample`",
      Object.fromEntries(Object.entries(plainTable()).filter(([key]) => key !== "minSample")),
      "minSample: required",
    ],
    [
      "a signal the product does not have",
      changed((draft) => {
        verifyMeasure(draft).signal = "ruleset";
      }),
      "levels.0.criteria.0.measure.signal: `ruleset` is no repository signal (verified-features, ratchet-baseline, stop-hooks, gate-workflows, enforced-classes)",
    ],
    [
      "a measure with both `reads` and `signal`",
      changed((draft) => {
        verifyMeasure(draft).reads = "changes";
      }),
      "levels.0.criteria.0.measure: holds both `reads` and `signal`: a criterion is measured by a column or by a repository signal, not by both",
    ],
    [
      "a measure with neither `reads` nor `signal`",
      changed((draft) => {
        Reflect.deleteProperty(verifyMeasure(draft), "signal");
      }),
      "levels.0.criteria.0.measure: needs `reads` (a column of `metrics summary`) or `signal` (a repository signal)",
    ],
    [
      "a demotion trigger that reads a signal",
      changed((draft) => {
        const trigger = draft.demotion.when[0];
        if (trigger) Object.assign(trigger, { signal: "stop-hooks" });
      }),
      "demotion.when.0.signal: unknown key",
    ],
    [
      "an unknown key of a criterion",
      changed((draft) => {
        Object.assign(draft.levels[0]?.criteria[0] ?? {}, { signal: "x" });
      }),
      "levels.0.criteria.0.signal: unknown key",
    ],
    [
      "an unknown key of a measure",
      changed((draft) => {
        Object.assign(revertMeasure(draft), { minSample: 5 });
      }),
      "levels.3.criteria.0.measure.minSample: unknown key",
    ],
    [
      "an unknown key of a level",
      changed((draft) => {
        Object.assign(draft.levels[4] ?? {}, { period: 30 });
      }),
      "levels.4.period: unknown key",
    ],
    [
      "an unknown key of the demotion rule",
      changed((draft) => {
        Object.assign(draft.demotion, { autoMerge: false });
      }),
      "demotion.autoMerge: unknown key",
    ],
    [
      "a negative level number",
      changed((draft) => {
        const first = draft.levels[0];
        if (first) first.level = -1;
      }),
      "levels.0.level: must be 0: levels are numbered 0, 1, 2, … in order",
    ],
    [
      "a negative demotion target",
      changed((draft) => {
        draft.demotion.to = -1;
      }),
      "demotion.to: -1 is no level of the table",
    ],
    [
      "a text of blanks only",
      changed((draft) => {
        const criterion = draft.levels[2]?.criteria[1];
        if (criterion) criterion.text = "  ";
      }),
      "levels.2.criteria.1.text: must be one line of text without blanks around it",
    ],
    [
      "a text with a line break",
      changed((draft) => {
        const criterion = draft.levels[2]?.criteria[1];
        if (criterion) criterion.text = "flake rate\n< 2 %";
      }),
      "levels.2.criteria.1.text: must be one line of text without blanks around it",
    ],
    [
      "a name with a line break",
      changed((draft) => {
        const level = draft.levels[2];
        if (level) level.name = "Proven\nParallel";
      }),
      "levels.2.name: must be one line of text without blanks around it",
    ],
    [
      "an empty unlocks entry",
      changed((draft) => {
        draft.levels[3]?.unlocks.push("");
      }),
      "levels.3.unlocks.2: must be one line of text without blanks around it",
    ],
    [
      "a level number that skips one",
      changed((draft) => {
        const last = draft.levels[4];
        if (last) last.level = 5;
      }),
      "levels.4.level: must be 4: levels are numbered 0, 1, 2, … in order",
    ],
    [
      "an id used twice in the table",
      changed((draft) => {
        revertMeasure(draft);
        const criterion = draft.levels[3]?.criteria[0];
        if (criterion) criterion.id = "stop-gate";
      }),
      "levels.3.criteria.0.id: `stop-gate` is used twice in the table",
    ],
    [
      "an id that is not kebab-case",
      changed((draft) => {
        const criterion = draft.levels[1]?.criteria[1];
        if (criterion) criterion.id = "Stop_Gate";
      }),
      "levels.1.criteria.1.id: must be kebab-case",
    ],
    [
      "a column `metrics summary` does not have",
      changed((draft) => {
        revertMeasure(draft).reads = "bug_rate";
      }),
      "levels.3.criteria.0.measure.reads: `bug_rate` is no column of `metrics summary`",
    ],
    [
      "`date` as column",
      changed((draft) => {
        revertMeasure(draft).reads = "date";
      }),
      "levels.3.criteria.0.measure.reads: `date` is no measured value of `metrics summary`",
    ],
    [
      "`window_days` as column of a demotion trigger",
      changed((draft) => {
        const trigger = draft.demotion.when[1];
        if (trigger) trigger.reads = "window_days";
      }),
      "demotion.when.1.reads: `window_days` is no measured value of `metrics summary`",
    ],
    [
      "a criterion that reads token cost",
      changed((draft) => {
        revertMeasure(draft).reads = "tokens_per_change";
      }),
      "levels.3.criteria.0.measure.reads: no level criterion reads token cost (#256)",
    ],
    [
      "a demotion trigger that reads token cost",
      changed((draft) => {
        const trigger = draft.demotion.when[0];
        if (trigger) trigger.reads = "tokens_per_change";
      }),
      "demotion.when.0.reads: no level criterion reads token cost (#256)",
    ],
    [
      "a criterion that reads the cost per change",
      changed((draft) => {
        revertMeasure(draft).reads = "cost_per_change_usd";
      }),
      "levels.3.criteria.0.measure.reads: no level criterion reads token cost (#256)",
    ],
    [
      "a demotion trigger that reads the changes with tokens",
      changed((draft) => {
        const trigger = draft.demotion.when[0];
        if (trigger) trigger.reads = "token_changes";
      }),
      "demotion.when.0.reads: no level criterion reads token cost (#256)",
    ],
    [
      "a demotion target that is no level of the table",
      changed((draft) => {
        draft.demotion.to = 7;
      }),
      "demotion.to: 7 is no level of the table",
    ],
  ])("refuses %s with the exact line", (_name, table, line) => {
    expect(issuesOf(table)).toEqual([line]);
  });

  it.each([
    ["`schema` 2", { ...plainTable(), schema: 2 }, "schema: "],
    [
      "an empty name",
      changed((draft) => {
        const level = draft.levels[2];
        if (level) level.name = "";
      }),
      "levels.2.name: ",
    ],
    [
      "an empty text",
      changed((draft) => {
        const criterion = draft.levels[2]?.criteria[1];
        if (criterion) criterion.text = "";
      }),
      "levels.2.criteria.1.text: ",
    ],
    [
      "an unknown op",
      changed((draft) => {
        revertMeasure(draft).op = "==";
      }),
      "levels.3.criteria.0.measure.op: ",
    ],
    [
      "a negative threshold",
      changed((draft) => {
        revertMeasure(draft).threshold = -0.01;
      }),
      "levels.3.criteria.0.measure.threshold: ",
    ],
    [
      "a threshold that is not finite",
      changed((draft) => {
        revertMeasure(draft).threshold = Number.POSITIVE_INFINITY;
      }),
      "levels.3.criteria.0.measure.threshold: ",
    ],
    [
      "an unknown op of a signal measure",
      changed((draft) => {
        verifyMeasure(draft).op = "=";
      }),
      "levels.0.criteria.0.measure.op: ",
    ],
    [
      "a negative threshold of a signal measure",
      changed((draft) => {
        verifyMeasure(draft).threshold = -1;
      }),
      "levels.0.criteria.0.measure.threshold: ",
    ],
    ["`minSample` 0", { ...plainTable(), minSample: 0 }, "minSample: "],
    ["`minSample` 1.5", { ...plainTable(), minSample: 1.5 }, "minSample: "],
    ["`minSample` as text", { ...plainTable(), minSample: "20" }, "minSample: "],
    ["`windowDays` 0", { ...plainTable(), windowDays: 0 }, "windowDays: "],
    ["`windowDays` 1.5", { ...plainTable(), windowDays: 1.5 }, "windowDays: "],
    ["`windowDays` 3661", { ...plainTable(), windowDays: 3661 }, "windowDays: "],
    [
      "an empty `demotion.when`",
      changed((draft) => {
        draft.demotion.when = [];
      }),
      "demotion.when: ",
    ],
  ])("refuses %s, naming its key path", (_name, table, path) => {
    const issues = issuesOf(table);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.startsWith(path)).toBe(true);
  });

  it("refuses level numbers out of order, naming each level that is out of place", () => {
    const table = changed((draft) => {
      draft.levels.splice(0, 2, ...draft.levels.slice(0, 2).reverse());
    });
    expect(issuesOf(table)).toEqual([
      "levels.0.level: must be 0: levels are numbered 0, 1, 2, … in order",
      "levels.1.level: must be 1: levels are numbered 0, 1, 2, … in order",
    ]);
  });

  it("refuses a table without levels, naming `levels` and the demotion target it leaves", () => {
    const issues = issuesOf({ ...plainTable(), levels: [] });
    expect(issues).toHaveLength(2);
    expect(issues[0]?.startsWith("levels: ")).toBe(true);
    expect(issues[1]).toBe("demotion.to: 2 is no level of the table");
  });

  it("refuses a table that is no object at the root", () => {
    expect(issuesOf(null)).toHaveLength(1);
    expect(issuesOf(null)[0]?.startsWith("(root): ")).toBe(true);
  });
});
