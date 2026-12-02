// Drift guard for this repo's `.aletha/gate.json` (#245): the product gate config must mirror
// Stage 0's `CHECKS`, one row per check that only names it, so a gate run over the config can never
// lose a check `pnpm gate` has or run it in the other phase. Since #381 a row runs the judge's
// Stage 0 runner against the judged tree (`rowCommand`): never `tools/` of its working directory,
// which under `aletha gate run --root` is the judged tree. A check swapped to a product built-in
// (#248) leaves `CHECKS`; its row only names the built-in (`SWAPPED`).
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CHECKS, runGate } from "./run.mjs";
import { ROOT } from "../lib/sh.mjs";

const CONFIG_FILE = ".aletha/gate.json";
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
/**
 * The checks this repo's stop gate leaves out (#561): `test`, the whole suite, which under load
 * outran `budgetSeconds` and cost a loop-guard round (#209). It runs where nothing merges without
 * it: the pre-push gate (`tools/gate/launch.mjs`, every row) and the required check `gate-exec`.
 */
const STOP_SKIP = ["test"];
/** `stop` exactly, keys in this order and no others. */
const STOP = { next: STOP_NEXT, handoff: STOP_HANDOFF, skip: STOP_SKIP };
const CONFIG_KEYS = ["schema", "budgetSeconds", "checks", "stop"];
const ROW_KEYS = ["id", "phase", "group", "run", "fix", "autofix"];
/**
 * The rows this repo publishes as check runs (#470, PRD H-2), by group: the Guardrails module's
 * lint presets, dependency-cruiser rules and baseline ratchet; the evidence check; the feature-map
 * lint and drift check. Every other row has no group and only decides the gate's exit code.
 */
const GROUPS = {
  lint: "guardrails",
  boundaries: "guardrails",
  ratchet: "guardrails",
  evidence: "evidence",
  "feature-map": "feature-map",
  "map-drift": "feature-map",
};
/**
 * The rows swapped from Stage 0 to a built-in of the CLI that runs the gate (#248), each in the
 * place of its former check, directly after the row `after`: no Stage 0 check has its id, and the
 * row names only the built-in and its group. Its fix is the built-in's default, the text of the
 * former Stage 0 check. Since #392: `feature-map` and `map-drift`.
 */
const SWAPPED = [
  {
    after: "corrections",
    row: { id: "feature-map", use: "aletha/map-lint", group: "feature-map" },
  },
  { after: "feature-map", row: { id: "map-drift", use: "aletha/map-drift", group: "feature-map" } },
];
const SWAPPED_IDS = SWAPPED.map(({ row }) => row.id);
/**
 * The commands Stage 0's `pnpm gate --fix` (`runGate` in `run.mjs`) runs in the judged tree before
 * the checks, as a shell command each: the `autofix` of the `format` and `lint` rows, which
 * `aletha gate run --fix` runs instead (#385). No other row carries one. The test "the autofix
 * commands are the ones Stage 0's --fix runs" holds these strings to `runGate`.
 */
const AUTOFIX = {
  format:
    "node_modules/.bin/prettier --config .prettierrc.json --ignore-path .prettierignore --no-editorconfig --write .",
  lint: "node_modules/.bin/eslint --config eslint.config.js . --fix",
};

/**
 * The command of check `id`'s row: the judge's runner (`ALETHA_GATE_JUDGE`, the directory the
 * product runs from) prints that check's own output for the judged tree (`ALETHA_GATE_ROOT`).
 * Without `--root` both are the working directory, so the stop hook judges what it judged before.
 */
const rowCommand = (id) =>
  `node "$ALETHA_GATE_JUDGE/tools/gate/run.mjs" --row ${id} --root "$ALETHA_GATE_ROOT"`;

const show = (value) => (value === undefined ? "(none)" : String(value));

/** The problem of `row`'s group against the check-run table, if any. Pure. */
function groupProblems(row) {
  const expected = Object.hasOwn(GROUPS, row.id) ? GROUPS[row.id] : undefined;
  if (row.group === expected) return [];
  return [`row ${row.id}: group ${show(row.group)}, the check-run table has ${show(expected)}`];
}

