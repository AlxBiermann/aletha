// Stage 0 gate:
// `node tools/gate/run.mjs [--only a,b] [--phase static|exec] [--root <dir>] [--fix] [--durations]`.
// Without flags it runs every check. Since #385 `pnpm gate` and pre-push run the product
// (`tools/gate/launch.mjs`), whose `.aletha/gate.json` rows run this file's checks one by one
// (`--row`, below). The required CI job `gate` (.github/workflows/gate.yml) still runs the default
// branch's copy of this file with `--phase static --root pr` until #387.
// `--row <id> [--root <dir>]` runs one check for a row of `.aletha/gate.json` and prints only
// that check's own output, so the product runner's report of the row is Stage 0's (#381).
import { existsSync, readdirSync, statSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import * as actionsPinned from "./checks/actions-pinned.mjs";
import * as agentsMd from "./checks/agents-md.mjs";
import * as codeowners from "./checks/codeowners.mjs";
import * as corrections from "./checks/corrections.mjs";
import * as deadCode from "./checks/dead-code.mjs";
import * as evidence from "./checks/evidence.mjs";
import * as featureMap from "./checks/feature-map.mjs";
import * as ratchet from "./checks/ratchet.mjs";
import * as repoFiles from "./checks/repo-files.mjs";
import * as secrets from "./checks/secrets.mjs";
import * as skills from "./checks/skills.mjs";
import * as testWorkers from "./checks/test-workers.mjs";
import { ROOT, run } from "../lib/sh.mjs";
import { REVIEW_HINT, reviewCheck } from "../review.mjs";

/**
 * `static` checks read the judged tree as data; the only code of it they may load is protected
 * config (`eslint.config.js`, `eslint.config.ratchet.js`, `.dependency-cruiser.cjs`). `exec`
 * checks run the judged tree's code (tests, `vitest.config.ts`). A new check that executes
 * anything else from the tree is `exec`.
 */
export const PHASES = ["static", "exec"];

const USAGE =
  "usage: node tools/gate/run.mjs [--only a,b] [--phase static|exec] [--root <dir>] [--fix] [--durations] | --row <id> [--root <dir>]";
const ROW_ALONE = "--row takes one check id and no --only, --phase, --fix or --durations";
// `--durations` appends each check's seconds to its line; without it the report is the one the
// product runner's parity test compares byte for byte (packages/cli/src/gate/run.test.ts).
const SWITCHES = ["--fix", "--durations"];
const MAX_OUTPUT_LINES = 40;
const TOOL_ENV = { NO_COLOR: "1", FORCE_COLOR: "0" };
// Every tool gets its config path: a tool that searches for its own config would also pick up an
// unprotected nested one (`packages/x/eslint.config.js`, `packages/x/.prettierrc`, `.editorconfig`).
// The paths are relative to the judged tree, which is the tool's working directory.
const PRETTIER_CONFIG = [
  "--config",
  ".prettierrc.json",
  "--ignore-path",
  ".prettierignore",
  "--no-editorconfig",
];
const ESLINT_CONFIG = ["--config", "eslint.config.js"];

/** Runs `<root>/node_modules/.bin/<name>` in `root`; a missing binary is a red check. */
function tool(name, args, root) {
  const bin = join(root, "node_modules", ".bin", name);
  if (!existsSync(bin)) {
    return { status: "fail", output: `${bin} not found; run \`pnpm install\` in ${root}` };
  }
  const result = run(bin, args, { cwd: root, env: TOOL_ENV });
  return { status: result.code === 0 ? "pass" : "fail", output: result.out };
}

function packageTsconfigs(root) {
  const packagesDir = join(root, "packages");
  if (!existsSync(packagesDir)) return [];
  return readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `packages/${entry.name}/tsconfig.json`)
    .filter((file) => existsSync(join(root, file)))
    .sort();
}

function typecheck(root) {
  const configs = packageTsconfigs(root);
  if (configs.length === 0) return { status: "skip", reason: "no packages/*/tsconfig.json" };
  const results = configs.map((config) => ({
    config,
    ...tool("tsc", ["--noEmit", "-p", config], root),
  }));
  const failed = results.filter((result) => result.status === "fail");
  return failed.length === 0
    ? { status: "pass" }
    : { status: "fail", output: failed.map((r) => `${r.config}:\n${r.output}`).join("\n") };
}

