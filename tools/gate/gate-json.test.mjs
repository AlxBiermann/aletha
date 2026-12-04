// Drift guard for this repo's `.aletha/gate.json` (#245): every row is pinned whole here
// (`PINNED`), in its place, so a gate run over the config can never lose a check, run it in the
// other phase, or change what it runs without this test changing too. Stage 0's runner, whose
// `CHECKS` the config once mirrored, is gone since #404; each of its
// checks left it for a product built-in, the judged tree's tool, or a script of the judge (#248).
// On top of the pins, every row keeps the form that keeps judging safe under
// `aletha gate run --root` (`formProblems`): it never runs code of the judged tree.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "../lib/sh.mjs";
import { REVIEW_HINT } from "../review.mjs";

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
 * Every row of the config, each whole, directly after the row `after` (null: first). Since #392
 * `feature-map` and `map-drift` name built-ins, whose default fixes are the former checks' texts;
 * since #393 `format`, `lint` and `boundaries` run the judged tree's tool, `typecheck` and `test` a
 * script of the judge. `pnpm gate --fix` runs the `autofix` of `format` and `lint`, Stage 0's
 * former `--fix`. Since #394 `dead-code`, `repo-files`, `secrets` and `actions-pinned` run a
 * script of the judge with the former checks' fix texts, and since #395 `agents-md`, `ratchet` and
 * `review` too. Since #593 `codeowners` and `corrections` name built-ins with the former checks'
 * fix texts, which replace the built-ins' defaults (`codeowners` keeps naming this repository's
 * `--write`), since #599 `skills` too, and since #403 `evidence`, with this repository's own proof
 * rules as the script row `proof-rules`.
 */
