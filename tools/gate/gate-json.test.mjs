// Drift guard for this repo's `.aletha/gate.json` (#245): the product gate config must mirror
// Stage 0's `CHECKS`, one row per check that only names it, so a gate run over the config can never
// lose a check `pnpm gate` has or run it in the other phase. Since #381 a row runs the judge's
// Stage 0 runner against the judged tree (`rowCommand`): never `tools/` of its working directory,
// which under `aletha gate run --root` is the judged tree. A check swapped out of Stage 0 (#248)
// leaves `CHECKS`; its row is pinned whole here (`SWAPPED`): a product built-in, the judged tree's
// tool, or a script of the judge.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CHECKS as STAGE0_CHECKS } from "./run.mjs";
import { ROOT } from "../lib/sh.mjs";
import { REVIEW_HINT } from "../review.mjs";

/**
 * Stage 0's registry is empty since #403 (#404 deletes the runner). A probe check stands in for a
 * Stage 0 row in the rejecting cases, so the rules a row of the runner must keep stay tested until
 * then; this repo's config is compared with the real registry.
 */
const PROBE = { id: "probe", phase: "static", fix: "fix the probe" };
const CHECKS = [...STAGE0_CHECKS, PROBE];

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
 * The judge's script for a row (#393): `$ALETHA_GATE_JUDGE`, the directory the product runs from,
 * never the judged tree, which `--root` passes on (`$ALETHA_GATE_ROOT`). A judged tree that
 * rewrites the script is still judged by the judge's.
 */
const judgeScript = (name) =>
  `node "$ALETHA_GATE_JUDGE/tools/gate/checks/${name}.mjs" --root "$ALETHA_GATE_ROOT"`;
/**
 * The judged tree's tools (the row's working directory), each with its config named, never
 * searched for ("Explicit config paths", docs/architecture/gate.md). Without `pnpm install` the
 * shell does not find the binary and exits 127; the fix says so.
 */
const PRETTIER =
  "node_modules/.bin/prettier --config .prettierrc.json --ignore-path .prettierignore --no-editorconfig";
const ESLINT = "node_modules/.bin/eslint --config eslint.config.js .";
const notFound = (bin) => `node_modules/.bin/${bin} not found (exit 127): run pnpm install`;
/**
 * A script of the judge with a subcommand before `--root` (#395): `tools/gate/checks/ratchet.mjs
 * check`, `tools/review.mjs check`, whose other subcommands (`update`, `hash`, `check` without
 * `--root`) agents run by hand.
 */
const judgeCommand = (path) => `node "$ALETHA_GATE_JUDGE/${path}" check --root "$ALETHA_GATE_ROOT"`;
/**
 * The rows swapped out of Stage 0 (#248), each whole, in the place of its former check: directly
 * after the row `after` (null: first). No Stage 0 check has its id. Since #392 `feature-map` and
 * `map-drift` name built-ins, whose default fixes are the former checks' texts; since #393
 * `format`, `lint` and `boundaries` run the judged tree's tool, `typecheck` and `test` a script of
 * the judge. `pnpm gate --fix` runs the `autofix` of `format` and `lint`, Stage 0's former `--fix`.
 * Since #394 `dead-code`, `repo-files`, `secrets` and `actions-pinned` run a script of the judge
 * with the former checks' fix texts, and since #395 `agents-md`, `ratchet` and `review` too. Since
 * #593 `codeowners` and `corrections` name built-ins with the former checks' fix texts, which
 * replace the built-ins' defaults (`codeowners` keeps naming this repository's `--write`), and
 * since #599 `skills` too. `evidence` is the one Stage 0 row left, so the rejecting cases of a
 * Stage 0 row use it.
 */
