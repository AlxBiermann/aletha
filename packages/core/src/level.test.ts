import { describe, expect, it } from "vitest";
import { evaluateLevels, levelTable, levelText, parseLevelTable } from "./index.ts";
import type { LevelEvaluation, SummaryRow } from "./index.ts";

/** This repository's row of 2026-11-25 at `06c3696` without a snapshot; `extra` overrides. */
function row(extra: Partial<SummaryRow> = {}): SummaryRow {
  return {
    date: "2026-11-25",
    window_days: 30,
    changes: 158,
    reverted: 0,
    reverts_unresolved: 0,
    revert_rate: 0,
    evidence_changes: 157,
    evidence_share: 0.9937,
    media_evidence_changes: 0,
    media_evidence_share: 0,
    ci_runs: null,
    ci_flaky_runs: null,
    flake_rate: null,
    lead_time_n: null,
    lead_time_p50_hours: null,
    lead_time_p90_hours: null,
    ci_minutes: null,
    ci_minutes_per_change: null,
    tokens_per_change: null,
    ...extra,
  };
}

/** A table in which every criterion is measured, one per level; level 4 has none. */
const measured = parseLevelTable({
  schema: 1,
  windowDays: 30,
  levels: [
    { level: 0, name: "Verified", unlocks: [], criteria: [criterion("evidence_changes", ">=", 1)] },
    { level: 1, name: "Guarded", unlocks: [], criteria: [criterion("evidence_share", ">=", 0.9)] },
    { level: 2, name: "Proven", unlocks: [], criteria: [criterion("flake_rate", "<", 0.02)] },
    { level: 3, name: "Parallel", unlocks: [], criteria: [criterion("revert_rate", "<=", 0.02)] },
    { level: 4, name: "Factory", unlocks: ["release fuzzing"], criteria: [] },
  ],
  demotion: { to: 1, when: [{ reads: "ci_minutes", op: ">", threshold: 100 }] },
});

function criterion(reads: string, op: string, threshold: number) {
  return { id: reads.replaceAll("_", "-"), text: reads, measure: { reads, op, threshold } };
}

/** A row that meets every criterion of `measured` and does not trigger its demotion. */
const allMet = row({ flake_rate: 0.0199, revert_rate: 0.02, ci_minutes: 100 });

/** `<id> <status> <value>` of the criterion `id`. */
function judged(evaluation: LevelEvaluation, id: string): string {
  const found = evaluation.levels
    .flatMap((level) => level.criteria)
    .find((candidate) => candidate.id === id);
  return `${id} ${String(found?.status)} ${String(found?.value)}`;
}

/** `<column> <status> <value>` of each demotion trigger. */
function triggers(evaluation: LevelEvaluation): string[] {
  return evaluation.demotion.triggers.map(
    (trigger) => `${trigger.reads} ${trigger.status} ${String(trigger.value)}`,
  );
}

