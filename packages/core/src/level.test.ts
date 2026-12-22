import { describe, expect, it } from "vitest";
import capped from "../../../fixtures/level/json/capped.json" with { type: "json" };
import invalidKey from "../../../fixtures/level/json/invalid-unknown-key.json" with { type: "json" };
import invalidSchema from "../../../fixtures/level/json/invalid-schema.json" with { type: "json" };
import guarded from "../../../fixtures/level/json/guarded.json" with { type: "json" };
import notMeasured from "../../../fixtures/level/json/not-measured.json" with { type: "json" };
import open from "../../../fixtures/level/json/open.json" with { type: "json" };
import smallSample from "../../../fixtures/level/json/small-sample.json" with { type: "json" };
import {
  REPO_SIGNALS,
  SIGNAL_LIMITS,
  effectiveLevel,
  evaluateLevels,
  levelJson,
  levelJsonSchema,
  levelTable,
  levelText,
  parseLevelTable,
  withRequiredChecks,
} from "./index.ts";
import type {
  LevelEvaluation,
  LevelPolicy,
  LevelSignals,
  RepoSignal,
  RequiredChecks,
  SummaryRow,
} from "./index.ts";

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
    token_changes: 0,
    cost_per_change_usd: null,
    rounds_changes: null,
    break_changes: null,
    break_rate: null,
    red_rounds_per_change: null,
    baseline_violations: null,
    trust_changes: null,
    trust_sample: null,
    trust_rate: null,
    classes_enforced: null,
    enforce_days_p50: null,
    ...extra,
  };
}

/** Signals with `values` (the others 1); each detail is `<signal> detail`. */
function signals(values: Partial<Record<RepoSignal, number>> = {}): LevelSignals {
  const of = (name: RepoSignal) => ({ value: values[name] ?? 1, detail: `${name} detail` });
  return {
    "verified-features": of("verified-features"),
    "ratchet-baseline": of("ratchet-baseline"),
    "stop-hooks": of("stop-hooks"),
    "gate-workflows": of("gate-workflows"),
    "enforced-classes": of("enforced-classes"),
  };
}

/** This repository's signals at `f35f907`: 0, 0, 0, 0 and 5. */
const REPO = signals({
  "verified-features": 0,
  "ratchet-baseline": 0,
  "stop-hooks": 0,
  "gate-workflows": 0,
  "enforced-classes": 5,
});

/** A table with one criterion per level, a signal at level 0 and rates above; level 4 has none. */
const measured = parseLevelTable({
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
          id: "verified",
          text: "verified",
          measure: { signal: "verified-features", op: ">=", threshold: 2 },
        },
      ],
    },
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

/** A row that, with `TWO`, meets every criterion of `measured` and does not trigger its demotion. */
const allMet = row({ ci_runs: 40, flake_rate: 0.0199, revert_rate: 0.02, ci_minutes: 100 });
const TWO = signals({ "verified-features": 2 });

/** The text of `evaluation` on its row's day under `policy`. */
function textOf(evaluation: LevelEvaluation, summary: SummaryRow, policy: LevelPolicy = null) {
  return levelText(evaluation, summary, effectiveLevel({ evaluation, policy, on: summary.date }));
}

/** `<id> <status> <value>` of the criterion `id`. */
function judged(evaluation: LevelEvaluation, id: string): string {
  const found = evaluation.levels
    .flatMap((level) => level.criteria)
    .find((candidate) => candidate.id === id);
  return `${id} ${String(found?.status)} ${String(found?.value)}`;
}

/** The line `levelText` prints for the criterion whose text is `text`. */
function lineOf(summary: SummaryRow, text: string, read: LevelSignals | null = signals()) {
  const lines = textOf(evaluateLevels(levelTable(), summary, read), summary).split("\n");
  return lines.find((line) => line.includes(`] ${text}:`));
}

/** `<column> <status> <value>` of each demotion trigger. */
function triggers(evaluation: LevelEvaluation): string[] {
  return evaluation.demotion.triggers.map(
    (trigger) => `${trigger.reads} ${trigger.status} ${String(trigger.value)}`,
  );
}

