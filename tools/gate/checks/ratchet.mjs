// Stage 1 check `ratchet` (PRD G-2, G-1): for source files the size and complexity thresholds and
// the `node` preset of `@aletha/eslint-plugin`; for vitest's test files the plugin's `test`
// preset (#380: no skipped or retried tests, no timers) and `max-lines` 600 (#783), no other
// threshold; `tools/vendor/` is not judged. The judged tree's ESLint runs with the protected
// config `eslint.config.ratchet.js` over `packages/` and `tools/`; the config loads the plugin from
// ALETHA_ESLINT_PLUGIN, which this check sets to the judging checkout's promoted plugin bundle
// (`PLUGIN_BUNDLE`), so the judged tree's plugin sources never run. The judging checkout's
// promoted CLI bundle (tools/lib/bundle.mjs) runs `aletha ratchet check --base`, which compares
// the violation counts per file and rule, and in a schema 2 baseline (#510) the measured value of
// each threshold violation, with the judged tree's `.aletha/baseline.json`, and that baseline with
// the one at `refs/remotes/origin/main`. A branch can neither add a violation to a file, grow an
// existing one (schema 2), nor raise its own baseline, and a count or value below the baseline is
// red until the baseline is lowered. Only a branch whose threshold config differs from its merge
// base with `refs/remotes/origin/main` (a protected change, merged by a human) gets an admission
// (#782): ESLint lints the same tree a second time with the merge base's config, written to a
// scratch file under `.aletha/.cache/` (inside the tree, so its imports resolve and the working
// directory stays ESLint's base path) and removed afterwards, and the bundle gets that report as
// `--admit-from`. So what the config change adds may enter, a changed threshold's counts and every
// count of a new rule, in old code and in code the same branch adds alike: only a violation the
// merge base's config also reports stays red. A config absent at the merge base gets no second
// run and admits nothing. Phase `static`: the only code of the judged tree it loads is the
// protected config, its own and the merge base's; the baseline is data.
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
// merge base it also admits what the config change adds, through the same second ESLint run.
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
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
/**
 * Where the merge base's config is written for the second ESLint run, relative to the judged
 * tree: inside it, so the config's imports resolve from the tree's `node_modules` and ESLint keeps
 * the working directory as base path; gitignored.
 */
const CACHE = ".aletha/.cache";
const LINTED = ["packages", "tools"];
/** A source file the threshold config lints: a JS or TS extension, outside `tools/vendor/`. */
const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const FILES_OK = /^ratchet check ok: /m;
const OK =
  /^ratchet ok: .*\n(?:ratchet base: admitted by the config change: .*\n)*(?:ratchet base ok: |ratchet base: no baseline at )/m;
const SLACK = /^ratchet ok: .*; \d+ count\(s\) below it/m;
const USAGE = "usage: node tools/gate/checks/ratchet.mjs update [--init]";

/**
 * The merge base of the judged tree's `HEAD` with `BASE_REF`, or `null` without one (or on a git
 * error): nothing is admitted then, and `ratchet check --base` reports a missing ref itself.
 */
function mergeBase(root) {
  const base = run("git", ["merge-base", "HEAD", BASE_REF], { cwd: root });
  return base.code === 0 ? base.stdout.trim() : null;
}

/**
 * Whether git sees the judged tree's threshold config (working tree included) differ from the one
 * at `base` (`git diff --quiet`, exit 1).
 */
function differsFrom(base, root) {
  const args = ["diff", "--quiet", "--no-ext-diff", base, "--", RATCHET_CONFIG];
  return run("git", args, { cwd: root }).code === 1;
}

/**
 * Lints `root` with `config` (relative to `root`, the threshold config by default) into `out`
 * (`eslint -f json`), the plugin taken from the checkout at `toolsRoot`. Returns `null` when
 * ESLint judged (exit 0, or 1 for violations), otherwise a failed check result naming the cause.
 */