describe("evaluateLevels", () => {
  it.each([
    ["null when level 0 is open", row({ ...allMet, evidence_changes: 0 }), null],
    ["0 when level 1 is open", row({ ...allMet, evidence_share: 0.8999 }), 0],
    ["1 when level 2 is open", row({ ...allMet, flake_rate: 0.02 }), 1],
    ["2 when level 3 is open", row({ ...allMet, revert_rate: 0.0201 }), 2],
    ["3 when every criterion is met: level 4 has no criteria and is never met", allMet, 3],
  ])("reaches %s", (_name, summary, reached) => {
    const evaluation = evaluateLevels(measured, summary);
    expect(evaluation.reached).toBe(reached);
    expect(evaluation.capped).toBe(false);
    expect(evaluation.levels[4]?.met).toBe(false);
  });

  it("does not count a met level above an open one", () => {
    const evaluation = evaluateLevels(measured, row({ ...allMet, evidence_share: 0.5 }));
    expect(evaluation.levels.map((level) => level.met)).toEqual([true, false, true, true, false]);
    expect(evaluation.reached).toBe(0);
  });

  it("judges the evidence share at its threshold: 0.9 met, 0.8999 open", () => {
    const table = levelTable();
    expect(judged(evaluateLevels(table, row({ evidence_share: 0.9 })), "evidence-share")).toBe(
      "evidence-share met 0.9",
    );
    expect(judged(evaluateLevels(table, row({ evidence_share: 0.8999 })), "evidence-share")).toBe(
      "evidence-share open 0.8999",
    );
  });

  it("judges a flake rate of exactly 2 %: the criterion open, the trigger not triggered", () => {
    const at = evaluateLevels(levelTable(), row({ flake_rate: 0.02 }));
    expect(judged(at, "flake-rate")).toBe("flake-rate open 0.02");
    expect(triggers(at)).toEqual(["revert_rate not triggered 0", "flake_rate not triggered 0.02"]);
    expect(at.demotion.triggered).toBe(false);

    const above = evaluateLevels(levelTable(), row({ flake_rate: 0.0201 }));
    expect(judged(above, "flake-rate")).toBe("flake-rate open 0.0201");
    expect(triggers(above)).toEqual(["revert_rate not triggered 0", "flake_rate triggered 0.0201"]);
    expect(above.demotion.triggered).toBe(true);

    const below = evaluateLevels(levelTable(), row({ flake_rate: 0.0199 }));
    expect(judged(below, "flake-rate")).toBe("flake-rate met 0.0199");
  });

  it("judges a revert rate of exactly 2 %: met and not triggered; 0.0201 open and triggered", () => {
    const at = evaluateLevels(levelTable(), row({ revert_rate: 0.02 }));
    expect(judged(at, "revert-rate")).toBe("revert-rate met 0.02");
    expect(at.demotion.triggered).toBe(false);

    const above = evaluateLevels(levelTable(), row({ revert_rate: 0.0201 }));
    expect(judged(above, "revert-rate")).toBe("revert-rate open 0.0201");
    expect(triggers(above)).toEqual([
      "revert_rate triggered 0.0201",
      "flake_rate not measured null",
    ]);
    expect(above.demotion.triggered).toBe(true);
  });

  it("reports an empty column as not measured: never met, never triggered", () => {
    const empty = row({ evidence_changes: null, revert_rate: null, flake_rate: null });
    const evaluation = evaluateLevels(levelTable(), empty);
    expect(judged(evaluation, "evidence-merged")).toBe("evidence-merged not measured null");
    expect(judged(evaluation, "revert-rate")).toBe("revert-rate not measured null");
    expect(evaluation.levels[3]?.met).toBe(false);
    expect(triggers(evaluation)).toEqual([
      "revert_rate not measured null",
      "flake_rate not measured null",
    ]);
    expect(evaluation.demotion.triggered).toBe(false);
  });

  it("reports a criterion without a measurement as not measured, whatever the row holds", () => {
    const evaluation = evaluateLevels(levelTable(), allMet);
    expect(judged(evaluation, "verify-skill-ran")).toBe("verify-skill-ran not measured null");
    expect(evaluation.levels.map((level) => level.met)).toEqual([false, false, false, true, false]);
    expect(evaluation.reached).toBeNull();
  });

  it("caps the reached level at the demotion target when a trigger holds", () => {
    const evaluation = evaluateLevels(measured, row({ ...allMet, ci_minutes: 100.1 }));
    expect(evaluation.levels.map((level) => level.met)).toEqual([true, true, true, true, false]);
    expect(evaluation.demotion).toMatchObject({ to: 1, triggered: true });
    expect(evaluation.reached).toBe(1);
    expect(evaluation.capped).toBe(true);
  });

  it("does not raise a level below the demotion target, and leaves none as none", () => {
    const low = evaluateLevels(measured, row({ ...allMet, evidence_share: 0, ci_minutes: 500 }));
    expect(low.reached).toBe(0);
    expect(low.capped).toBe(false);
    const none = evaluateLevels(measured, row({ ...allMet, evidence_changes: 0, ci_minutes: 500 }));
    expect(none.reached).toBeNull();
    expect(none.capped).toBe(false);
  });

  it("does not trigger without a measured trigger column", () => {
    const evaluation = evaluateLevels(measured, row({ ...allMet, ci_minutes: null }));
    expect(evaluation.demotion.triggered).toBe(false);
    expect(evaluation.reached).toBe(3);
  });
});