/** The row that mirrors Stage 0 check `check`, with its group from `GROUPS`. Pure. */
function mirrorRow(check) {
  const row = {
    id: check.id,
    phase: check.phase,
    ...(Object.hasOwn(GROUPS, check.id) ? { group: GROUPS[check.id] } : {}),
    run: rowCommand(check.id),
  };
  const withFix = check.fix ? { ...row, fix: check.fix } : row;
  return Object.hasOwn(AUTOFIX, check.id) ? { ...withFix, autofix: AUTOFIX[check.id] } : withFix;
}

/** The rows of a config for `checks`: their mirrors with the `SWAPPED` rows in place. Pure. */
function expectedRows(checks) {
  const rows = checks.filter((check) => !SWAPPED_IDS.includes(check.id)).map(mirrorRow);
  for (const { after, row } of SWAPPED) {
    rows.splice(rows.findIndex((other) => other.id === after) + 1, 0, row);
  }
  return rows;
}

/** Problems of one row against the Stage 0 check of its id and the group table. Pure. */
function rowProblems(row, check) {
  const expected = mirrorRow(check);
  const unexpected = Object.keys(row).filter((key) => !ROW_KEYS.includes(key));
  return [
    ...unexpected.map((key) => `row ${check.id}: unexpected key ${key}`),
    ...groupProblems(row),
    ...["phase", "run", "fix", "autofix"]
      .filter((key) => row[key] !== expected[key])
      .map(
        (key) => `row ${check.id}: ${key} ${show(row[key])}, Stage 0 has ${show(expected[key])}`,
      ),
  ];
}

/** Problems of a swapped row against its `SWAPPED` row `expected`: keys, built-in, group. Pure. */
function swappedProblems(row, expected) {
  const unexpected = Object.keys(row).filter((key) => !Object.hasOwn(expected, key));
  const use =
    row.use === expected.use
      ? []
      : [`row ${row.id}: use ${show(row.use)}, expected ${expected.use}`];
  return [
    ...unexpected.map((key) => `row ${row.id}: unexpected key ${key}, swapped to ${expected.use}`),
    ...use,
    ...groupProblems(row),
  ];
}