const SWAPPED = [
  {
    after: null,
    row: {
      id: "format",
      phase: "static",
      run: `${PRETTIER} --check .`,
      fix: `pnpm gate --fix; ${notFound("prettier")}`,
      autofix: `${PRETTIER} --write .`,
    },
  },
  {
    after: "format",
    row: {
      id: "lint",
      phase: "static",
      group: "guardrails",
      run: `${ESLINT} --max-warnings 0`,
      fix: `follow the rule message; exceptions only via a ticket that changes eslint.config.js; ${notFound("eslint")}`,
      autofix: `${ESLINT} --fix`,
    },
  },
  { after: "lint", row: { id: "typecheck", phase: "static", run: judgeScript("typecheck") } },
  { after: "typecheck", row: { id: "test", phase: "exec", run: judgeScript("test") } },
  {
    after: "test",
    row: {
      id: "boundaries",
      phase: "static",
      group: "guardrails",
      run: "node_modules/.bin/depcruise --config .dependency-cruiser.cjs packages tools",
      fix: `keep the dependency direction described in docs/architecture/packages.md; ${notFound("depcruise")}`,
    },
  },
  {
    after: "boundaries",
    row: {
      id: "dead-code",
      phase: "static",
      run: judgeScript("dead-code"),
      fix: "delete the unused export or file, or use it; a file that runs on its own (a bin, a script a command runs, a test helper) is an entry in tools/gate/checks/dead-code.json with its reason (protected, human-merged)",
    },
  },
  {
    after: "dead-code",
    row: {
      id: "repo-files",
      phase: "static",
      run: judgeScript("repo-files"),
      fix: "agent instructions live in AGENTS.md; delete CLAUDE.md. Of two paths that differ only by case, keep one. Delete or untrack node_modules paths",
    },
  },
  {
    after: "repo-files",
    row: {
      id: "secrets",
      phase: "static",
      run: judgeScript("secrets"),
      fix: "remove the secret (and revoke it if real); tests and proofs build secret-shaped strings at run time",
    },
  },
  {
    after: "secrets",
    row: {
      id: "actions-pinned",
      phase: "static",
      run: judgeScript("actions-pinned"),
      fix: "pin each action by commit SHA with its tag in a trailing comment; the SHA: gh api repos/<owner>/<repo>/commits/<tag> --jq .sha",
    },
  },
  {
    after: "actions-pinned",
    row: {
      id: "codeowners",
      use: "aletha/codeowners",
      fix: "regenerate it: node tools/gate/checks/codeowners.mjs --write, and commit .github/CODEOWNERS; a policy without codeOwner and agentPaths predates them: git merge origin/main",
    },
  },
  {
    after: "codeowners",
    row: { id: "skills", use: "aletha/skills", fix: "correct the SKILL.md frontmatter" },
  },
  {
    after: "skills",
    row: {
      id: "agents-md",
      phase: "static",
      run: judgeScript("agents-md"),
      fix: "add the enforcer or delete the rule",
    },
  },
  {
    after: "agents-md",
    row: {
      id: "corrections",
      use: "aletha/corrections",
      fix: "line format: see the `correct` skill",
    },
  },
  {
    after: "corrections",
    row: { id: "feature-map", use: "aletha/map-lint", group: "feature-map" },
  },
  { after: "feature-map", row: { id: "map-drift", use: "aletha/map-drift", group: "feature-map" } },
  {
    after: "map-drift",
    row: {
      id: "ratchet",
      phase: "static",
      group: "guardrails",
      run: judgeCommand("tools/gate/checks/ratchet.mjs"),
      fix: "fix each offender as its message says: a threshold rule (a count or a measured value above the allowed one): split the function or file; a plugin rule (aletha/…): the `Fix:` text under its count; the baseline only shrinks: after fixing, lower it with `node tools/gate/checks/ratchet.mjs update` and commit it; a count above origin/main's that this branch did not raise, or no baseline in the tree: `git merge origin/main`; a new rule enters the baseline only through a human-merged change to eslint.config.ratchet.js, and raising the baseline is an owner decision",
    },
  },
  {
    after: "ratchet",
    row: {
      id: "evidence",
      use: "aletha/evidence",
      group: "evidence",
      fix: 'node tools/evidence.mjs run <P-id> "<claim>" -- <command>, or node tools/evidence.mjs rerun',
    },
  },
  {
    after: "evidence",
    row: {
      id: "proof-rules",
      phase: "static",
      run: judgeScript("proof-rules"),
      fix: 'a refused proof: capture it again as its line says; criteria.json: only node tools/ticket.mjs start and ship --criteria-changed write it; summary.md: write or fix it as the work-ticket skill says ("Summary for the owner")',
    },
  },
  {
    after: "proof-rules",
    row: {
      id: "review",
      phase: "static",
      run: judgeCommand("tools/review.mjs"),
      // The hint the check's own messages end in (`tools/review.mjs`), as Stage 0 built it.
      fix: `have a second agent review the diff and record review.json: ${REVIEW_HINT}`,
    },
  },
];
const SWAPPED_IDS = SWAPPED.map(({ row }) => row.id);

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
  return check.fix ? { ...row, fix: check.fix } : row;
}

