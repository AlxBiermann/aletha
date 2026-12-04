// Stage 1 check `ratchet` (PRD G-2, G-1): for source files the size and complexity thresholds and
// the `node` preset of `@aletha/eslint-plugin`; for vitest's test files only the plugin's
// `test` preset (#380: no skipped or retried tests, no timers), no thresholds; `tools/vendor/`
// is not judged. The judged tree's ESLint runs with the protected config
// `eslint.config.ratchet.js` over `packages/` and `tools/`; the config loads the plugin from
// ALETHA_ESLINT_PLUGIN, which this check sets to the judging checkout's promoted plugin bundle
// (`PLUGIN_BUNDLE`), so the judged tree's plugin sources never run. The judging checkout's
// promoted CLI bundle (tools/lib/bundle.mjs) runs `aletha ratchet check --base`, which compares
// the violation counts per file and rule, and in a schema 2 baseline (#510) the measured value of
// each threshold violation, with the judged tree's `.aletha/baseline.json`, and that baseline with
// the one at `refs/remotes/origin/main`. A branch can neither add a violation to a file, grow an
// existing one (schema 2), nor raise its own baseline, and a count or value below the baseline is
// red until the baseline is lowered. Only a branch whose threshold config differs from its merge
// base with `refs/remotes/origin/main` (a protected change, merged by a human) gets
// `--admit-new-rules`: there the counts of a rule the baselines have never seen may enter. Phase
// `static`: the only code of the judged tree it loads is the protected config; the baseline is data.
//
// `node tools/gate/checks/ratchet.mjs check --root <dir>` is the `ratchet` row of
// `.aletha/gate.json` (#395, before Stage 0's `run.mjs --row ratchet`): `check(<dir>)` with the
// bundles of the checkout this script runs from, through `tool.mjs` (findings and exit 1, nothing
// and exit 0, a usage error exit 2).
//
// `… check --root <dir> --files <path…>` is the row's `edit` (#624), run after each edit through
// `aletha gate run --edited`: ESLint with the same config over the edited source files alone, then
// the bundle's `ratchet check --files`, each file against its own baseline entries; no base
// comparison and no slack, which the whole-tree `check` judges at stop.
//
// `node tools/gate/checks/ratchet.mjs update [--init]` runs the same ESLint call and the bundle's
// `ratchet update`: it lowers the baseline's counts and, in schema 2, its measured values after
// violations were fixed (`--init` creates it with both); on a branch whose config differs from the
// merge base it admits the new rules' counts instead, and refuses when no rule is new.
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { checkRow, main as rowMain } from "./tool.mjs";
import { BASE_REF, runBundle } from "../../lib/bundle.mjs";
import { ROOT, run } from "../../lib/sh.mjs";
import { BUNDLE, PLUGIN_BUNDLE } from "../../promote.mjs";

/** The threshold config, relative to the judged tree; protected by `**\/eslint.config.*`. */
export const RATCHET_CONFIG = "eslint.config.ratchet.js";
/** The baseline, relative to the judged tree. */
export const BASELINE = ".aletha/baseline.json";
/** The variable naming the plugin bundle `eslint.config.ratchet.js` imports. */
const PLUGIN_ENV = "ALETHA_ESLINT_PLUGIN";
const ADMIT = "--admit-new-rules";
const LINTED = ["packages", "tools"];
/** A source file the threshold config lints: a JS or TS extension, outside `tools/vendor/`. */
const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const FILES_OK = /^ratchet check ok: /m;
const OK =
  /^ratchet ok: .*\n(?:ratchet base: new rule .* admitted: .*\n)*(?:ratchet base ok: |ratchet base: no baseline at )/m;
const SLACK = /^ratchet ok: .*; \d+ count\(s\) below it/m;
const USAGE = "usage: node tools/gate/checks/ratchet.mjs update [--init]";

/**
 * Whether git sees the judged tree's threshold config (working tree included) differ from the one
 * at its merge base with `BASE_REF` (`git diff --quiet`, exit 1); a tracked config absent there
 * counts as changed. Anything else, a missing merge base or a git error, is `false`: nothing is
 * admitted, and `ratchet check --base` reports a missing ref itself.
 */