/** Problems of the row list against the expected ids: missing, extra, duplicate or reordered. Pure. */
function idProblems(rowIds, ids) {
  const missing = (id) =>
    SWAPPED_IDS.includes(id) ? `no row for built-in ${id}` : `no row for Stage 0 check ${id}`;
  const problems = [
    ...ids.filter((id) => !rowIds.includes(id)).map(missing),
    ...rowIds
      .filter((id) => !ids.includes(id))
      .map((id) => `row ${id}: no Stage 0 check of that id`),
    ...rowIds.filter((id, i) => rowIds.indexOf(id) !== i).map((id) => `row ${id}: listed twice`),
  ];
  if (problems.length === 0 && rowIds.join() !== ids.join()) {
    problems.push(`rows in order ${rowIds.join(", ")}, expected ${ids.join(", ")}`);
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

/** Every way `config` differs from `mirror(checks)`; empty when it is that mirror. Pure. */
function gateJsonProblems(config, checks) {
  const rows = Array.isArray(config.checks) ? config.checks : [];
  const back = SWAPPED.filter(({ row }) => checks.some((check) => check.id === row.id)).map(
    ({ row }) => `Stage 0 check ${row.id}: swapped to ${row.use}; remove it from CHECKS`,
  );
  const problemsOf = (row) => {
    const swapped = SWAPPED.find((entry) => entry.row.id === row.id);
    if (swapped) return swappedProblems(row, swapped.row);
    const check = checks.find((candidate) => candidate.id === row.id);
    return check === undefined ? [] : rowProblems(row, check);
  };
  return [
    ...frameProblems(config),
    ...back,
    ...idProblems(
      rows.map((row) => row.id),
      expectedRows(checks).map((row) => row.id),
    ),
    ...rows.flatMap(problemsOf),
  ];
}

/** A config that mirrors `checks` with the `SWAPPED` rows, as the rejecting cases start from. Pure. */
function mirror(checks) {
  return {
    schema: 1,
    budgetSeconds: BUDGET_SECONDS,
    checks: expectedRows(checks),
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

  it("the one check the stop gate skips is test, an exec check, so every static row judges a stop", () => {
    // The file is held to `STOP_SKIP` through `STOP` in the first test of this block.
    const skipped = CHECKS.filter((check) => STOP_SKIP.includes(check.id));
    expect(skipped.map((check) => [check.id, check.phase])).toEqual([["test", "exec"]]);
  });

  it("the grouped rows are the six of the check-run table, each static and in its group", () => {
    const config = JSON.parse(readFileSync(join(ROOT, CONFIG_FILE), "utf8"));
    // A built-in (`use`) has no phase key: the product runs it in the static phase.
    const grouped = config.checks
      .filter((row) => row.group !== undefined)
      .map((row) => [row.id, "use" in row ? "static" : row.phase, row.group]);
    expect(grouped).toEqual([
      ["lint", "static", "guardrails"],
      ["boundaries", "static", "guardrails"],
      ["feature-map", "static", "feature-map"],
      ["map-drift", "static", "feature-map"],
      ["ratchet", "static", "guardrails"],
      ["evidence", "static", "evidence"],
    ]);
  });

  it("the autofix commands are the ones Stage 0's --fix runs, in its order", () => {
    // A tree whose Prettier and ESLint only log their arguments: what `pnpm gate --fix` ran.
    const tree = mkdtempSync(join(tmpdir(), "aletha-gate-json-"));
    try {
      const bin = join(tree, "node_modules", ".bin");
      mkdirSync(bin, { recursive: true });
      for (const name of ["prettier", "eslint"]) {
        writeFileSync(
          join(bin, name),
          `#!/bin/sh\necho "node_modules/.bin/${name} $*" >> ran.txt\n`,
        );
        chmodSync(join(bin, name), 0o755);
      }
      runGate({ checks: [], fix: true, root: tree });
      const ran = readFileSync(join(tree, "ran.txt"), "utf8");
      expect(ran).toBe(`${AUTOFIX.format}\n${AUTOFIX.lint}\n`);
    } finally {
      rmSync(tree, { recursive: true, force: true });
    }
  });
});

describe("rejecting cases", () => {
  it("a Stage 0 check without its row: removed from the config", () => {
    const config = mirror(CHECKS);
    config.checks = config.checks.filter((row) => row.id !== "lint");
    expect(gateJsonProblems(config, CHECKS)).toEqual(["no row for Stage 0 check lint"]);
  });

  it("a Stage 0 check without its row: added to CHECKS", () => {
    const added = [...CHECKS, { id: "new-check", phase: "static", fix: "remove it" }];
    expect(gateJsonProblems(mirror(CHECKS), added)).toEqual(["no row for Stage 0 check new-check"]);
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
    const ids = config.checks.map((row) => row.id);
    const [first, second, ...rest] = config.checks;
    config.checks = [second, first, ...rest];
    const reordered = [ids[1], ids[0], ...ids.slice(2)];
    expect(gateJsonProblems(config, CHECKS)).toEqual([
      `rows in order ${reordered.join(", ")}, expected ${ids.join(", ")}`,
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
    const relative = 'node tools/gate/run.mjs --row lint --root "$ALETHA_GATE_ROOT"';
    const config = withRow("lint", (row) => ({ ...row, run: relative }));
    expect(gateJsonProblems(config, CHECKS)).toEqual([
      `row lint: run ${relative}, Stage 0 has ${rowCommand("lint")}`,
    ]);
  });

  it("a row that runs the judge's runner without --root, which judges the judge's own tree", () => {
    const own = 'node "$ALETHA_GATE_JUDGE/tools/gate/run.mjs" --row lint';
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
    const stop = { ...STOP, next: "stop" };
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
      { next: STOP_NEXT, skip: STOP_SKIP },
      { ...STOP, handoff: "Round {rounds} and the gate is still red: stop fixing." },
      { handoff: STOP_HANDOFF, next: STOP_NEXT, skip: STOP_SKIP },
      { ...STOP, rounds: 3 },
    ]) {
      const config = { ...mirror(CHECKS), stop };
      expect(gateJsonProblems(config, CHECKS)).toEqual([
        `stop ${JSON.stringify(stop)}, expected ${JSON.stringify(STOP)}`,
      ]);
    }
  });

  it("a stop without skip, with another list, or with skip before the other keys", () => {
    for (const stop of [
      { next: STOP_NEXT, handoff: STOP_HANDOFF },
      { ...STOP, skip: [] },
      { ...STOP, skip: ["lint"] },
      { ...STOP, skip: ["test", "lint"] },
      { skip: STOP_SKIP, next: STOP_NEXT, handoff: STOP_HANDOFF },
    ]) {
      const config = { ...mirror(CHECKS), stop };
      expect(gateJsonProblems(config, CHECKS)).toEqual([
        `stop ${JSON.stringify(stop)}, expected ${JSON.stringify(STOP)}`,
      ]);
    }
  });

  it("an autofix that is missing, differs from Stage 0's, or sits on a row Stage 0 does not fix", () => {
    const missing = withRow("format", (row) =>
      Object.fromEntries(Object.entries(row).filter(([key]) => key !== "autofix")),
    );
    expect(gateJsonProblems(missing, CHECKS)).toEqual([
      `row format: autofix (none), Stage 0 has ${AUTOFIX.format}`,
    ]);
    const changed = withRow("lint", (row) => ({ ...row, autofix: "true" }));
    expect(gateJsonProblems(changed, CHECKS)).toEqual([
      `row lint: autofix true, Stage 0 has ${AUTOFIX.lint}`,
    ]);
    const added = withRow("typecheck", (row) => ({ ...row, autofix: "tsc --build" }));
    expect(gateJsonProblems(added, CHECKS)).toEqual([
      "row typecheck: autofix tsc --build, Stage 0 has (none)",
    ]);
  });

  it("a grouped row outside the check-run table", () => {
    const config = withRow("secrets", (row) => ({ ...row, group: "guardrails" }));
    expect(gateJsonProblems(config, CHECKS)).toEqual([
      "row secrets: group guardrails, the check-run table has (none)",
    ]);
  });

  it("a listed row in another group", () => {
    const config = withRow("map-drift", (row) => ({ ...row, group: "evidence" }));
    expect(gateJsonProblems(config, CHECKS)).toEqual([
      "row map-drift: group evidence, the check-run table has feature-map",
    ]);
  });

  it("a listed row without its group", () => {
    const config = withRow("evidence", (row) =>
      Object.fromEntries(Object.entries(row).filter(([key]) => key !== "group")),
    );
    expect(gateJsonProblems(config, CHECKS)).toEqual([
      "row evidence: group (none), the check-run table has evidence",
    ]);
  });

  it("a swapped check back as a Stage 0 row", () => {
    const stage0 = mirrorRow({ id: "feature-map", phase: "static", fix: "repair it" });
    const config = withRow("feature-map", () => stage0);
    expect(gateJsonProblems(config, CHECKS)).toEqual([
      "row feature-map: unexpected key phase, swapped to aletha/map-lint",
      "row feature-map: unexpected key run, swapped to aletha/map-lint",
      "row feature-map: unexpected key fix, swapped to aletha/map-lint",
      "row feature-map: use (none), expected aletha/map-lint",
    ]);
  });

  it("a swapped row that names another built-in, or carries a fix of its own", () => {
    const other = withRow("map-drift", (row) => ({ ...row, use: "aletha/map-lint" }));
    expect(gateJsonProblems(other, CHECKS)).toEqual([
      "row map-drift: use aletha/map-lint, expected aletha/map-drift",
    ]);
    const fixed = withRow("feature-map", (row) => ({ ...row, fix: "ignore it" }));
    expect(gateJsonProblems(fixed, CHECKS)).toEqual([
      "row feature-map: unexpected key fix, swapped to aletha/map-lint",
    ]);
  });

  it("a swapped check back in CHECKS", () => {
    const back = [...CHECKS, { id: "map-drift", phase: "static", fix: "update the map" }];
    expect(gateJsonProblems(mirror(CHECKS), back)).toEqual([
      "Stage 0 check map-drift: swapped to aletha/map-drift; remove it from CHECKS",
    ]);
  });

  it("a swapped row removed from the config, or out of its place", () => {
    const removed = mirror(CHECKS);
    removed.checks = removed.checks.filter((row) => row.id !== "feature-map");
    expect(gateJsonProblems(removed, CHECKS)).toEqual(["no row for built-in feature-map"]);
    const moved = mirror(CHECKS);
    const ids = moved.checks.map((row) => row.id);
    moved.checks = [
      ...moved.checks.filter((row) => row.id !== "map-drift"),
      moved.checks[ids.indexOf("map-drift")],
    ];
    const order = [...ids.filter((id) => id !== "map-drift"), "map-drift"];
    expect(gateJsonProblems(moved, CHECKS)).toEqual([
      `rows in order ${order.join(", ")}, expected ${ids.join(", ")}`,
    ]);
  });
});
