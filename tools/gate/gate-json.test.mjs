// Drift guard for this repo's `.trellis/gate.json` (#245): the product gate config must mirror
// Stage 0's `CHECKS`, one row per check that only names it, so a gate run over the config can never
// lose a check `pnpm gate` has or run it in the other phase. Since #381 a row runs the judge's
// Stage 0 runner against the judged tree (`rowCommand`): never `tools/` of its working directory,
// which under `trellis gate run --root` is the judged tree.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CHECKS } from "./run.mjs";
import { ROOT } from "../lib/sh.mjs";

const CONFIG_FILE = ".trellis/gate.json";
// Pinned here: the values of Stage 0's stop hook, whose logic #246 replaced with the product's.
/** Stage 0's stop-hook limit for the whole gate, in seconds (`GATE_TIMEOUT_MS` before #246). */
const BUDGET_SECONDS = 150;
/** Stage 0's stop-hook next step (before #246), with the product's `{issue}` placeholder. */
const STOP_NEXT =
  'Fix the cause, then finish with `node tools/ticket.mjs ship`. Blocked on a human decision: `node tools/ticket.mjs block {issue} "<question>"`.';
/**
 * This repo's hand-over step (#379): the reason of the stop hook's last red round ends with it,
 * so every hand-over ends in a decision the owner can answer. `stop.rounds` stays unset, so the
 * product's 3 rounds apply (PRD H-1).
 */
const STOP_HANDOFF =
  'Round {rounds} and the gate is still red: stop fixing and run `node tools/ticket.mjs block {issue} "<what each round tried; what is still red; what you need decided>"`.';
/** `stop` exactly, keys in this order and no others. */
const STOP = { next: STOP_NEXT, handoff: STOP_HANDOFF };
const CONFIG_KEYS = ["schema", "budgetSeconds", "checks", "stop"];
const ROW_KEYS = ["id", "phase", "run", "fix"];

/**
 * The command of check `id`'s row: the judge's runner (`TRELLIS_GATE_JUDGE`, the directory the
 * product runs from) prints that check's own output for the judged tree (`TRELLIS_GATE_ROOT`).
 * Without `--root` both are the working directory, so the stop hook judges what it judged before.
 */
const rowCommand = (id) =>
  `node "$TRELLIS_GATE_JUDGE/tools/gate/run.mjs" --row ${id} --root "$TRELLIS_GATE_ROOT"`;

const show = (value) => (value === undefined ? "(none)" : String(value));

/** The row that mirrors Stage 0 check `check`. Pure. */
function mirrorRow(check) {
  const row = {
    id: check.id,
    phase: check.phase,
    run: rowCommand(check.id),
  };
  return check.fix ? { ...row, fix: check.fix } : row;
}

/** Problems of one row against the Stage 0 check of its id. Pure. */
function rowProblems(row, check) {
  const expected = mirrorRow(check);
  const unexpected = Object.keys(row).filter((key) => !ROW_KEYS.includes(key));
  return [
    ...unexpected.map((key) => `row ${check.id}: unexpected key ${key}`),
    ...["phase", "run", "fix"]
      .filter((key) => row[key] !== expected[key])
      .map(
        (key) => `row ${check.id}: ${key} ${show(row[key])}, Stage 0 has ${show(expected[key])}`,
      ),
  ];
}

/** Problems of the row list against `checks`: missing, extra, duplicate or reordered ids. Pure. */
function idProblems(rowIds, ids) {
  const problems = [
    ...ids.filter((id) => !rowIds.includes(id)).map((id) => `no row for Stage 0 check ${id}`),
    ...rowIds
      .filter((id) => !ids.includes(id))
      .map((id) => `row ${id}: no Stage 0 check of that id`),
    ...rowIds.filter((id, i) => rowIds.indexOf(id) !== i).map((id) => `row ${id}: listed twice`),
  ];
  if (problems.length === 0 && rowIds.join() !== ids.join()) {
    problems.push(`rows in order ${rowIds.join(", ")}, Stage 0 has ${ids.join(", ")}`);
  }
  return problems;
}

/** Problems of the keys around the rows: schema, budget, `stop`, no other keys. Pure. */
function frameProblems(config) {
  const problems = Object.keys(config)
    .filter((key) => !CONFIG_KEYS.includes(key))
    .map((key) => `unexpected key ${key}`);
  if (config.schema !== 1) problems.push(`schema ${show(config.schema)}, expected 1`);
  if (config.budgetSeconds !== BUDGET_SECONDS) {
    problems.push(
      `budgetSeconds ${show(config.budgetSeconds)}, Stage 0's stop hook allows ${BUDGET_SECONDS}`,
    );
  }
  if (JSON.stringify(config.stop) !== JSON.stringify(STOP)) {
    problems.push(`stop ${JSON.stringify(config.stop)}, expected ${JSON.stringify(STOP)}`);
  }
  return problems;
}