export function configChanged(root) {
  const base = run("git", ["merge-base", "HEAD", BASE_REF], { cwd: root });
  if (base.code !== 0) return false;
  const args = ["diff", "--quiet", "--no-ext-diff", base.stdout.trim(), "--", RATCHET_CONFIG];
  return run("git", args, { cwd: root }).code === 1;
}

/**
 * Lints `root` with the threshold config into `out` (`eslint -f json`), the plugin taken from the
 * checkout at `toolsRoot`. Returns `null` when ESLint judged (exit 0, or 1 for violations),
 * otherwise a failed check result naming the cause.
 */
function lintInto(
  out,
  root,
  toolsRoot,
  targets = LINTED.filter((dir) => existsSync(join(root, dir))),
) {
  const eslint = join(root, "node_modules", ".bin", "eslint");
  if (!existsSync(eslint)) {
    return { status: "fail", output: `${eslint} not found; run \`pnpm install\` in ${root}` };
  }
  const plugin = join(toolsRoot, PLUGIN_BUNDLE);
  if (!existsSync(plugin)) {
    return { status: "fail", output: `${plugin} not found; run \`pnpm promote\` in ${toolsRoot}` };
  }
  const args = ["--config", RATCHET_CONFIG, "--format", "json", "--output-file", out, ...targets];
  const env = { NO_COLOR: "1", FORCE_COLOR: "0", [PLUGIN_ENV]: plugin };
  const result = run(eslint, args, { cwd: root, env });
  if ((result.code === 0 || result.code === 1) && existsSync(out)) return null;
  const output = `eslint --config ${RATCHET_CONFIG} exited ${result.code}:\n${result.out}`;
  return { status: "fail", output };
}

/**
 * Calls `use(<path of the ESLint JSON>)` in a scratch directory, or returns ESLint's failure. The
 * output names the scratch file `<eslint json>`: it is gone once this returns.
 */
