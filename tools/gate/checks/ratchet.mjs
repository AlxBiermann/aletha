// Stage 1 check `ratchet`: size and complexity thresholds that existing code may only shrink
// toward (PRD G-2). The judged tree's ESLint runs with the protected threshold config
// `eslint.config.ratchet.js` over `packages/` and `tools/`; the judging checkout's promoted bundle
// (tools/lib/bundle.mjs) runs `trellis ratchet check --base`, which compares the counts with the
// judged tree's `.trellis/baseline.json` and that baseline with the one at
// `refs/remotes/origin/main`, so a branch can neither add violations nor raise its own baseline.
// Phase `static`: the only code of the judged tree it loads is the protected config; the baseline
// is data.
//
// `node tools/gate/checks/ratchet.mjs update [--init]` runs the same ESLint call and the bundle's
// `ratchet update`: it lowers the baseline after violations were fixed (`--init` creates it).
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BASE_REF, bundleCheck, runBundle } from "../../lib/bundle.mjs";
import { ROOT, run } from "../../lib/sh.mjs";

/** The threshold config, relative to the judged tree; protected by `**\/eslint.config.*`. */
export const RATCHET_CONFIG = "eslint.config.ratchet.js";
/** The baseline, relative to the judged tree. */
export const BASELINE = ".trellis/baseline.json";
const LINTED = ["packages", "tools"];
const OK = /^ratchet ok: .*\n(?:ratchet base ok: |ratchet base: no baseline at )/m;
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

/** The gate check: the tree at `root` judged by the bundle of the checkout at `toolsRoot`. */
export function check(root = ROOT, toolsRoot = ROOT) {
  if (!existsSync(join(root, BASELINE))) return missingBaseline(root);
  return withEslintJson(root, (json) =>
    bundleCheck(
      ["ratchet", "check", "--eslint-json", json, "--baseline", BASELINE, "--base", BASE_REF],
      OK,
      root,
      toolsRoot,
    ),
  );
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