function boundaries(root) {
  const roots = ["packages", "tools"].filter((dir) => existsSync(join(root, dir)));
  if (roots.length === 0) return { status: "skip", reason: "neither packages/ nor tools/ exists" };
  return tool("depcruise", ["--config", ".dependency-cruiser.cjs", ...roots], root);
}

/** vitest with the worker cap of `checks/test-workers.mjs`; a bad override is red before it runs. */
function testSuite(root, env) {
  const vitest = testWorkers.vitestArgs(env, availableParallelism());
  return vitest.error
    ? { status: "fail", output: vitest.error }
    : tool("vitest", vitest.args, root);
}

/** Ordered registry. `run({ root, env })` judges the tree at `root`. */
export const CHECKS = [
  {
    id: "format",
    phase: "static",
    fix: "pnpm gate --fix",
    run: ({ root }) => tool("prettier", [...PRETTIER_CONFIG, "--check", "."], root),
  },
  {
    id: "lint",
    phase: "static",
    fix: "follow the rule message; exceptions only via a ticket that changes eslint.config.js",
    run: ({ root }) => tool("eslint", [...ESLINT_CONFIG, ".", "--max-warnings", "0"], root),
  },
  { id: "typecheck", phase: "static", fix: null, run: ({ root }) => typecheck(root) },
  {
    id: "test",
    phase: "exec",
    fix: null,
    run: ({ root, env }) => testSuite(root, env),
  },
  {
    id: "boundaries",
    phase: "static",
    fix: "keep the dependency direction described in docs/architecture/packages.md",
    run: ({ root }) => boundaries(root),
  },
  {
    id: "dead-code",
    phase: "static",
    fix: `delete the unused export or file, or use it; a file that runs on its own (a bin, a script a command runs, a test helper) is an entry in ${deadCode.DATA_FILE} with its reason (protected, human-merged)`,
    run: ({ root }) => deadCode.check(root),
  },
  {
    id: "repo-files",
    phase: "static",
    fix: "agent instructions live in AGENTS.md; delete CLAUDE.md. Of two paths that differ only by case, keep one. Delete or untrack node_modules paths",
    run: ({ root }) => repoFiles.check(root),
  },
  {
    id: "secrets",
    phase: "static",
    fix: "remove the secret (and revoke it if real); tests and proofs build secret-shaped strings at run time",
    run: ({ root }) => secrets.check(root),
  },
  {
    id: "actions-pinned",
    phase: "static",
    fix: "pin each action by commit SHA with its tag in a trailing comment; the SHA: gh api repos/<owner>/<repo>/commits/<tag> --jq .sha",
    run: ({ root }) => actionsPinned.check(root),
  },
  // Stage 0 renderer, byte for byte the product's (fixtures/codeowners/ pins both).
  {
    id: "codeowners",
    phase: "static",
    fix: `regenerate it: node tools/gate/checks/codeowners.mjs --write, and commit ${codeowners.CODEOWNERS_FILE}; a policy without codeOwner and agentPaths predates them: git merge origin/main`,
    run: ({ root }) => codeowners.check(root),
  },
  {
    id: "skills",
    phase: "static",
    fix: "correct the SKILL.md frontmatter",
    run: ({ root }) => skills.check(root),
  },
  {
    id: "agents-md",
    phase: "static",
    fix: "add the enforcer or delete the rule",
    run: ({ root }) =>
      agentsMd.check(
        CHECKS.map((c) => c.id),
        root,
      ),
  },
  {
    id: "corrections",
    phase: "static",
    fix: "line format: see the `correct` skill",
    run: ({ root }) => corrections.check(root),
  },
  // Stage 1: the promoted bundle of this checkout judges the tree at `root` (checks/feature-map.mjs).
  {
    id: "feature-map",
    phase: "static",
    fix: "repair what each finding names in the map file: frontmatter (covers, last_verified, status), the four H2 sections in order, no placeholders; format: .agents/skills/verify-aletha/features/README.md",
    run: ({ root }) => featureMap.lint(root),
  },
  {
    id: "map-drift",
    phase: "static",
    fix: "update each named map file, drive the feature again (verify-aletha skill), set last_verified; commit the map with the change",
    run: ({ root }) => featureMap.drift(root),
  },
  // Stage 1 too: thresholds of eslint.config.ratchet.js, baseline only shrinks (checks/ratchet.mjs).
  {
    id: "ratchet",
    phase: "static",
    fix: "fix each offender as its message says: a threshold rule (a count or a measured value above the allowed one): split the function or file; a plugin rule (aletha/…): the `Fix:` text under its count; the baseline only shrinks: after fixing, lower it with `node tools/gate/checks/ratchet.mjs update` and commit it; a count above origin/main's that this branch did not raise, or no baseline in the tree: `git merge origin/main`; a new rule enters the baseline only through a human-merged change to eslint.config.ratchet.js, and raising the baseline is an owner decision",
    run: ({ root }) => ratchet.check(root),
  },
  {
    id: "evidence",
    phase: "static",
    fix: 'node tools/evidence.mjs run <P-id> "<claim>" -- <command>, or node tools/evidence.mjs rerun; summary.md: write or fix it as the work-ticket skill says ("Summary for the owner")',
    run: ({ root, env }) => evidence.check(root, env),
  },
  {
    id: "review",
    phase: "static",
    fix: `have a second agent review the diff and record review.json: ${REVIEW_HINT}`,
    run: ({ root, env }) => reviewCheck(env, root),
  },
];

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, "g");