describe("evaluateLevels", () => {
  it.each([
    ["null when level 0 is open", allMet, signals(), null],
    ["0 when level 1 is open", row({ ...allMet, evidence_share: 0.8999 }), TWO, 0],
    ["1 when level 2 is open", row({ ...allMet, flake_rate: 0.02 }), TWO, 1],
    ["2 when level 3 is open", row({ ...allMet, revert_rate: 0.0201 }), TWO, 2],
    ["3 when every criterion is met: level 4 has no criteria and is never met", allMet, TWO, 3],
  ])("reaches %s", (_name, summary, read, reached) => {
    const evaluation = evaluateLevels(measured, summary, read);
    expect(evaluation.reached).toBe(reached);
    expect(evaluation.capped).toBe(false);
    expect(evaluation.levels[4]?.met).toBe(false);
  });

  it("reaches level 3 of the built-in table with every signal at 1, and never level 4", () => {
    const summary = row({ ci_runs: 20, flake_rate: 0 });
    const evaluation = evaluateLevels(levelTable(), summary, signals());
    expect(evaluation.levels.map((level) => level.met)).toEqual([true, true, true, true, false]);
    expect(evaluation.reached).toBe(3);
  });

  it("does not count a met level above an open one", () => {
    const evaluation = evaluateLevels(measured, row({ ...allMet, evidence_share: 0.5 }), TWO);
    expect(evaluation.levels.map((level) => level.met)).toEqual([true, false, true, true, false]);
    expect(evaluation.reached).toBe(0);
  });

  it("judges a signal by its value against the threshold and carries its detail", () => {
    const criteria = (read: LevelSignals | null) =>
      evaluateLevels(measured, allMet, read).levels[0]?.criteria.map(
        ({ status, value, detail, smallSample }) => ({ status, value, detail, smallSample }),
      );
    const detail = "verified-features detail";
    expect(criteria(TWO)).toEqual([{ status: "met", value: 2, detail, smallSample: null }]);
    expect(criteria(signals())).toEqual([{ status: "open", value: 1, detail, smallSample: null }]);
    expect(criteria(null)).toEqual([
      { status: "not measured", value: null, detail: null, smallSample: null },
    ]);
  });

  it("leaves every signal criterion not measured when no tree was read", () => {
    const evaluation = evaluateLevels(levelTable(), row(), null);
    const statuses = evaluation.levels
      .flatMap((level) => level.criteria)
      .filter(({ measure }) => measure !== null && "signal" in measure)
      .map(({ id, status }) => `${id} ${status}`);
    expect(statuses).toEqual([
      "verify-skill-ran not measured",
      "presets-baseline not measured",
      "stop-gate not measured",
      "required-checks not measured",
      "correction-class-enforced not measured",
    ]);
    expect(evaluation.reached).toBeNull();
  });

  it("judges the evidence share at its threshold: 0.9 met, 0.8999 open", () => {
    const table = levelTable();
    const at = (share: number) =>
      judged(evaluateLevels(table, row({ evidence_share: share }), REPO), "evidence-share");
    expect(at(0.9)).toBe("evidence-share met 0.9");
    expect(at(0.8999)).toBe("evidence-share open 0.8999");
  });

  it("judges a flake rate of exactly 2 %: the criterion open, the trigger not triggered", () => {
    const flake = (rate: number) =>
      evaluateLevels(levelTable(), row({ ci_runs: 50, flake_rate: rate }), REPO);
    const at = flake(0.02);
    expect(judged(at, "flake-rate")).toBe("flake-rate open 0.02");
    expect(triggers(at)).toEqual(["revert_rate not triggered 0", "flake_rate not triggered 0.02"]);
    expect(at.demotion.triggered).toBe(false);

    const above = flake(0.0201);
    expect(judged(above, "flake-rate")).toBe("flake-rate open 0.0201");
    expect(triggers(above)).toEqual(["revert_rate not triggered 0", "flake_rate triggered 0.0201"]);
    expect(above.demotion.triggered).toBe(true);

    expect(judged(flake(0.0199), "flake-rate")).toBe("flake-rate met 0.0199");
  });

  it("judges a revert rate of exactly 2 %: met and not triggered; 0.0201 open and triggered", () => {
    const at = evaluateLevels(levelTable(), row({ revert_rate: 0.02 }), REPO);
    expect(judged(at, "revert-rate")).toBe("revert-rate met 0.02");
    expect(at.demotion.triggered).toBe(false);

    const above = evaluateLevels(levelTable(), row({ revert_rate: 0.0201 }), REPO);
    expect(judged(above, "revert-rate")).toBe("revert-rate open 0.0201");
    expect(triggers(above)).toEqual([
      "revert_rate triggered 0.0201",
      "flake_rate not measured null",
    ]);
    expect(above.demotion.triggered).toBe(true);
  });

  it("reports an empty column as not measured: never met, never triggered", () => {
    const empty = row({ evidence_changes: null, revert_rate: null, flake_rate: null });
    const evaluation = evaluateLevels(levelTable(), empty, REPO);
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
    const table = levelTable();
    const first = table.levels[0]?.criteria[0];
    if (first) first.measure = null;
    const evaluation = evaluateLevels(table, row(), signals());
    expect(judged(evaluation, "verify-skill-ran")).toBe("verify-skill-ran not measured null");
    expect(evaluation.reached).toBeNull();
  });

  it("caps the reached level at the demotion target when a trigger holds", () => {
    const evaluation = evaluateLevels(measured, row({ ...allMet, ci_minutes: 100.1 }), TWO);
    expect(evaluation.levels.map((level) => level.met)).toEqual([true, true, true, true, false]);
    expect(evaluation.demotion).toMatchObject({ to: 1, triggered: true });
    expect(evaluation.reached).toBe(1);
    expect(evaluation.capped).toBe(true);
  });

  it.each([
    ["no snapshot", null],
    ["a snapshot without the key", undefined],
    ["a ruleset hidden behind a 403", { branch: "main", checks: [], unread: ["ruleset" as const] }],
  ])("reaches level 3 on workflow files with %s, but assures level 0 only", (_name, required) => {
    const summary = row({ ci_runs: 40, flake_rate: 0.001 });
    const judge = (checks: RequiredChecks | null | undefined) =>
      evaluateLevels(levelTable(), summary, withRequiredChecks(signals(), checks));
    const evaluation = judge(required);
    expect([evaluation.reached, evaluation.assured]).toEqual([3, 0]);
    const policy = {
      level: { confirmed: 3, confirmedBy: "alex", confirmedAt: "2026-11-20" },
    };
    const inForce = effectiveLevel({ evaluation, policy, on: summary.date });
    expect(inForce.level).toBe(0);
    expect(inForce.requiredChecksUnread).toBe(evaluation.unread);
    expect(evaluation.unread).not.toBeNull();
    const checks = [{ context: "gate", integrationId: null, source: "ruleset" as const }];
    const read = judge({ branch: "main", checks, unread: [] });
    expect([read.reached, read.assured, read.unread]).toEqual([3, 3, null]);
  });

  it("does not raise a level below the demotion target, and leaves none as none", () => {
    const hot = { ...allMet, ci_minutes: 500 };
    const low = evaluateLevels(measured, row({ ...hot, evidence_share: 0 }), TWO);
    expect(low.reached).toBe(0);
    expect(low.capped).toBe(false);
    const none = evaluateLevels(measured, row(hot), signals());
    expect(none.reached).toBeNull();
    expect(none.capped).toBe(false);
  });

  it("does not trigger without a measured trigger column", () => {
    const evaluation = evaluateLevels(measured, row({ ...allMet, ci_minutes: null }), TWO);
    expect(evaluation.demotion.triggered).toBe(false);
    expect(evaluation.reached).toBe(3);
  });
});