function lintInto(
  out,
  root,
  toolsRoot,
  { config = RATCHET_CONFIG, targets = LINTED.filter((dir) => existsSync(join(root, dir))) } = {},
) {
  const eslint = join(root, "node_modules", ".bin", "eslint");
  if (!existsSync(eslint)) {
    return { status: "fail", output: `${eslint} not found; run \`pnpm install\` in ${root}` };
  }
  const plugin = join(toolsRoot, PLUGIN_BUNDLE);
  if (!existsSync(plugin)) {
    return { status: "fail", output: `${plugin} not found; run \`pnpm promote\` in ${toolsRoot}` };
  }
  const args = ["--config", config, "--format", "json", "--output-file", out, ...targets];
  const env = { NO_COLOR: "1", FORCE_COLOR: "0", [PLUGIN_ENV]: plugin };
  const result = run(eslint, args, { cwd: root, env });
  if ((result.code === 0 || result.code === 1) && existsSync(out)) return null;
  const output = `eslint --config ${config} exited ${result.code}:\n${result.out}`;
  return { status: "fail", output };
}

/**
 * Calls `use(<path of the ESLint JSON>)` in a scratch directory, or returns ESLint's failure. The
 * output names the scratch files `<eslint json>` and `<base eslint json>` (`admission`): they are
 * gone once this returns.
 */
function withEslintJson(root, toolsRoot, use, targets = undefined) {
  const scratch = mkdtempSync(join(tmpdir(), "aletha-ratchet-"));
  try {
    const out = join(scratch, "eslint.json");
    const result = lintInto(out, root, toolsRoot, { targets }) ?? use(out);
    const output = result.output
      ?.replaceAll(out, "<eslint json>")
      .replaceAll(baseJson(out), "<base eslint json>");
    return output === undefined ? result : { ...result, output };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Where `admission` writes the second ESLint run's report: next to the first one, at `json`. */
const baseJson = (json) => join(dirname(json), "base.json");

/**
 * The admission flags for the bundle's `ratchet check --base` and `update` on the tree linted into
 * `json`: on a config that differs from the merge base's, `--admit-from` with the same tree linted
 * a second time (same targets and plugin) with the merge base's config, written under `CACHE` and
 * removed in a `finally` (a run killed in between leaves it behind: gitignored and outside the
 * linted `packages/` and `tools/`, so it judges nothing; it is not swept, as a concurrent run may
 * still be using its own). None without a config change, or for a config absent at the merge
 * base. `{ fail }` holds ESLint's failure when it cannot judge with the merge base's config.
 */
function admission(json, root, toolsRoot) {
  const base = mergeBase(root);
  if (base === null || !differsFrom(base, root)) return { flags: [] };
  const shown = run("git", ["show", `${base}:${RATCHET_CONFIG}`], { cwd: root });
  if (shown.code !== 0) return { flags: [] };
  mkdirSync(join(root, CACHE), { recursive: true });
  const config = `${CACHE}/ratchet-base-${randomUUID()}.js`;
  const out = baseJson(json);
  try {
    writeFileSync(join(root, config), shown.stdout);
    const fail = lintInto(out, root, toolsRoot, { config });
    return fail === null ? { flags: ["--admit-from", out] } : { fail };
  } finally {
    rmSync(join(root, config), { force: true });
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
 * The bundle's verdict on the ESLint JSON at `json`, with `admit`'s flags (`admission`). Green only
 * on exit 0 with the `ratchet ok:` line followed by a base line (after the lines of what the config
 * change admitted), and without counts below the baseline: a fix whose baseline was not lowered
 * would leave room for the next violation.
 */
function judge(json, admit, root, toolsRoot) {
  const args = ["ratchet", "check", "--eslint-json", json, "--baseline", BASELINE];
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
  return withEslintJson(root, toolsRoot, (json) => {
    const admit = admission(json, root, toolsRoot);
    return admit.fail ?? judge(json, admit.flags, root, toolsRoot);
  });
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
  const result = withEslintJson(root, ROOT, (json) => {
    const admit = flags.length === 0 ? admission(json, root, ROOT) : { flags: [] };
    if (admit.fail) return admit.fail;
    const options = [...flags, ...admit.flags];
    const ran = runBundle(
      ["ratchet", "update", "--eslint-json", json, "--baseline", BASELINE, ...options],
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