function outputExcerpt(output) {
  const lines = (output ?? "").replace(ANSI, "").replace(/\r\n/g, "\n").trim().split("\n");
  if (lines.length === 1 && lines[0] === "") return ["(no output)"];
  if (lines.length <= MAX_OUTPUT_LINES) return lines;
  return [
    ...lines.slice(0, MAX_OUTPUT_LINES),
    `… ${lines.length - MAX_OUTPUT_LINES} more lines (run the check alone to see all)`,
  ];
}

function flagValue(argv, i, name) {
  const arg = argv[i];
  return arg === name
    ? { value: argv[i + 1], next: i + 1 }
    : { value: arg.slice(name.length + 1), next: i };
}

function isFlag(arg, name) {
  return arg === name || arg.startsWith(`${name}=`);
}

/** The check ids of a comma list: `{ ids }`, or `{ error }` naming the unknown ones. Pure. */
function checkIds(value) {
  const valid = CHECKS.map((c) => c.id);
  const ids = (value ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id !== "");
  const unknown = ids.filter((id) => !valid.includes(id));
  if (ids.length > 0 && unknown.length === 0) return { ids };
  return {
    error: `unknown check id(s): ${unknown.join(", ") || "(none given)"}; valid: ${valid.join(", ")}`,
  };
}

/** `--root`'s value resolved against `cwd`: `{ root }`, or `{ error }` unless a directory. */
function rootDir(value, cwd) {
  if (!value) return { error: `--root needs a directory; ${USAGE}` };
  const root = resolve(cwd, value);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    return { error: `--root ${value}: ${root} is not a directory` };
  }
  return { root };
}

/** Each value flag: the option it sets from its value, or `{ error }`. */
const VALUE_FLAGS = {
  "--only": (value) => {
    const { ids, error } = checkIds(value);
    return error ? { error } : { only: ids };
  },
  "--row": (value) => {
    const { ids, error } = checkIds(value);
    if (error) return { error };
    return ids.length === 1 ? { row: ids[0] } : { error: ROW_ALONE };
  },
  "--phase": (value) =>
    PHASES.includes(value)
      ? { phase: value }
      : { error: `unknown phase "${value ?? ""}"; valid: ${PHASES.join(", ")}` },
  "--root": (value, cwd) => rootDir(value, cwd),
};

/** `--row` with a second `--row` or anything that selects or changes the run. Pure. */
function rowConflict(options, rows) {
  const others = options.only !== null || options.phase !== null;
  return rows > 1 || (rows === 1 && (others || options.fix || options.durations));
}

/**
 * Parses the gate's arguments: `{ only, phase, row, root, fix, durations }` or `{ error }`.
 * `--root` is resolved against `cwd` and must be a directory; `--row` stands alone.
 */
export function parseArgs(argv, cwd = process.cwd()) {
  const options = { only: null, phase: null, row: null, root: ROOT, fix: false, durations: false };
  let rows = 0;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const flag = Object.keys(VALUE_FLAGS).find((name) => isFlag(arg, name));
    if (arg === "--") continue;
    if (SWITCHES.includes(arg)) {
      options[arg.slice(2)] = true;
      continue;
    }
    if (flag === undefined) return { error: `unknown argument "${arg}"; ${USAGE}` };
    const { value, next } = flagValue(argv, i, flag);
    i = next;
    const parsed = VALUE_FLAGS[flag](value, cwd);
    if (parsed.error) return parsed;
    if (flag === "--row") rows++;
    Object.assign(options, parsed);
  }
  return rowConflict(options, rows) ? { error: ROW_ALONE } : options;
}

