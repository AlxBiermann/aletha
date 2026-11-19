// Stage 1 check `ratchet` (PRD G-2): size and complexity thresholds. The judged tree's ESLint runs
// with the protected threshold config `eslint.config.ratchet.js` over `packages/` and `tools/`; the
// judging checkout's promoted bundle (tools/lib/bundle.mjs) runs `trellis ratchet check --base`,
// which compares the violation counts per file and rule with the judged tree's
// `.trellis/baseline.json`, and that baseline with the one at `refs/remotes/origin/main`. A branch
// can neither add a violation to a file nor raise its own baseline, and a count below the baseline
// is red until the baseline is lowered. The counts do not measure size: a function already over a
// threshold can grow further (#116). Phase `static`: the only code of the judged tree it loads is
// the protected config; the baseline is data.
//
// `node tools/gate/checks/ratchet.mjs update [--init]` runs the same ESLint call and the bundle's
// `ratchet update`: it lowers the baseline after violations were fixed (`--init` creates it).
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BASE_REF, runBundle } from "../../lib/bundle.mjs";
import { ROOT, run } from "../../lib/sh.mjs";
import { BUNDLE } from "../../promote.mjs";

/** The threshold config, relative to the judged tree; protected by `**\/eslint.config.*`. */
export const RATCHET_CONFIG = "eslint.config.ratchet.js";
/** The baseline, relative to the judged tree. */
export const BASELINE = ".trellis/baseline.json";
const LINTED = ["packages", "tools"];
const OK = /^ratchet ok: .*\n(?:ratchet base ok: |ratchet base: no baseline at )/m;
const SLACK = /^ratchet ok: .*; \d+ count\(s\) below it/m;
const USAGE = "usage: node tools/gate/checks/ratchet.mjs update [--init]";

/**
 * Lints `root` with the threshold config into `out` (`eslint -f json`). Returns `null` when ESLint
 * judged (exit 0, or 1 for violations), otherwise a failed check result with ESLint's output.
 */
function lintInto(out, root) {
  const eslint = join(root, "node_modules", ".bin", "eslint");
  if (!existsSync(eslint)) {
    return { status: "fail", output: `${eslint} not found; run \`pnpm install\` in ${root}` };
  }
  const dirs = LINTED.filter((dir) => existsSync(join(root, dir)));
  const args = ["--config", RATCHET_CONFIG, "--format", "json", "--output-file", out, ...dirs];
  const result = run(eslint, args, { cwd: root, env: { NO_COLOR: "1", FORCE_COLOR: "0" } });
  if ((result.code === 0 || result.code === 1) && existsSync(out)) return null;
  const output = `eslint --config ${RATCHET_CONFIG} exited ${result.code}:\n${result.out}`;
  return { status: "fail", output };
}

/** Calls `use(<path of the ESLint JSON>)` in a scratch directory, or returns ESLint's failure. */
function withEslintJson(root, use) {
  const scratch = mkdtempSync(join(tmpdir(), "trellis-ratchet-"));
  try {
    const out = join(scratch, "eslint.json");
    return lintInto(out, root) ?? use(out);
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
 * line followed by a base line, and without counts below the baseline: a fix whose baseline was
 * not lowered would leave room for the next violation.
 */
function judge(json, root, toolsRoot) {
  const args = ["ratchet", "check", "--eslint-json", json, "--baseline", BASELINE];
  const ran = runBundle([...args, "--base", BASE_REF], root, toolsRoot);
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

/** The gate check: the tree at `root` judged by the bundle of the checkout at `toolsRoot`. */
export function check(root = ROOT, toolsRoot = ROOT) {
  if (!existsSync(join(root, BASELINE))) return missingBaseline(root);
  return withEslintJson(root, (json) => judge(json, root, toolsRoot));
}

/** `update [--init]` in the repo at `root`; prints the bundle's output, returns its exit code. */
export function main(argv, root = ROOT) {
  const [command, ...flags] = argv.filter((arg) => arg !== "--");
  if (command !== "update" || flags.some((flag) => flag !== "--init")) {
    console.error(USAGE);
    return 1;
  }
  const result = withEslintJson(root, (json) => {
    const ran = runBundle(
      ["ratchet", "update", "--eslint-json", json, "--baseline", BASELINE, ...flags],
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