function withEslintJson(root, toolsRoot, use, targets = undefined) {
  const scratch = mkdtempSync(join(tmpdir(), "aletha-ratchet-"));
  try {
    const out = join(scratch, "eslint.json");
    const result = lintInto(out, root, toolsRoot, targets) ?? use(out);
    const output = result.output?.replaceAll(out, "<eslint json>");
    return output === undefined ? result : { ...result, output };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** A judged tree without a baseline: red, naming the way to get one. */
function missingBaseline(root) {
  const onBase = run("git", ["cat-file", "-e", `${BASE_REF}:${BASELINE}`], { cwd: root });
  const fix =
    onBase.code === 0
      ? `${BASE_REF} has one: merge it (git merge origin/main)`
      : "create it: node tools/gate/checks/ratchet.mjs update --init";
  return { status: "fail", output: `${BASELINE} is missing; ${fix}` };
}

/**
 * The bundle's verdict on the ESLint JSON at `json`. Green only on exit 0 with the `ratchet ok:`
 * line followed by a base line (after the lines of admitted rules), and without counts below the
 * baseline: a fix whose baseline was not lowered would leave room for the next violation.
 */
function judge(json, root, toolsRoot) {
  const args = ["ratchet", "check", "--eslint-json", json, "--baseline", BASELINE];
  const admit = configChanged(root) ? [ADMIT] : [];
  const ran = runBundle([...args, "--base", BASE_REF, ...admit], root, toolsRoot);
  if (ran.missing) return { status: "fail", output: ran.missing };
  if (ran.code !== 0) return { status: "fail", output: ran.out };
  if (!OK.test(ran.stdout)) {
    const note = `${BUNDLE} exited 0 without its result lines (${OK.source})`;
    return { status: "fail", output: `${ran.out}${note}` };
  }
  if (SLACK.test(ran.stdout)) {
    const note = `${BASELINE} allows more than the tree has: lower it with \`node tools/gate/checks/ratchet.mjs update\` and commit it`;
    return { status: "fail", output: `${ran.out}${note}` };
  }
  return { status: "pass" };
}

/** The gate check: the tree at `root` judged by the bundles of the checkout at `toolsRoot`. */
export function check(root = ROOT, toolsRoot = ROOT) {
  if (!existsSync(join(root, BASELINE))) return missingBaseline(root);
  return withEslintJson(root, toolsRoot, (json) => judge(json, root, toolsRoot));
}

/**
 * The files of `files` (repo-relative, as `gate run --edited` passes them) the threshold config
 * lints: under `packages/` or `tools/`, not `tools/vendor/`, with a JS or TS extension.
 */
function sourceFiles(files) {
  return files.filter(
    (file) =>
      LINTED.some((dir) => file.startsWith(`${dir}/`)) &&
      !file.startsWith("tools/vendor/") &&
      SOURCE.test(file),
  );
}

/**
 * The repo-relative POSIX paths ESLint reported in the JSON at `json`, run in `root`; ESLint
 * writes resolved paths, so `root` is resolved too.
 */
function lintedPaths(json, root) {
  const real = realpathSync(root);
  const results = JSON.parse(readFileSync(json, "utf8"));
  return new Set(results.map(({ filePath }) => relative(real, filePath).split(sep).join("/")));
}

/**
 * The bundle's verdict on `files` alone (`ratchet check --files`): each against its own entries
 * of the judged tree's baseline, only what is above it. A file the config ignores is not in the
 * ESLint results and is left out, as the product refuses a listed file it was not given.
 */
function judgeFiles(json, files, root, toolsRoot) {
  const linted = lintedPaths(json, root);
  const judged = files.filter((file) => linted.has(file));
  if (judged.length === 0) return { status: "pass" };
  // An array literal, so tools/lib/bundle-callers.test.mjs reads the subcommand.
  const ran = runBundle(
    ["ratchet", "check", "--files", ...judged, "--eslint-json", json, "--baseline", BASELINE],
    root,
    toolsRoot,
  );
  if (ran.missing) return { status: "fail", output: ran.missing };
  if (ran.code !== 0) return { status: "fail", output: ran.out };
  if (!FILES_OK.test(ran.stdout)) {
    const note = `${BUNDLE} exited 0 without its result line (${FILES_OK.source})`;
    return { status: "fail", output: `${ran.out}${note}` };
  }
  return { status: "pass" };
}

/**
 * The per-edit check (`check --root <dir> --files <path…>`, the `edit` of the `ratchet` row):
 * ESLint with the threshold config over the edited source files of `files` only, an ignored one
 * left out of its results (`--no-warn-ignored`), then `judgeFiles`. No base comparison and no
 * slack: those judge the whole tree at stop. Nothing to lint (no source file among them) is green.
 */
export function checkFiles(root, files, toolsRoot = ROOT) {
  if (!existsSync(join(root, BASELINE))) return missingBaseline(root);
  const targets = sourceFiles(files);
  if (targets.length === 0) return { status: "pass" };
  const use = (json) => judgeFiles(json, targets, root, toolsRoot);
  return withEslintJson(root, toolsRoot, use, ["--no-warn-ignored", ...targets]);
}

/** `update [--init]` in the repo at `root`; prints the bundle's output, returns its exit code. */
export function main(argv, root = ROOT) {
  const [command, ...flags] = argv.filter((arg) => arg !== "--");
  if (command !== "update" || flags.some((flag) => flag !== "--init")) {
    console.error(USAGE);
    return 1;
  }
  const admit = flags.length === 0 && configChanged(root) ? [ADMIT] : [];
  const result = withEslintJson(root, ROOT, (json) => {
    const ran = runBundle(
      ["ratchet", "update", "--eslint-json", json, "--baseline", BASELINE, ...flags, ...admit],
      root,
    );
    return ran.missing
      ? { status: "fail", output: ran.missing }
      : { status: ran.code === 0 ? "pass" : "fail", output: ran.out };
  });
  console.log(result.output.trimEnd());
  return result.status === "pass" ? 0 : 1;
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  const files = rest.indexOf("--files");
  if (command === "check" && files !== -1) {
    const edited = rest.slice(files + 1);
    const row = checkRow((root) => checkFiles(root, edited));
    rowMain("ratchet.mjs check", row, { argv: rest.slice(0, files) });
  } else if (command === "check") rowMain("ratchet.mjs check", checkRow(check), { argv: rest });
  else process.exitCode = main(process.argv.slice(2));
}