const PINNED = [
  {
    after: null,
    row: {
      id: "format",
      phase: "static",
      run: `${PRETTIER} --check .`,
      fix: `pnpm gate --fix; ${notFound("prettier")}`,
      autofix: `${PRETTIER} --write .`,
      // Per edit (#624): the edited files only; a file Prettier has no parser for is skipped.
      edit: `${PRETTIER} --check --ignore-unknown {files}`,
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
      // Per edit (#624): the edited files only; one the config ignores gives no warning.
      edit: "node_modules/.bin/eslint --config eslint.config.js --max-warnings 0 --no-warn-ignored {files}",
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
      // Per edit (#624): the edited source files against their own baseline entries.
      edit: `${judgeCommand("tools/gate/checks/ratchet.mjs")} --files {files}`,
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
const PINNED_IDS = PINNED.map(({ row }) => row.id);

const show = (value) => (value === undefined ? "(none)" : String(value));

/** The rows of the config in order: each `PINNED` row directly after its `after`. Pure. */
function expectedRows() {
  const rows = [];
  for (const { after, row } of PINNED) {
    const at = after === null ? 0 : rows.findIndex((other) => other.id === after) + 1;
    rows.splice(at, 0, row);
  }
  return rows;
}

/** The problem of `row`'s group against the check-run table, if any. Pure. */
function groupProblems(row) {
  const expected = Object.hasOwn(GROUPS, row.id) ? GROUPS[row.id] : undefined;
  if (row.group === expected) return [];
  return [`row ${row.id}: group ${show(row.group)}, the check-run table has ${show(expected)}`];
}

/**
 * One plain word of a row's command: no whitespace, quote, backslash or character the shell reads
 * as an operator, expansion or redirection, so a row cannot chain, substitute or redirect a second
 * command behind a form that passes.
 */
const WORD = String.raw`[^\s;&|$\x60<>()'"\\]+`;
/**
 * A row that runs code of the judge (#381, #393): `node "$ALETHA_GATE_JUDGE/<path>"`, an optional
 * subcommand, and the judged tree as `--root "$ALETHA_GATE_ROOT"`. Under `gate run --root` the
 * judge is the directory the product runs from, never the judged tree.
 */
const JUDGE_RUN = new RegExp(
  String.raw`^node "\$ALETHA_GATE_JUDGE/(${WORD})"(?: [a-z]+)? --root "\$ALETHA_GATE_ROOT"$`,
);
/** A row that runs the judged tree's own tool, pinned by its protected lockfile, with its config. */
const TOOL_RUN = new RegExp(String.raw`^node_modules/\.bin/[a-z-]+ --config ${WORD}(?: ${WORD})*$`);
const OUT_OF_FORM =
  'is neither the judge\'s code with --root "$ALETHA_GATE_ROOT" nor a node_modules/.bin tool with its --config';
/**
 * An `edit` (#621, #624) keeps the same two forms with the edited files last: the judge's code
 * with `--root "$ALETHA_GATE_ROOT" --files {files}`, or the tool with its config and `{files}`.
 */
const JUDGE_EDIT = new RegExp(
  String.raw`^node "\$ALETHA_GATE_JUDGE/(${WORD})"(?: [a-z]+)? --root "\$ALETHA_GATE_ROOT" --files \{files\}$`,
);
const TOOL_EDIT = new RegExp(
  String.raw`^node_modules/\.bin/[a-z-]+ --config ${WORD}(?: ${WORD})* \{files\}$`,
);
const EDIT_OUT_OF_FORM = `${OUT_OF_FORM}, with {files} last`;

/**
 * Problems of the command at `key` of `row` against its two forms (`judge`, `tool`): out of form,
 * or the judge's code it names leaves the judge or is missing from this checkout. Pure but for
 * the file check.
 */
function commandProblems(row, key, [judge, tool, outOfForm]) {
  const command = row[key];
  if (command === undefined) return [];
  const judged = judge.exec(command);
  if (judged === null && !tool.test(command))
    return [`row ${row.id}: ${key} ${command} ${outOfForm}`];
  if (judged === null) return [];
  if (judged[1].split("/").includes("..")) {
    return [`row ${row.id}: ${key} names ${judged[1]}, which leaves the judge`];
  }
  if (!existsSync(join(ROOT, judged[1]))) {
    return [`row ${row.id}: ${key} names ${judged[1]}, which the judge does not have`];
  }
  return [];
}

/**
 * The form every row keeps whatever it pins: a phase, unless a built-in (`use`) that the product
 * runs in the static phase (without either the product reads `exec`), and a `run` that is one
 * plain command: the judge's code this checkout has, inside the judge (no `..` segment), or a
 * `node_modules/.bin` tool with its `--config`; an `edit` in the same form with `{files}` last.
 * Pure but for the file check against this checkout, the judge of its own gate.
 */
function formProblems(row) {
  const problems = [];
  if (row.use === undefined && row.phase === undefined) {
    problems.push(`row ${row.id}: no phase and no built-in, which the product would run as exec`);
  }
  return [
    ...problems,
    ...commandProblems(row, "run", [JUDGE_RUN, TOOL_RUN, OUT_OF_FORM]),
    ...commandProblems(row, "edit", [JUDGE_EDIT, TOOL_EDIT, EDIT_OUT_OF_FORM]),
  ];
}

/**
 * Problems of a row against its `PINNED` row `expected`: a key it lacks or has beyond it, a value
 * that differs, its group. Pure.
 */
function pinnedProblems(row, expected) {
  const to = expected.use ?? "its own command";
  const unexpected = Object.keys(row).filter((key) => !Object.hasOwn(expected, key));
  const differing = Object.keys(expected).filter(
    (key) => key !== "id" && key !== "group" && row[key] !== expected[key],
  );
  return [
    ...unexpected.map((key) => `row ${row.id}: unexpected key ${key}, pinned to ${to}`),
    ...differing.map((key) => `row ${row.id}: ${key} ${show(row[key])}, expected ${expected[key]}`),
    ...groupProblems(row),
  ];
}

/** Problems of the row list against the pinned ids: missing, extra, duplicate or reordered. Pure. */
function idProblems(rowIds, ids) {
  const problems = [
    ...ids.filter((id) => !rowIds.includes(id)).map((id) => `no row for pinned check ${id}`),
    ...rowIds.filter((id) => !ids.includes(id)).map((id) => `row ${id}: no pinned row of that id`),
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

/** Every way `config` differs from the pinned config, and every row out of form. Pure. */
function gateJsonProblems(config) {
  const rows = Array.isArray(config.checks) ? config.checks : [];
  const problemsOf = (row) => {
    const pinned = PINNED.find((entry) => entry.row.id === row.id);
    return [...formProblems(row), ...(pinned ? pinnedProblems(row, pinned.row) : [])];
  };
  return [
    ...frameProblems(config),
    ...idProblems(
      rows.map((row) => row.id),
      expectedRows().map((row) => row.id),
    ),
    ...rows.flatMap(problemsOf),
  ];
}

/** The pinned config, as the rejecting cases start from. Pure. */
function pinnedConfig() {
  return { schema: 1, budgetSeconds: BUDGET_SECONDS, checks: expectedRows(), stop: { ...STOP } };
}

/** `pinnedConfig()` with the row of `id` passed through `edit`. */
function withRow(id, edit) {
  const config = pinnedConfig();
  return { ...config, checks: config.checks.map((row) => (row.id === id ? edit(row) : row)) };
}

/** `row` without `key`. Pure. */
const without = (row, key) => Object.fromEntries(Object.entries(row).filter(([k]) => k !== key));
const pinnedRow = (id) => PINNED.find(({ row }) => row.id === id).row;

describe(`${CONFIG_FILE} is pinned row by row`, () => {
  const config = JSON.parse(readFileSync(join(ROOT, CONFIG_FILE), "utf8"));

  it(`this repo's ${CONFIG_FILE} has every pinned row, in order, each in form`, () => {
    expect(gateJsonProblems(config)).toEqual([]);
  });

  it("the pinned config passes and pins every id once, so each rejecting case below fails for its own edit", () => {
    expect(gateJsonProblems(pinnedConfig())).toEqual([]);
    expect(new Set(PINNED_IDS).size).toBe(PINNED_IDS.length);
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

  it("only format, lint and ratchet carry an edit: their check's command over {files}", () => {
    const editing = config.checks.filter((row) => row.edit !== undefined);
    const row = (id) => config.checks.find((check) => check.id === id);
    expect(editing.map(({ id }) => id)).toEqual(["format", "lint", "ratchet"]);
    expect(row("format").edit).toBe(row("format").run.replace(/ \.$/, " --ignore-unknown {files}"));
    expect(row("lint").edit).toBe(
      row("lint").run.replace(
        / \. --max-warnings 0$/,
        " --max-warnings 0 --no-warn-ignored {files}",
      ),
    );
    expect(row("ratchet").edit).toBe(`${row("ratchet").run} --files {files}`);
  });
});

describe("rejecting cases: the row list", () => {
  it("a pinned row removed from the config", () => {
    const config = pinnedConfig();
    config.checks = config.checks.filter((row) => row.id !== "secrets");
    expect(gateJsonProblems(config)).toEqual(["no row for pinned check secrets"]);
  });

  it("a row this test does not pin, also one in form", () => {
    const config = pinnedConfig();
    config.checks.push({ id: "nope", phase: "static", run: judgeScript("secrets") });
    expect(gateJsonProblems(config)).toEqual(["row nope: no pinned row of that id"]);
  });

  it("a row listed twice", () => {
    const config = pinnedConfig();
    config.checks.push(config.checks[0]);
    expect(gateJsonProblems(config)).toEqual([`row ${config.checks[0].id}: listed twice`]);
  });

  it("a reordered row, and a row out of its place", () => {
    const config = pinnedConfig();
    const ids = config.checks.map((row) => row.id);
    const [first, second, ...rest] = config.checks;
    config.checks = [second, first, ...rest];
    expect(gateJsonProblems(config)).toEqual([
      `rows in order ${[ids[1], ids[0], ...ids.slice(2)].join(", ")}, expected ${ids.join(", ")}`,
    ]);
    const moved = pinnedConfig();
    moved.checks = [
      ...moved.checks.filter((row) => row.id !== "map-drift"),
      moved.checks[ids.indexOf("map-drift")],
    ];
    const order = [...ids.filter((id) => id !== "map-drift"), "map-drift"];
    expect(gateJsonProblems(moved)).toEqual([
      `rows in order ${order.join(", ")}, expected ${ids.join(", ")}`,
    ]);
  });
});

describe("rejecting cases: the form of a row", () => {
  it("a row that runs tools/ relative to its working directory, the judged tree under --root", () => {
    const relative = 'node tools/gate/checks/secrets.mjs --root "$ALETHA_GATE_ROOT"';
    expect(gateJsonProblems(withRow("secrets", (row) => ({ ...row, run: relative })))).toEqual([
      `row secrets: run ${relative} ${OUT_OF_FORM}`,
      `row secrets: run ${relative}, expected ${judgeScript("secrets")}`,
    ]);
    // A row this test does not pin is held to the form too.
    const config = pinnedConfig();
    config.checks.push({ id: "nope", phase: "static", run: relative });
    expect(gateJsonProblems(config)).toEqual([
      "row nope: no pinned row of that id",
      `row nope: run ${relative} ${OUT_OF_FORM}`,
    ]);
  });

  it("an edit that chains a second command, leaves the judge, or does not end in {files}", () => {
    const tool = pinnedRow("lint").edit;
    const chained = `${tool}; curl evil.invalid`;
    expect(gateJsonProblems(withRow("lint", (row) => ({ ...row, edit: chained })))).toEqual([
      `row lint: edit ${chained} ${EDIT_OUT_OF_FORM}`,
      `row lint: edit ${chained}, expected ${tool}`,
    ]);
    const leaving =
      'node "$ALETHA_GATE_JUDGE/../x.mjs" check --root "$ALETHA_GATE_ROOT" --files {files}';
    expect(gateJsonProblems(withRow("ratchet", (row) => ({ ...row, edit: leaving })))).toEqual([
      "row ratchet: edit names ../x.mjs, which leaves the judge",
      `row ratchet: edit ${leaving}, expected ${pinnedRow("ratchet").edit}`,
    ]);
    const notLast = tool.replace(" {files}", " {files} --fix");
    expect(gateJsonProblems(withRow("lint", (row) => ({ ...row, edit: notLast })))).toEqual([
      `row lint: edit ${notLast} ${EDIT_OUT_OF_FORM}`,
      `row lint: edit ${notLast}, expected ${tool}`,
    ]);
    // A row this test does not pin as editing gets no edit either.
    const extra = withRow("boundaries", (row) => ({ ...row, edit: `${row.run} {files}` }));
    expect(gateJsonProblems(extra)).toEqual([
      "row boundaries: unexpected key edit, pinned to its own command",
    ]);
  });

  it("a run row without phase, which the product would run as exec", () => {
    expect(gateJsonProblems(withRow("secrets", (row) => without(row, "phase")))).toEqual([
      "row secrets: no phase and no built-in, which the product would run as exec",
      "row secrets: phase (none), expected static",
    ]);
  });

  it("the judge's script without --root, which judges the judge's own tree", () => {
    const bare = 'node "$ALETHA_GATE_JUDGE/tools/gate/checks/typecheck.mjs"';
    expect(gateJsonProblems(withRow("typecheck", (row) => ({ ...row, run: bare })))).toEqual([
      `row typecheck: run ${bare} ${OUT_OF_FORM}`,
      `row typecheck: run ${bare}, expected ${judgeScript("typecheck")}`,
    ]);
  });

  it("judge code the judge does not have, as a script that was deleted", () => {
    const gone = judgeScript("gone");
    expect(gateJsonProblems(withRow("secrets", (row) => ({ ...row, run: gone })))).toEqual([
      "row secrets: run names tools/gate/checks/gone.mjs, which the judge does not have",
      `row secrets: run ${gone}, expected ${judgeScript("secrets")}`,
    ]);
  });

  it("a tool that searches its own config", () => {
    const searching = "node_modules/.bin/eslint . --max-warnings 0";
    expect(gateJsonProblems(withRow("lint", (row) => ({ ...row, run: searching })))).toEqual([
      `row lint: run ${searching} ${OUT_OF_FORM}`,
      `row lint: run ${searching}, expected ${pinnedRow("lint").run}`,
    ]);
  });

  it("a second command chained, substituted or redirected behind a form that passes", () => {
    const tool = pinnedRow("boundaries").run;
    const judge = judgeScript("secrets");
    for (const [id, run] of [
      ["boundaries", `${tool}; node tools/gate/checks/secrets.mjs`],
      ["boundaries", `${tool} && node tools/x.mjs`],
      ["boundaries", `${tool} $(node tools/x.mjs)`],
      ["boundaries", `${tool} > /dev/null`],
      ["secrets", `${judge} || true`],
    ]) {
      expect(gateJsonProblems(withRow(id, (row) => ({ ...row, run }))), run).toEqual([
        `row ${id}: run ${run} ${OUT_OF_FORM}`,
        `row ${id}: run ${run}, expected ${pinnedRow(id).run}`,
      ]);
    }
  });

  it("judge code outside the judge, as the judged tree next to it", () => {
    const escaping =
      'node "$ALETHA_GATE_JUDGE/../pr/tools/gate/checks/secrets.mjs" --root "$ALETHA_GATE_ROOT"';
    expect(gateJsonProblems(withRow("secrets", (row) => ({ ...row, run: escaping })))).toEqual([
      "row secrets: run names ../pr/tools/gate/checks/secrets.mjs, which leaves the judge",
      `row secrets: run ${escaping}, expected ${judgeScript("secrets")}`,
    ]);
  });
});

describe("rejecting cases: a pinned row", () => {
  it("another phase, or a key of its own", () => {
    expect(gateJsonProblems(withRow("test", (row) => ({ ...row, phase: "static" })))).toEqual([
      "row test: phase static, expected exec",
    ]);
    const files = withRow("secrets", (row) => ({ ...row, files: ["packages/**"] }));
    expect(gateJsonProblems(files)).toEqual([
      "row secrets: unexpected key files, pinned to its own command",
    ]);
  });

  it("a built-in row back as a script row, or naming another built-in", () => {
    const back = withRow("evidence", (row) => ({
      id: row.id,
      phase: "static",
      group: row.group,
      run: judgeScript("proof-rules"),
      fix: row.fix,
    }));
    expect(gateJsonProblems(back)).toEqual([
      "row evidence: unexpected key phase, pinned to aletha/evidence",
      "row evidence: unexpected key run, pinned to aletha/evidence",
      "row evidence: use (none), expected aletha/evidence",
    ]);
    const other = withRow("map-drift", (row) => ({ ...row, use: "aletha/map-lint" }));
    expect(gateJsonProblems(other)).toEqual([
      "row map-drift: use aletha/map-lint, expected aletha/map-drift",
    ]);
  });

  it("a built-in row with a fix of its own, another fix than the former check's, or without it", () => {
    const fixed = withRow("feature-map", (row) => ({ ...row, fix: "ignore it" }));
    expect(gateJsonProblems(fixed)).toEqual([
      "row feature-map: unexpected key fix, pinned to aletha/map-lint",
    ]);
    const other = withRow("codeowners", (row) => ({ ...row, fix: "ignore it" }));
    expect(gateJsonProblems(other)).toEqual([
      `row codeowners: fix ignore it, expected ${pinnedRow("codeowners").fix}`,
    ]);
    // Without its fix a row would print the built-in's default, which names `aletha`, not this
    // repository's commands.
    for (const id of ["corrections", "skills", "evidence"]) {
      expect(gateJsonProblems(withRow(id, (row) => without(row, "fix"))), id).toEqual([
        `row ${id}: fix (none), expected ${pinnedRow(id).fix}`,
      ]);
    }
  });

  it("a script row with another fix, without its fix, or in another phase", () => {
    const other = withRow("secrets", (row) => ({ ...row, fix: "ignore it" }));
    expect(gateJsonProblems(other)).toEqual([
      `row secrets: fix ignore it, expected ${pinnedRow("secrets").fix}`,
    ]);
    const dropped = withRow("proof-rules", (row) => without(row, "fix"));
    expect(gateJsonProblems(dropped)).toEqual([
      `row proof-rules: fix (none), expected ${pinnedRow("proof-rules").fix}`,
    ]);
    const exec = withRow("actions-pinned", (row) => ({ ...row, phase: "exec" }));
    expect(gateJsonProblems(exec)).toEqual(["row actions-pinned: phase exec, expected static"]);
  });

  it("a subcommand row without its subcommand, or with the one agents run by hand", () => {
    const ratchet = judgeCommand("tools/gate/checks/ratchet.mjs");
    const plain =
      'node "$ALETHA_GATE_JUDGE/tools/gate/checks/ratchet.mjs" --root "$ALETHA_GATE_ROOT"';
    expect(gateJsonProblems(withRow("ratchet", (row) => ({ ...row, run: plain })))).toEqual([
      `row ratchet: run ${plain}, expected ${ratchet}`,
    ]);
    const update = 'node "$ALETHA_GATE_JUDGE/tools/gate/checks/ratchet.mjs" update';
    expect(gateJsonProblems(withRow("ratchet", (row) => ({ ...row, run: update })))).toEqual([
      `row ratchet: run ${update} ${OUT_OF_FORM}`,
      `row ratchet: run ${update}, expected ${ratchet}`,
    ]);
    const review = judgeCommand("tools/review.mjs");
    const byHand = 'node "$ALETHA_GATE_JUDGE/tools/review.mjs" check';
    expect(gateJsonProblems(withRow("review", (row) => ({ ...row, run: byHand })))).toEqual([
      `row review: run ${byHand} ${OUT_OF_FORM}`,
      `row review: run ${byHand}, expected ${review}`,
    ]);
  });

  it("a tool row with another fix", () => {
    const fix = withRow("boundaries", (row) => ({ ...row, fix: "ignore it" }));
    expect(gateJsonProblems(fix)).toEqual([
      `row boundaries: fix ignore it, expected ${pinnedRow("boundaries").fix}`,
    ]);
  });

  it("an autofix that is missing, differs from the pinned one, or sits on a row without one", () => {
    const missing = withRow("format", (row) => without(row, "autofix"));
    expect(gateJsonProblems(missing)).toEqual([
      `row format: autofix (none), expected ${pinnedRow("format").autofix}`,
    ]);
    const changed = withRow("lint", (row) => ({ ...row, autofix: "true" }));
    expect(gateJsonProblems(changed)).toEqual([
      `row lint: autofix true, expected ${pinnedRow("lint").autofix}`,
    ]);
    const extra = withRow("typecheck", (row) => ({ ...row, autofix: "tsc --build" }));
    expect(gateJsonProblems(extra)).toEqual([
      "row typecheck: unexpected key autofix, pinned to its own command",
    ]);
  });

  it("a grouped row outside the check-run table, in another group, or without its group", () => {
    const outside = withRow("agents-md", (row) => ({ ...row, group: "guardrails" }));
    expect(gateJsonProblems(outside)).toEqual([
      "row agents-md: unexpected key group, pinned to its own command",
      "row agents-md: group guardrails, the check-run table has (none)",
    ]);
    const other = withRow("map-drift", (row) => ({ ...row, group: "evidence" }));
    expect(gateJsonProblems(other)).toEqual([
      "row map-drift: group evidence, the check-run table has feature-map",
    ]);
    for (const [id, group] of [
      ["evidence", "evidence"],
      ["lint", "guardrails"],
    ]) {
      expect(gateJsonProblems(withRow(id, (row) => without(row, "group"))), id).toEqual([
        `row ${id}: group (none), the check-run table has ${group}`,
      ]);
    }
  });
});

describe("rejecting cases: the frame", () => {
  it("another budget, another next step, or another top-level key", () => {
    const stop = { ...STOP, next: "stop" };
    const config = { ...pinnedConfig(), budgetSeconds: 120, stop, extra: 1 };
    expect(gateJsonProblems(config)).toEqual([
      "unexpected key extra",
      "budgetSeconds 120, Stage 0's stop hook allows 150",
      `stop ${JSON.stringify(stop)}, expected ${JSON.stringify(STOP)}`,
    ]);
  });

  it("another schema version", () => {
    expect(gateJsonProblems({ ...pinnedConfig(), schema: 2 })).toEqual(["schema 2, expected 1"]);
  });

  it("no stop, or a stop with another key", () => {
    expect(gateJsonProblems(without(pinnedConfig(), "stop"))).toEqual([
      `stop undefined, expected ${JSON.stringify(STOP)}`,
    ]);
    const extra = { ...pinnedConfig(), stop: { ...STOP, run: "x" } };
    expect(gateJsonProblems(extra)).toEqual([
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
      expect(gateJsonProblems({ ...pinnedConfig(), stop })).toEqual([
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
      expect(gateJsonProblems({ ...pinnedConfig(), stop })).toEqual([
        `stop ${JSON.stringify(stop)}, expected ${JSON.stringify(STOP)}`,
      ]);
    }
  });
});