/** The rows of a config for `checks`: their mirrors with the `SWAPPED` rows in place. Pure. */
function expectedRows(checks) {
  const rows = checks.filter((check) => !SWAPPED_IDS.includes(check.id)).map(mirrorRow);
  for (const { after, row } of SWAPPED) {
    const at = after === null ? 0 : rows.findIndex((other) => other.id === after) + 1;
    rows.splice(at, 0, row);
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

/**
 * Problems of a swapped row against its `SWAPPED` row `expected`: a key it lacks or has beyond
 * it, a value that differs, its group. Pure.
 */
function swappedProblems(row, expected) {
  const to = expected.use ?? "its own command";
  const unexpected = Object.keys(row).filter((key) => !Object.hasOwn(expected, key));
  const differing = Object.keys(expected).filter(
    (key) => key !== "id" && key !== "group" && row[key] !== expected[key],
  );
  return [
    ...unexpected.map((key) => `row ${row.id}: unexpected key ${key}, swapped to ${to}`),
    ...differing.map((key) => `row ${row.id}: ${key} ${show(row[key])}, expected ${expected[key]}`),
    ...groupProblems(row),
  ];
}

/** Problems of the row list against the expected ids: missing, extra, duplicate or reordered. Pure. */
function idProblems(rowIds, ids) {
  const missing = (id) =>
    SWAPPED_IDS.includes(id) ? `no row for swapped check ${id}` : `no row for Stage 0 check ${id}`;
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
    ({ row }) =>
      `Stage 0 check ${row.id}: swapped to ${row.use ?? "its own command"}; remove it from CHECKS`,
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

/** `row` without `key`. Pure. */
const without = (row, key) => Object.fromEntries(Object.entries(row).filter(([k]) => k !== key));

describe(`${CONFIG_FILE} mirrors Stage 0's CHECKS`, () => {
  const config = JSON.parse(readFileSync(join(ROOT, CONFIG_FILE), "utf8"));

  it(`this repo's ${CONFIG_FILE} has one row per check, in order, with its phase and fix`, () => {
    expect(gateJsonProblems(config, STAGE0_CHECKS)).toEqual([]);
  });

  it("a mirror built from CHECKS passes, so each rejecting case below fails for its own edit", () => {
    expect(gateJsonProblems(mirror(CHECKS), CHECKS)).toEqual([]);
    expect(gateJsonProblems(mirror(STAGE0_CHECKS), STAGE0_CHECKS)).toEqual([]);
  });

  it("the one row the stop gate skips is test, the exec row, so every static row judges a stop", () => {
    // The file is held to `STOP_SKIP` through `STOP` in the first test of this block.
    const skipped = config.checks.filter((row) => STOP_SKIP.includes(row.id));
    expect(skipped.map((row) => [row.id, row.phase])).toEqual([["test", "exec"]]);
  });

  it("the grouped rows are the six of the check-run table, each static and in its group", () => {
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

  it("only format and lint carry an autofix: their check's tool and config, writing", () => {
    const fixing = config.checks.filter((row) => row.autofix !== undefined);
    expect(fixing.map((row) => [row.id, row.autofix])).toEqual([
      ["format", config.checks[0].run.replace(/ --check \.$/, " --write .")],
      ["lint", config.checks[1].run.replace(/ --max-warnings 0$/, " --fix")],
    ]);
  });
});

describe("rejecting cases", () => {
  it("a Stage 0 check without its row: removed from the config", () => {
    const config = mirror(CHECKS);
    config.checks = config.checks.filter((row) => row.id !== "probe");
    expect(gateJsonProblems(config, CHECKS)).toEqual(["no row for Stage 0 check probe"]);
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
    expect(gateJsonProblems(config, CHECKS)).toEqual([`row ${CHECKS[0].id}: listed twice`]);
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
    const config = withRow("probe", (row) => ({ ...row, phase: "exec" }));
    expect(gateJsonProblems(config, CHECKS)).toEqual(["row probe: phase exec, Stage 0 has static"]);
  });

  it("a Stage 0 check that changes phase", () => {
    const changed = CHECKS.map((check) =>
      check.id === "probe" ? { ...check, phase: "exec" } : check,
    );
    expect(gateJsonProblems(mirror(CHECKS), changed)).toEqual([
      "row probe: phase static, Stage 0 has exec",
    ]);
  });

  it("a row without its phase, which the product would read as exec", () => {
    const config = withRow("probe", (row) => without(row, "phase"));
    expect(gateJsonProblems(config, CHECKS)).toEqual([
      "row probe: phase (none), Stage 0 has static",
    ]);
  });

  it("a row whose command does more than name its check", () => {
    const config = withRow("probe", (row) => ({ ...row, run: "true" }));
    expect(gateJsonProblems(config, CHECKS)).toEqual([
      `row probe: run true, Stage 0 has ${rowCommand("probe")}`,
    ]);
  });

  it("a row in the old form, which nests Stage 0's report and runs the judged tree's tools/", () => {
    const old = "node tools/gate/run.mjs --only probe";
    const config = withRow("probe", (row) => ({ ...row, run: old }));
    expect(gateJsonProblems(config, CHECKS)).toEqual([
      `row probe: run ${old}, Stage 0 has ${rowCommand("probe")}`,
    ]);
  });

  it("a row that runs tools/ relative to its working directory, the judged tree under --root", () => {
    const relative = 'node tools/gate/run.mjs --row probe --root "$ALETHA_GATE_ROOT"';
    const config = withRow("probe", (row) => ({ ...row, run: relative }));
    expect(gateJsonProblems(config, CHECKS)).toEqual([
      `row probe: run ${relative}, Stage 0 has ${rowCommand("probe")}`,
    ]);
  });

  it("a row that runs the judge's runner without --root, which judges the judge's own tree", () => {
    const own = 'node "$ALETHA_GATE_JUDGE/tools/gate/run.mjs" --row probe';
    const config = withRow("probe", (row) => ({ ...row, run: own }));
    expect(gateJsonProblems(config, CHECKS)).toEqual([
      `row probe: run ${own}, Stage 0 has ${rowCommand("probe")}`,
    ]);
  });

  it("a fix that differs from Stage 0's, or one Stage 0 does not have", () => {
    const changed = withRow("probe", (row) => ({ ...row, fix: "ignore it" }));
    expect(gateJsonProblems(changed, CHECKS)).toEqual([
      `row probe: fix ignore it, Stage 0 has ${PROBE.fix}`,
    ]);
    const unfixed = CHECKS.map((check) => (check.id === "probe" ? { ...check, fix: null } : check));
    expect(gateJsonProblems(mirror(CHECKS), unfixed)).toEqual([
      `row probe: fix ${PROBE.fix}, Stage 0 has (none)`,
    ]);
    const dropped = withRow("probe", (row) => without(row, "fix"));
    expect(gateJsonProblems(dropped, CHECKS)).toEqual([
      `row probe: fix (none), Stage 0 has ${PROBE.fix}`,
    ]);
  });

  it("a row that narrows its check with files", () => {
    const config = withRow("probe", (row) => ({ ...row, files: ["packages/**"] }));
    expect(gateJsonProblems(config, CHECKS)).toEqual(["row probe: unexpected key files"]);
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
    const missing = without(mirror(CHECKS), "stop");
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

  it("an autofix that is missing, differs from the pinned one, or sits on a row without one", () => {
    const format = SWAPPED.find(({ row }) => row.id === "format").row;
    const missing = withRow("format", (row) => without(row, "autofix"));
    expect(gateJsonProblems(missing, CHECKS)).toEqual([
      `row format: autofix (none), expected ${format.autofix}`,
    ]);
    const lint = SWAPPED.find(({ row }) => row.id === "lint").row;
    const changed = withRow("lint", (row) => ({ ...row, autofix: "true" }));
    expect(gateJsonProblems(changed, CHECKS)).toEqual([
      `row lint: autofix true, expected ${lint.autofix}`,
    ]);
    const swapped = withRow("typecheck", (row) => ({ ...row, autofix: "tsc --build" }));
    expect(gateJsonProblems(swapped, CHECKS)).toEqual([
      "row typecheck: unexpected key autofix, swapped to its own command",
    ]);
    const stage0 = withRow("probe", (row) => ({ ...row, autofix: "true" }));
    expect(gateJsonProblems(stage0, CHECKS)).toEqual([
      "row probe: autofix true, Stage 0 has (none)",
    ]);
  });

  it("a grouped row outside the check-run table", () => {
    const config = withRow("agents-md", (row) => ({ ...row, group: "guardrails" }));
    expect(gateJsonProblems(config, CHECKS)).toEqual([
      "row agents-md: unexpected key group, swapped to its own command",
      "row agents-md: group guardrails, the check-run table has (none)",
    ]);
  });

  it("a listed row in another group", () => {
    const config = withRow("map-drift", (row) => ({ ...row, group: "evidence" }));
    expect(gateJsonProblems(config, CHECKS)).toEqual([
      "row map-drift: group evidence, the check-run table has feature-map",
    ]);
  });

  it("a listed row without its group", () => {
    const evidence = withRow("evidence", (row) => without(row, "group"));
    expect(gateJsonProblems(evidence, CHECKS)).toEqual([
      "row evidence: group (none), the check-run table has evidence",
    ]);
    const lint = withRow("lint", (row) => without(row, "group"));
    expect(gateJsonProblems(lint, CHECKS)).toEqual([
      "row lint: group (none), the check-run table has guardrails",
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
    const test = withRow("test", () => mirrorRow({ id: "test", phase: "exec", fix: null }));
    expect(gateJsonProblems(test, CHECKS)).toEqual([
      `row test: run ${rowCommand("test")}, expected ${judgeScript("test")}`,
    ]);
    const scripts = ["dead-code", "repo-files", "secrets", "actions-pinned"];
    for (const id of [...scripts, "agents-md", "ratchet", "proof-rules", "review"]) {
      const { fix, run } = SWAPPED.find(({ row }) => row.id === id).row;
      const back = withRow(id, () => mirrorRow({ id, phase: "static", fix }));
      expect(gateJsonProblems(back, CHECKS)).toEqual([
        `row ${id}: run ${rowCommand(id)}, expected ${run}`,
      ]);
    }
    for (const id of ["codeowners", "skills", "corrections", "evidence"]) {
      const { fix, use } = SWAPPED.find(({ row }) => row.id === id).row;
      const back = withRow(id, () => mirrorRow({ id, phase: "static", fix }));
      expect(gateJsonProblems(back, CHECKS)).toEqual([
        `row ${id}: unexpected key phase, swapped to ${use}`,
        `row ${id}: unexpected key run, swapped to ${use}`,
        `row ${id}: use (none), expected ${use}`,
      ]);
    }
  });

  it("a swapped row that names another built-in, or carries a fix of its own", () => {
    const other = withRow("map-drift", (row) => ({ ...row, use: "aletha/map-lint" }));
    expect(gateJsonProblems(other, CHECKS)).toEqual([
      "row map-drift: use aletha/map-lint, expected aletha/map-drift",
    ]);
    const corrections = withRow("corrections", (row) => ({ ...row, use: "aletha/codeowners" }));
    expect(gateJsonProblems(corrections, CHECKS)).toEqual([
      "row corrections: use aletha/codeowners, expected aletha/corrections",
    ]);
    const fixed = withRow("feature-map", (row) => ({ ...row, fix: "ignore it" }));
    expect(gateJsonProblems(fixed, CHECKS)).toEqual([
      "row feature-map: unexpected key fix, swapped to aletha/map-lint",
    ]);
  });

  it("a built-in row with another fix than the former check's, or without it", () => {
    const fixOf = (id) => SWAPPED.find(({ row }) => row.id === id).row.fix;
    const other = withRow("codeowners", (row) => ({ ...row, fix: "ignore it" }));
    expect(gateJsonProblems(other, CHECKS)).toEqual([
      `row codeowners: fix ignore it, expected ${fixOf("codeowners")}`,
    ]);
    // Without its fix the row would print the built-in's default, which names `aletha`, not
    // this repository's `--write`.
    const dropped = withRow("corrections", (row) => without(row, "fix"));
    expect(gateJsonProblems(dropped, CHECKS)).toEqual([
      `row corrections: fix (none), expected ${fixOf("corrections")}`,
    ]);
    const skills = withRow("skills", (row) => without(row, "fix"));
    expect(gateJsonProblems(skills, CHECKS)).toEqual([
      `row skills: fix (none), expected ${fixOf("skills")}`,
    ]);
  });

  it("a script row that runs the judged tree's script, or the judge's without --root", () => {
    const judged = 'node tools/gate/checks/test.mjs --root "$ALETHA_GATE_ROOT"';
    const own = withRow("test", (row) => ({ ...row, run: judged }));
    expect(gateJsonProblems(own, CHECKS)).toEqual([
      `row test: run ${judged}, expected ${judgeScript("test")}`,
    ]);
    const bare = 'node "$ALETHA_GATE_JUDGE/tools/gate/checks/typecheck.mjs"';
    const unrooted = withRow("typecheck", (row) => ({ ...row, run: bare }));
    expect(gateJsonProblems(unrooted, CHECKS)).toEqual([
      `row typecheck: run ${bare}, expected ${judgeScript("typecheck")}`,
    ]);
    const judgedRepoFiles = 'node tools/gate/checks/repo-files.mjs --root "$ALETHA_GATE_ROOT"';
    const early = withRow("repo-files", (row) => ({ ...row, run: judgedRepoFiles }));
    expect(gateJsonProblems(early, CHECKS)).toEqual([
      `row repo-files: run ${judgedRepoFiles}, expected ${judgeScript("repo-files")}`,
    ]);
    const bareSecrets = 'node "$ALETHA_GATE_JUDGE/tools/gate/checks/secrets.mjs"';
    const secrets = withRow("secrets", (row) => ({ ...row, run: bareSecrets }));
    expect(gateJsonProblems(secrets, CHECKS)).toEqual([
      `row secrets: run ${bareSecrets}, expected ${judgeScript("secrets")}`,
    ]);
    const judgedReview = 'node tools/review.mjs check --root "$ALETHA_GATE_ROOT"';
    const review = withRow("review", (row) => ({ ...row, run: judgedReview }));
    expect(gateJsonProblems(review, CHECKS)).toEqual([
      `row review: run ${judgedReview}, expected ${judgeCommand("tools/review.mjs")}`,
    ]);
    const bareAgentsMd = 'node "$ALETHA_GATE_JUDGE/tools/gate/checks/agents-md.mjs"';
    const agentsMd = withRow("agents-md", (row) => ({ ...row, run: bareAgentsMd }));
    expect(gateJsonProblems(agentsMd, CHECKS)).toEqual([
      `row agents-md: run ${bareAgentsMd}, expected ${judgeScript("agents-md")}`,
    ]);
  });

  it("a subcommand row without its subcommand, or with the one agents run by hand", () => {
    const ratchet = judgeCommand("tools/gate/checks/ratchet.mjs");
    for (const run of [
      'node "$ALETHA_GATE_JUDGE/tools/gate/checks/ratchet.mjs" --root "$ALETHA_GATE_ROOT"',
      'node "$ALETHA_GATE_JUDGE/tools/gate/checks/ratchet.mjs" update',
    ]) {
      const config = withRow("ratchet", (row) => ({ ...row, run }));
      expect(gateJsonProblems(config, CHECKS)).toEqual([
        `row ratchet: run ${run}, expected ${ratchet}`,
      ]);
    }
    const review = judgeCommand("tools/review.mjs");
    const byHand = 'node "$ALETHA_GATE_JUDGE/tools/review.mjs" check';
    const config = withRow("review", (row) => ({ ...row, run: byHand }));
    expect(gateJsonProblems(config, CHECKS)).toEqual([
      `row review: run ${byHand}, expected ${review}`,
    ]);
  });

  it("a former Stage 0 script row with another fix, without its fix, or in another phase", () => {
    const fixOf = (id) => SWAPPED.find(({ row }) => row.id === id).row.fix;
    const other = withRow("secrets", (row) => ({ ...row, fix: "ignore it" }));
    expect(gateJsonProblems(other, CHECKS)).toEqual([
      `row secrets: fix ignore it, expected ${fixOf("secrets")}`,
    ]);
    const dropped = withRow("dead-code", (row) => without(row, "fix"));
    expect(gateJsonProblems(dropped, CHECKS)).toEqual([
      `row dead-code: fix (none), expected ${fixOf("dead-code")}`,
    ]);
    const exec = withRow("actions-pinned", (row) => ({ ...row, phase: "exec" }));
    expect(gateJsonProblems(exec, CHECKS)).toEqual([
      "row actions-pinned: phase exec, expected static",
    ]);
  });

  it("a tool row whose tool searches its own config, another phase, or another fix", () => {
    const searching = "node_modules/.bin/eslint . --max-warnings 0";
    const lint = SWAPPED.find(({ row }) => row.id === "lint").row;
    const config = withRow("lint", (row) => ({ ...row, run: searching }));
    expect(gateJsonProblems(config, CHECKS)).toEqual([
      `row lint: run ${searching}, expected ${lint.run}`,
    ]);
    const test = withRow("test", (row) => ({ ...row, phase: "static" }));
    expect(gateJsonProblems(test, CHECKS)).toEqual(["row test: phase static, expected exec"]);
    const boundaries = SWAPPED.find(({ row }) => row.id === "boundaries").row;
    const fix = withRow("boundaries", (row) => ({ ...row, fix: "ignore it" }));
    expect(gateJsonProblems(fix, CHECKS)).toEqual([
      `row boundaries: fix ignore it, expected ${boundaries.fix}`,
    ]);
  });

  it("a swapped check back in CHECKS", () => {
    const back = [
      ...CHECKS,
      { id: "map-drift", phase: "static", fix: "update the map" },
      { id: "test", phase: "exec", fix: null },
      { id: "repo-files", phase: "static", fix: "delete CLAUDE.md" },
      { id: "review", phase: "static", fix: "review it" },
      { id: "agents-md", phase: "static", fix: "add the enforcer" },
      { id: "codeowners", phase: "static", fix: "regenerate it" },
      { id: "skills", phase: "static", fix: "correct the SKILL.md frontmatter" },
      { id: "corrections", phase: "static", fix: "line format" },
      { id: "evidence", phase: "static", fix: "capture it" },
      { id: "proof-rules", phase: "static", fix: "write summary.md" },
    ];
    expect(gateJsonProblems(mirror(CHECKS), back)).toEqual([
      "Stage 0 check test: swapped to its own command; remove it from CHECKS",
      "Stage 0 check repo-files: swapped to its own command; remove it from CHECKS",
      "Stage 0 check codeowners: swapped to aletha/codeowners; remove it from CHECKS",
      "Stage 0 check skills: swapped to aletha/skills; remove it from CHECKS",
      "Stage 0 check agents-md: swapped to its own command; remove it from CHECKS",
      "Stage 0 check corrections: swapped to aletha/corrections; remove it from CHECKS",
      "Stage 0 check map-drift: swapped to aletha/map-drift; remove it from CHECKS",
      "Stage 0 check evidence: swapped to aletha/evidence; remove it from CHECKS",
      "Stage 0 check proof-rules: swapped to its own command; remove it from CHECKS",
      "Stage 0 check review: swapped to its own command; remove it from CHECKS",
    ]);
  });

  it("a swapped row removed from the config, or out of its place", () => {
    const removed = mirror(CHECKS);
    removed.checks = removed.checks.filter((row) => row.id !== "feature-map");
    expect(gateJsonProblems(removed, CHECKS)).toEqual(["no row for swapped check feature-map"]);
    const secretsless = mirror(CHECKS);
    secretsless.checks = secretsless.checks.filter((row) => row.id !== "secrets");
    expect(gateJsonProblems(secretsless, CHECKS)).toEqual(["no row for swapped check secrets"]);
    const uncorrected = mirror(CHECKS);
    uncorrected.checks = uncorrected.checks.filter((row) => row.id !== "corrections");
    expect(gateJsonProblems(uncorrected, CHECKS)).toEqual(["no row for swapped check corrections"]);
    const unlinted = mirror(CHECKS);
    unlinted.checks = unlinted.checks.filter((row) => row.id !== "skills");
    expect(gateJsonProblems(unlinted, CHECKS)).toEqual(["no row for swapped check skills"]);
    const unproven = mirror(CHECKS);
    unproven.checks = unproven.checks.filter((row) => row.id !== "proof-rules");
    expect(gateJsonProblems(unproven, CHECKS)).toEqual(["no row for swapped check proof-rules"]);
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
    const first = mirror(CHECKS);
    first.checks = [...first.checks.slice(1), first.checks[0]];
    expect(first.checks.at(-1).id).toBe("format");
    expect(gateJsonProblems(first, CHECKS)).toEqual([
      `rows in order ${[...ids.slice(1), "format"].join(", ")}, expected ${ids.join(", ")}`,
    ]);
  });
});