describe("the minimum sample", () => {
  const share = "evidence share ≥ 90 %";

  it("holds a rate of 1.0000 over 19 changes open and meets it over 20", () => {
    const over = (changes: number) =>
      row({ changes, evidence_changes: changes, evidence_share: 1 });
    const small = evaluateLevels(levelTable(), over(19), signals());
    expect(judged(small, "evidence-share")).toBe("evidence-share open 1");
    expect(small.levels[2]?.criteria[0]?.smallSample).toEqual({
      column: "changes",
      value: 19,
      needs: 20,
    });
    expect(judged(small, "revert-rate")).toBe("revert-rate open 0");
    expect(lineOf(over(19), share)).toBe(
      `  [open] ${share}: sample too small: changes 19 (needs >= 20)`,
    );
    expect(lineOf(over(20), share)).toBe(`  [met] ${share}: evidence_share 1.0000 (needs >= 0.9)`);
  });

  it("holds an empty rate over 3 changes open, not `not measured`", () => {
    const summary = row({ changes: 3, evidence_share: null, revert_rate: null });
    const evaluation = evaluateLevels(levelTable(), summary, signals());
    expect(judged(evaluation, "evidence-share")).toBe("evidence-share open null");
    expect(lineOf(summary, share)).toBe(
      `  [open] ${share}: sample too small: changes 3 (needs >= 20)`,
    );
    expect(textOf(evaluation, summary)).toContain(
      "\ndemotion to level 2: not triggered (revert_rate sample too small; flake_rate not measured)\n",
    );
  });

  it("leaves the flake rate not measured while `ci_runs` is empty, and holds it open below 20 runs", () => {
    const flake = "flake rate < 2 %";
    expect(lineOf(row({ flake_rate: 0 }), flake)).toBe(
      `  [not measured] ${flake}: flake_rate is empty (needs < 0.02)`,
    );
    expect(lineOf(row({ ci_runs: 7, flake_rate: 0 }), flake)).toBe(
      `  [open] ${flake}: sample too small: ci_runs 7 (needs >= 20)`,
    );
    expect(lineOf(row({ ci_runs: 20, flake_rate: 0 }), flake)).toBe(
      `  [met] ${flake}: flake_rate 0.0000 (needs < 0.02)`,
    );
  });

  it("gives a count no sample: one change with evidence meets `evidence_changes >= 1`", () => {
    const summary = row({ changes: 1, evidence_changes: 1, evidence_share: 1 });
    expect(lineOf(summary, "first PR with evidence merged")).toBe(
      "  [met] first PR with evidence merged: evidence_changes 1 (needs >= 1)",
    );
  });

  it("does not let a trigger of 0.3333 over 3 changes hold, and lets it hold over 20", () => {
    const reverted = (changes: number) => row({ changes, reverted: 1, revert_rate: 0.3333 });
    const small = evaluateLevels(levelTable(), reverted(3), signals());
    expect(triggers(small)).toEqual([
      "revert_rate sample too small 0.3333",
      "flake_rate not measured null",
    ]);
    expect(small.demotion.triggered).toBe(false);
    expect(textOf(small, reverted(3))).toContain(
      "\ndemotion to level 2: not triggered (revert_rate sample too small; flake_rate not measured)\n",
    );
    const enough = evaluateLevels(levelTable(), reverted(20), signals());
    expect(triggers(enough)[0]).toBe("revert_rate triggered 0.3333");
    expect(enough.demotion.triggered).toBe(true);
  });

  it("reads the rule from the table: `minSample` 1 judges a rate over one change", () => {
    const table = { ...levelTable(), minSample: 1 };
    const summary = row({ changes: 1, evidence_changes: 1, evidence_share: 1 });
    expect(judged(evaluateLevels(table, summary, signals()), "evidence-share")).toBe(
      "evidence-share met 1",
    );
    const raised = { ...levelTable(), minSample: 159 };
    expect(judged(evaluateLevels(raised, row(), signals()), "revert-rate")).toBe(
      "revert-rate open 0",
    );
  });
});