/** Every way `config` differs from a mirror of `checks`; empty when it mirrors them. Pure. */
function gateJsonProblems(config, checks) {
  const rows = Array.isArray(config.checks) ? config.checks : [];
  const ids = checks.map((check) => check.id);
  const rowProblemsById = rows
    .filter((row) => ids.includes(row.id))
    .flatMap((row) =>
      rowProblems(
        row,
        checks.find((check) => check.id === row.id),
      ),
    );
  return [
    ...frameProblems(config),
    ...idProblems(
      rows.map((row) => row.id),
      ids,
    ),
    ...rowProblemsById,
  ];
}

/** A config that mirrors `checks`, as the rejecting cases start from. Pure. */
function mirror(checks) {
  return {
    schema: 1,
    budgetSeconds: BUDGET_SECONDS,
    checks: checks.map(mirrorRow),
    stop: { ...STOP },
  };
}

/** `mirror(CHECKS)` with the row of `id` passed through `edit`. */
function withRow(id, edit) {
  const config = mirror(CHECKS);
  return { ...config, checks: config.checks.map((row) => (row.id === id ? edit(row) : row)) };
}

describe(`${CONFIG_FILE} mirrors Stage 0's CHECKS`, () => {
  it(`this repo's ${CONFIG_FILE} has one row per check, in order, with its phase and fix`, () => {
    const config = JSON.parse(readFileSync(join(ROOT, CONFIG_FILE), "utf8"));
    expect(gateJsonProblems(config, CHECKS)).toEqual([]);
  });

  it("a mirror built from CHECKS passes, so each rejecting case below fails for its own edit", () => {
    expect(gateJsonProblems(mirror(CHECKS), CHECKS)).toEqual([]);
  });
});