/**
 * The checks `--only` and `--phase` select, in registry order: `{ checks }`, or `{ error }` when
 * the two exclude each other. Pure.
 */
export function selectChecks({ only = null, phase = null } = {}) {
  const checks = CHECKS.filter(
    (c) => (only === null || only.includes(c.id)) && (phase === null || c.phase === phase),
  );
  if (checks.length > 0) return { checks };
  const phases = (only ?? []).map((id) => `${id} is ${CHECKS.find((c) => c.id === id)?.phase}`);
  return { error: `--phase ${phase} with --only selects no check (${phases.join(", ")})` };
}

/** Runs one check; a check that throws is red. `seconds`: its wall time by `clock` (ms). */
function runCheck(check, { root, env, clock }) {
  const start = clock();
  let result;
  try {
    result = check.run({ root, env });
  } catch (error) {
    result = { status: "fail", output: error.stack ?? String(error) };
  }
  return { check, result, seconds: (clock() - start) / 1000 };
}

/** The check's report line; with `durations`, followed by its seconds: `✔ test (12.3 s)`. */
function statusLine({ check, result, seconds }, durations) {
  let line = `✖ ${check.id}`;
  if (result.status === "pass") line = `✔ ${check.id}`;
  else if (result.status === "skip") line = `– ${check.id} (${result.reason})`;
  return durations ? `${line} (${seconds.toFixed(1)} s)` : line;
}

/**
 * Runs `checks` against the tree at `root` and returns `{ report, green }`. `durations` appends
 * each check's seconds to its line; `clock` (milliseconds) is replaceable for tests.
 */
export function runGate({
  checks = CHECKS,
  fix = false,
  root = ROOT,
  env = process.env,
  durations = false,
  clock = () => performance.now(),
} = {}) {
  const lines = [];
  if (fix) {
    // Missing binaries surface again as red format/lint checks below.
    tool("prettier", [...PRETTIER_CONFIG, "--write", "."], root);
    tool("eslint", [...ESLINT_CONFIG, ".", "--fix"], root);
  }
  const results = checks.map((check) => runCheck(check, { root, env, clock }));
  for (const entry of results) lines.push(statusLine(entry, durations));
  const red = results.filter(({ result }) => result.status === "fail");
  for (const { check, result } of red) {
    lines.push("", `✖ ${check.id}`, ...outputExcerpt(result.output));
    if (check.fix) lines.push(`fix: ${check.fix}`);
  }
  const green = red.length === 0;
  lines.push("", green ? "gate: GREEN" : `gate: RED (${red.map((r) => r.check.id).join(", ")})`);
  return { report: lines.join("\n"), green };
}

/**
 * Runs `check` for a row of `.aletha/gate.json` against the tree at `root`: `{ output, green }`.
 * `output` is only the check's own: a red check's output, a skipped check's reason, nothing for a
 * pass. No status, `fix:` or `gate:` line: the product runner prints those for the row, so its
 * report of the row is the one `runGate` prints for the check.
 */
export function runRow(check, { root = ROOT, env = process.env } = {}) {
  const { result } = runCheck(check, { root, env, clock: () => 0 });
  if (result.status === "fail") return { output: result.output ?? "", green: false };
  return { output: result.status === "skip" ? result.reason : "", green: true };
}

/** Runs the gate, or with `--row` one check; returns the exit code. */
function main(options) {
  if (options.row !== null) {
    const check = CHECKS.find((c) => c.id === options.row);
    const { output, green } = runRow(check, options);
    if (output !== "") console.log(output);
    return green ? 0 : 1;
  }
  const selection = selectChecks(options);
  if (selection.error) {
    console.error(selection.error);
    return 1;
  }
  const { report, green } = runGate({ ...options, checks: selection.checks });
  console.log(report);
  return green ? 0 : 1;
}

if (import.meta.main) {
  const options = parseArgs(process.argv.slice(2));
  if (options.error) console.error(options.error);
  process.exitCode = options.error ? 1 : main(options);
}