describe("levelText", () => {
  const NONE = "in force: none (no level is confirmed in .aletha/policy.json)";
  const limits = [
    "repository signals are files at the judged commit; not shown:",
    ...REPO_SIGNALS.map((signal) => `  ${signal}: ${SIGNAL_LIMITS[signal]}`),
  ];

  it("renders this repository's row of 2026-11-25 with its signals, character for character", () => {
    const summary = row();
    expect(textOf(evaluateLevels(levelTable(), summary, REPO), summary)).toBe(
      [
        "2026-11-25: 30 days, 2026-10-27 to 2026-11-25, 158 changes",
        "level 0 Verified: 1 of 2 criteria met",
        "  [open] the verify skill ran end to end: verified-features 0 (needs >= 1): verified-features detail",
        "  [met] first PR with evidence merged: evidence_changes 157 (needs >= 1)",
        "level 1 Guarded: 0 of 3 criteria met",
        "  [open] presets in baseline mode: ratchet-baseline 0 (needs >= 1): ratchet-baseline detail",
        "  [open] stop gate active: stop-hooks 0 (needs >= 1): stop-hooks detail",
        "  [open] required checks active: gate-workflows 0 (needs >= 1): gate-workflows detail",
        "level 2 Proven: 2 of 3 criteria met",
        "  [met] evidence share ≥ 90 %: evidence_share 0.9937 (needs >= 0.9)",
        "  [met] ≥ 1 correction class enforced as a check: enforced-classes 5 (needs >= 1): enforced-classes detail",
        "  [not measured] flake rate < 2 %: flake_rate is empty (needs < 0.02)",
        "level 3 Parallel: 1 of 1 criteria met; unlocks auto-merge on a path allowlist, parallel agents",
        "  [met] revert rate ≤ 2 % over 30 days: revert_rate 0.0000 (needs <= 0.02)",
        "level 4 Factory: no criteria defined; unlocks signal automations, release fuzzing",
        "reached: none (level 0 is open)",
        NONE,
        "demotion to level 2: not triggered (revert_rate 0.0000; flake_rate not measured)",
        "empty columns: `aletha metrics summary` with the same options says why",
        ...limits,
      ].join("\n"),
    );
  });

  it("renders signals that were not read, a small sample and a triggered demotion; no signal lines, no empty column", () => {
    const summary = row({
      date: "2026-03-01",
      window_days: 1,
      changes: 3,
      reverted: 1,
      revert_rate: 0.3333,
      evidence_changes: 0,
      evidence_share: 0,
      ci_runs: 25,
      flake_rate: 0.04,
    });
    expect(textOf(evaluateLevels(levelTable(), summary, null), summary)).toBe(
      [
        "2026-03-01: 1 day, 2026-03-01 to 2026-03-01, 3 changes",
        "level 0 Verified: 0 of 2 criteria met",
        "  [not measured] the verify skill ran end to end: verified-features not read (needs >= 1)",
        "  [open] first PR with evidence merged: evidence_changes 0 (needs >= 1)",
        "level 1 Guarded: 0 of 3 criteria met",
        "  [not measured] presets in baseline mode: ratchet-baseline not read (needs >= 1)",
        "  [not measured] stop gate active: stop-hooks not read (needs >= 1)",
        "  [not measured] required checks active: gate-workflows not read (needs >= 1)",
        "level 2 Proven: 0 of 3 criteria met",
        "  [open] evidence share ≥ 90 %: sample too small: changes 3 (needs >= 20)",
        "  [not measured] ≥ 1 correction class enforced as a check: enforced-classes not read (needs >= 1)",
        "  [open] flake rate < 2 %: flake_rate 0.0400 (needs < 0.02)",
        "level 3 Parallel: 0 of 1 criteria met; unlocks auto-merge on a path allowlist, parallel agents",
        "  [open] revert rate ≤ 2 % over 30 days: sample too small: changes 3 (needs >= 20)",
        "level 4 Factory: no criteria defined; unlocks signal automations, release fuzzing",
        "reached: none (level 0 is open)",
        NONE,
        "demotion to level 2: triggered (revert_rate sample too small; flake_rate 0.0400 > 0.02)",
      ].join("\n"),
    );
  });

  it("names only the signals the table reads, each once, in table order", () => {
    const text = textOf(evaluateLevels(measured, allMet, TWO), allMet).split("\n");
    expect(text.slice(-2)).toEqual([
      "repository signals are files at the judged commit; not shown:",
      `  verified-features: ${SIGNAL_LIMITS["verified-features"]}`,
    ]);
    expect(text).toContain(
      "  [met] verified: verified-features 2 (needs >= 2): verified-features detail",
    );
  });

  it("names the reached level, and says when the demotion rule capped it", () => {
    const reached = textOf(evaluateLevels(measured, allMet, null), allMet).split("\n");
    expect(reached.slice(-3, -1)).toEqual(["reached: none (level 0 is open)", NONE]);
    expect(reached.at(-1)).toBe("demotion to level 1: not triggered (ci_minutes 100.0)");

    const met = textOf(evaluateLevels(measured, allMet, TWO), allMet).split("\n");
    expect(met.slice(-7, -3)).toEqual([
      "reached: level 3 Parallel",
      NONE,
      "proposed: level 3; the tech lead confirms it with this key in .aletha/policy.json:",
      '  "level": { "confirmed": 3, "confirmedBy": "<login>", "confirmedAt": "2026-11-25" }',
    ]);

    const hot = row({ ...allMet, ci_minutes: 100.1 });
    const capped = textOf(evaluateLevels(measured, hot, TWO), hot).split("\n");
    expect(capped.at(-5)).toBe("reached: level 1 Guarded (capped by the demotion rule)");
    expect(capped.at(-3)).toBe("demotion to level 1: triggered (ci_minutes 100.1 > 100)");
  });

  it("counts one change in the singular and never prints an empty count as zero", () => {
    const header = (summary: SummaryRow) =>
      textOf(evaluateLevels(levelTable(), summary, REPO), summary).split("\n")[0];
    expect(header(row({ changes: 1 }))).toBe(
      "2026-11-25: 30 days, 2026-10-27 to 2026-11-25, 1 change",
    );
    expect(header(row({ changes: null }))).toBe(
      "2026-11-25: 30 days, 2026-10-27 to 2026-11-25, changes not measured",
    );
  });
});