describe("rejecting cases", () => {
  it("a Stage 0 check without its row: removed from the config", () => {
    const config = mirror(CHECKS);
    config.checks = config.checks.filter((row) => row.id !== "lint");
    expect(gateJsonProblems(config, CHECKS)).toEqual(["no row for Stage 0 check lint"]);
  });

  it("a Stage 0 check without its row: added to CHECKS", () => {
    const added = [...CHECKS, { id: "dead-code", phase: "static", fix: "remove it" }];
    expect(gateJsonProblems(mirror(CHECKS), added)).toEqual(["no row for Stage 0 check dead-code"]);
  });

  it("a row without its Stage 0 check", () => {
    const config = mirror(CHECKS);
    config.checks.push({ id: "nope", phase: "static", run: rowCommand("nope") });
    expect(gateJsonProblems(config, CHECKS)).toEqual(["row nope: no Stage 0 check of that id"]);
  });

  it("a row listed twice", () => {
    const config = mirror(CHECKS);
    config.checks.push(mirrorRow(CHECKS[0]));
    expect(gateJsonProblems(config, CHECKS)).toEqual(["row format: listed twice"]);
  });

  it("a reordered row", () => {
    const config = mirror(CHECKS);
    const [first, second, ...rest] = config.checks;
    config.checks = [second, first, ...rest];
    const ids = CHECKS.map((check) => check.id);
    const swapped = [ids[1], ids[0], ...ids.slice(2)];
    expect(gateJsonProblems(config, CHECKS)).toEqual([
      `rows in order ${swapped.join(", ")}, Stage 0 has ${ids.join(", ")}`,
    ]);
  });

  it("a row in the other phase", () => {
    const config = withRow("test", (row) => ({ ...row, phase: "static" }));
    expect(gateJsonProblems(config, CHECKS)).toEqual(["row test: phase static, Stage 0 has exec"]);
  });

  it("a Stage 0 check that changes phase", () => {
    const changed = CHECKS.map((check) =>
      check.id === "secrets" ? { ...check, phase: "exec" } : check,
    );
    expect(gateJsonProblems(mirror(CHECKS), changed)).toEqual([
      "row secrets: phase static, Stage 0 has exec",
    ]);
  });

  it("a row without its phase, which the product would read as exec", () => {
    const config = withRow("format", (row) =>
      Object.fromEntries(Object.entries(row).filter(([key]) => key !== "phase")),
    );
    expect(gateJsonProblems(config, CHECKS)).toEqual([
      "row format: phase (none), Stage 0 has static",
    ]);
  });

  it("a row whose command does more than name its check", () => {
    const config = withRow("lint", (row) => ({ ...row, run: "true" }));
    expect(gateJsonProblems(config, CHECKS)).toEqual([
      `row lint: run true, Stage 0 has ${rowCommand("lint")}`,
    ]);
  });

  it("a row in the old form, which nests Stage 0's report and runs the judged tree's tools/", () => {
    const old = "node tools/gate/run.mjs --only lint";
    const config = withRow("lint", (row) => ({ ...row, run: old }));
    expect(gateJsonProblems(config, CHECKS)).toEqual([
      `row lint: run ${old}, Stage 0 has ${rowCommand("lint")}`,
    ]);
  });

  it("a row that runs tools/ relative to its working directory, the judged tree under --root", () => {
    const relative = 'node tools/gate/run.mjs --row lint --root "$TRELLIS_GATE_ROOT"';
    const config = withRow("lint", (row) => ({ ...row, run: relative }));
    expect(gateJsonProblems(config, CHECKS)).toEqual([
      `row lint: run ${relative}, Stage 0 has ${rowCommand("lint")}`,
    ]);
  });

  it("a row that runs the judge's runner without --root, which judges the judge's own tree", () => {
    const own = 'node "$TRELLIS_GATE_JUDGE/tools/gate/run.mjs" --row lint';
    const config = withRow("lint", (row) => ({ ...row, run: own }));
    expect(gateJsonProblems(config, CHECKS)).toEqual([
      `row lint: run ${own}, Stage 0 has ${rowCommand("lint")}`,
    ]);
  });

  it("a fix that differs from Stage 0's, or one Stage 0 does not have", () => {
    const changed = withRow("lint", (row) => ({ ...row, fix: "ignore it" }));
    expect(gateJsonProblems(changed, CHECKS)).toEqual([
      `row lint: fix ignore it, Stage 0 has ${CHECKS.find((check) => check.id === "lint").fix}`,
    ]);
    const added = withRow("typecheck", (row) => ({ ...row, fix: "x" }));
    expect(gateJsonProblems(added, CHECKS)).toEqual(["row typecheck: fix x, Stage 0 has (none)"]);
    const dropped = withRow("skills", (row) =>
      Object.fromEntries(Object.entries(row).filter(([key]) => key !== "fix")),
    );
    expect(gateJsonProblems(dropped, CHECKS)).toEqual([
      "row skills: fix (none), Stage 0 has correct the SKILL.md frontmatter",
    ]);
  });

  it("a row that narrows its check with files", () => {
    const config = withRow("lint", (row) => ({ ...row, files: ["packages/**"] }));
    expect(gateJsonProblems(config, CHECKS)).toEqual(["row lint: unexpected key files"]);
  });

  it("another budget, another next step, or another top-level key", () => {
    const stop = { next: "stop", handoff: STOP_HANDOFF };
    const config = { ...mirror(CHECKS), budgetSeconds: 120, stop, extra: 1 };
    expect(gateJsonProblems(config, CHECKS)).toEqual([
      "unexpected key extra",
      "budgetSeconds 120, Stage 0's stop hook allows 150",
      `stop ${JSON.stringify(stop)}, expected ${JSON.stringify(STOP)}`,
    ]);
  });

  it("another schema version", () => {
    const config = { ...mirror(CHECKS), schema: 2 };
    expect(gateJsonProblems(config, CHECKS)).toEqual(["schema 2, expected 1"]);
  });

  it("no stop, or a stop with another key", () => {
    const missing = Object.fromEntries(
      Object.entries(mirror(CHECKS)).filter(([key]) => key !== "stop"),
    );
    expect(gateJsonProblems(missing, CHECKS)).toEqual([
      `stop undefined, expected ${JSON.stringify(STOP)}`,
    ]);
    const extra = { ...mirror(CHECKS), stop: { ...STOP, run: "x" } };
    expect(gateJsonProblems(extra, CHECKS)).toEqual([
      `stop ${JSON.stringify(extra.stop)}, expected ${JSON.stringify(STOP)}`,
    ]);
  });

  it("a stop without the hand-over step, with another one, in another order, or with its own round count", () => {
    for (const stop of [
      { next: STOP_NEXT },
      { next: STOP_NEXT, handoff: "Round {rounds} and the gate is still red: stop fixing." },
      { handoff: STOP_HANDOFF, next: STOP_NEXT },
      { ...STOP, rounds: 3 },
    ]) {
      const config = { ...mirror(CHECKS), stop };
      expect(gateJsonProblems(config, CHECKS)).toEqual([
        `stop ${JSON.stringify(stop)}, expected ${JSON.stringify(STOP)}`,
      ]);
    }
  });
});