describe("levelText", () => {
  it("renders this repository's row of 2026-11-25, character for character", () => {
    const summary = row();
    expect(levelText(evaluateLevels(levelTable(), summary), summary)).toBe(
      [
        "2026-11-25: 30 days, 2026-10-27 to 2026-11-25, 158 changes",
        "level 0 Verified: 1 of 2 criteria met",
        "  [not measured] the verify skill ran end to end: no measurement defined",
        "  [met] first PR with evidence merged: evidence_changes 157 (needs >= 1)",
        "level 1 Guarded: 0 of 3 criteria met",
        "  [not measured] presets in baseline mode: no measurement defined",
        "  [not measured] stop gate active: no measurement defined",
        "  [not measured] required checks active: no measurement defined",
        "level 2 Proven: 1 of 3 criteria met",
        "  [met] evidence share ≥ 90 %: evidence_share 0.9937 (needs >= 0.9)",
        "  [not measured] ≥ 1 correction class enforced as a check: no measurement defined",
        "  [not measured] flake rate < 2 %: flake_rate is empty (needs < 0.02)",
        "level 3 Parallel: 1 of 1 criteria met; unlocks auto-merge on a path allowlist, parallel agents",
        "  [met] revert rate ≤ 2 % over 30 days: revert_rate 0.0000 (needs <= 0.02)",
        "level 4 Factory: no criteria defined; unlocks signal automations, release fuzzing",
        "reached: none (level 0 is open)",
        "demotion to level 2: not triggered (revert_rate 0.0000; flake_rate not measured)",
        "empty columns: `aletha metrics summary` with the same options says why",
      ].join("\n"),
    );
  });

  it("renders an open criterion and a triggered demotion, and no last line without an empty column", () => {
    const summary = row({
      date: "2026-03-01",
      window_days: 1,
      changes: 3,
      reverted: 1,
      revert_rate: 0.3333,
      evidence_changes: 0,
      evidence_share: 0,
      flake_rate: 0.02,
    });
    expect(levelText(evaluateLevels(levelTable(), summary), summary)).toBe(
      [
        "2026-03-01: 1 day, 2026-03-01 to 2026-03-01, 3 changes",
        "level 0 Verified: 0 of 2 criteria met",
        "  [not measured] the verify skill ran end to end: no measurement defined",
        "  [open] first PR with evidence merged: evidence_changes 0 (needs >= 1)",
        "level 1 Guarded: 0 of 3 criteria met",
        "  [not measured] presets in baseline mode: no measurement defined",
        "  [not measured] stop gate active: no measurement defined",
        "  [not measured] required checks active: no measurement defined",
        "level 2 Proven: 0 of 3 criteria met",
        "  [open] evidence share ≥ 90 %: evidence_share 0.0000 (needs >= 0.9)",
        "  [not measured] ≥ 1 correction class enforced as a check: no measurement defined",
        "  [open] flake rate < 2 %: flake_rate 0.0200 (needs < 0.02)",
        "level 3 Parallel: 0 of 1 criteria met; unlocks auto-merge on a path allowlist, parallel agents",
        "  [open] revert rate ≤ 2 % over 30 days: revert_rate 0.3333 (needs <= 0.02)",
        "level 4 Factory: no criteria defined; unlocks signal automations, release fuzzing",
        "reached: none (level 0 is open)",
        "demotion to level 2: triggered (revert_rate 0.3333 > 0.02; flake_rate 0.0200)",
      ].join("\n"),
    );
  });

  it("words the ticket's demotion example: one trigger holds, the other is not measured", () => {
    const summary = row({ revert_rate: 0.3333 });
    const text = levelText(evaluateLevels(levelTable(), summary), summary);
    expect(text.split("\n").at(-2)).toBe(
      "demotion to level 2: triggered (revert_rate 0.3333 > 0.02; flake_rate not measured)",
    );
  });

  it("names the reached level, and says when the demotion rule capped it", () => {
    const reached = levelText(evaluateLevels(measured, allMet), allMet).split("\n");
    expect(reached.at(-2)).toBe("reached: level 3 Parallel");
    expect(reached.at(-1)).toBe("demotion to level 1: not triggered (ci_minutes 100.0)");

    const hot = row({ ...allMet, ci_minutes: 100.1 });
    const capped = levelText(evaluateLevels(measured, hot), hot).split("\n");
    expect(capped.at(-2)).toBe("reached: level 1 Guarded (capped by the demotion rule)");
    expect(capped.at(-1)).toBe("demotion to level 1: triggered (ci_minutes 100.1 > 100)");
  });

  it("counts one change in the singular and never prints an empty count as zero", () => {
    const header = (summary: SummaryRow) =>
      levelText(evaluateLevels(levelTable(), summary), summary).split("\n")[0];
    expect(header(row({ changes: 1 }))).toBe(
      "2026-11-25: 30 days, 2026-10-27 to 2026-11-25, 1 change",
    );
    expect(header(row({ changes: null }))).toBe(
      "2026-11-25: 30 days, 2026-10-27 to 2026-11-25, changes not measured",
    );
  });
});