describe("levelJson", () => {
  const SNAPSHOT = "github snapshot: acme/widgets from 2026-10-01, fetched 2026-11-25T12:00:00Z";
  const flaky = { ci_runs: 50, flake_rate: 0.04 };

  /** A conformance case: what its file was made of. */
  interface Case {
    readonly row: SummaryRow;
    readonly signals: LevelSignals | null;
    readonly line: string | null;
    readonly table?: typeof measured;
    readonly policy?: LevelPolicy;
    readonly expected: unknown;
  }

  it.each<[string, Case]>([
    ["open: no level reached", { row: row(), signals: REPO, line: null, expected: open }],
    [
      "guarded: level 1 reached, the flake rate triggers the demotion",
      {
        row: row({ ...flaky, changes: 40 }),
        signals: signals(),
        line: SNAPSHOT,
        policy: {
          level: { confirmed: 2, confirmedBy: "alex", confirmedAt: "2026-11-20" },
        },
        expected: guarded,
      },
    ],
    [
      "capped: the demotion rule lowers the reached level (another table)",
      {
        row: row({ ...allMet, ci_minutes: 100.1 }),
        signals: TWO,
        line: SNAPSHOT,
        table: measured,
        policy: {
          overrides: [
            {
              rule: "level:3",
              grantedBy: "alex",
              grantedAt: "2026-11-20",
              until: "2026-12-01",
              reason: "release week",
              see: "docs/release.md",
            },
          ],
        },
        expected: capped,
      },
    ],
    [
      "small-sample: rates over 3 changes",
      {
        row: row({ ...flaky, changes: 3, evidence_share: null }),
        signals: REPO,
        line: SNAPSHOT,
        expected: smallSample,
      },
    ],
    [
      "not-measured: empty columns, no tree read",
      {
        row: row({ changes: null, window_days: null, date: "2026-03-01" }),
        signals: null,
        line: null,
        expected: notMeasured,
      },
    ],
  ])("prints the json conformance case %s", (_name, input) => {
    const { row: summary, table = levelTable(), policy = null, expected } = input;
    const evaluation = evaluateLevels(table, summary, input.signals);
    const effective = effectiveLevel({ evaluation, policy, on: summary.date });
    const json = levelJson(evaluation, summary, effective, input.line);
    expect(json).toBe(`${JSON.stringify(expected, null, 2)}\n`);
    expect(levelJsonSchema.parse(expected)).toEqual(expected);
  });

  it.each([
    ["an unknown key", invalidKey, ["levels", 0, "criteria", 0]],
    ["another schema number", invalidSchema, ["schema"]],
  ])("the json schema refuses %s", (_name, input, path) => {
    expect(levelJsonSchema.safeParse(input).error?.issues.map((issue) => issue.path)).toEqual([
      path,
    ]);
  });
});
