// Stage 1 check `ratchet` (PRD G-2, G-1): size and complexity thresholds and the `node` preset of
// `@trellis/eslint-plugin`. The judged tree's ESLint runs with the protected config
// `eslint.config.ratchet.js` over `packages/` and `tools/`; the config loads the plugin from
// TRELLIS_ESLINT_PLUGIN, which this check sets to the judging checkout's promoted plugin bundle
// (`PLUGIN_BUNDLE`), so the judged tree's plugin sources never run. The judging checkout's
// promoted CLI bundle (tools/lib/bundle.mjs) runs `trellis ratchet check --base`, which compares
// the violation counts per file and rule with the judged tree's `.trellis/baseline.json`, and that
// baseline with the one at `refs/remotes/origin/main`. A branch can neither add a violation to a
// file nor raise its own baseline, and a count below the baseline is red until the baseline is
// lowered. Only a branch whose threshold config differs from its merge base with
// `refs/remotes/origin/main` (a protected change, merged by a human) gets `--admit-new-rules`:
// there the counts of a rule the baselines have never seen may enter. The counts do not measure
// size: a function already over a threshold can grow further (#116). Phase `static`: the only code
// of the judged tree it loads is the protected config; the baseline is data.
//
// `node tools/gate/checks/ratchet.mjs update [--init]` runs the same ESLint call and the bundle's
// `ratchet update`: it lowers the baseline after violations were fixed (`--init` creates it); on a
// branch whose config differs from the merge base it admits the new rules' counts instead, and
// refuses when no rule is new.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BASE_REF, runBundle } from "../../lib/bundle.mjs";
import { ROOT, run } from "../../lib/sh.mjs";
import { BUNDLE, PLUGIN_BUNDLE } from "../../promote.mjs";

/** The threshold config, relative to the judged tree; protected by `**\/eslint.config.*`. */
export const RATCHET_CONFIG = "eslint.config.ratchet.js";
/** The baseline, relative to the judged tree. */
export const BASELINE = ".trellis/baseline.json";
/** The variable naming the plugin bundle `eslint.config.ratchet.js` imports. */
export const PLUGIN_ENV = "TRELLIS_ESLINT_PLUGIN";
const ADMIT = "--admit-new-rules";
const LINTED = ["packages", "tools"];
const OK =
  /^ratchet ok: .*\n(?:ratchet base: new rule .* admitted: .*\n)*(?:ratchet base ok: |ratchet base: no baseline at )/m;
const SLACK = /^ratchet ok: .*; \d+ count\(s\) below it/m;
const USAGE = "usage: node tools/gate/checks/ratchet.mjs update [--init]";

/**
 * Whether the judged tree's threshold config (working tree included) differs from the one at its
 * merge base with `BASE_REF`; a config absent there counts as changed. Without a merge base it is
 * `false`: nothing is admitted, and `ratchet check --base` reports the missing ref itself.
 */
export function configChanged(root) {
  const base = run("git", ["merge-base", "HEAD", BASE_REF], { cwd: root });
  if (base.code !== 0) return false;
  const shown = run("git", ["show", `${base.stdout.trim()}:${RATCHET_CONFIG}`], { cwd: root });
  if (shown.code !== 0) return true;
  return shown.stdout !== readFileSync(join(root, RATCHET_CONFIG), "utf8");
}

/**
 * Lints `root` with the threshold config into `out` (`eslint -f json`), the plugin taken from the
 * checkout at `toolsRoot`. Returns `null` when ESLint judged (exit 0, or 1 for violations),
 * otherwise a failed check result naming the cause.
 */
function lintInto(out, root, toolsRoot) {
  const eslint = join(root, "node_modules", ".bin", "eslint");
  if (!existsSync(eslint)) {
    return { status: "fail", output: `${eslint} not found; run \`pnpm install\` in ${root}` };
  }
  const plugin = join(toolsRoot, PLUGIN_BUNDLE);
  if (!existsSync(plugin)) {
    return { status: "fail", output: `${plugin} not found; run \`pnpm promote\` in ${toolsRoot}` };
  }
  const dirs = LINTED.filter((dir) => existsSync(join(root, dir)));
  const args = ["--config", RATCHET_CONFIG, "--format", "json", "--output-file", out, ...dirs];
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
function withEslintJson(root, toolsRoot, use) {
  const scratch = mkdtempSync(join(tmpdir(), "trellis-ratchet-"));
  try {
    const out = join(scratch, "eslint.json");
    const result = lintInto(out, root, toolsRoot) ?? use(out);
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

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
