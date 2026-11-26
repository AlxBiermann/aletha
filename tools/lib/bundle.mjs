// The Stage 1 runner: the promoted product CLI (`tools/vendor/aletha.mjs`, built by
// `pnpm promote`) of a judging checkout, run against a judged tree. The bundle is the judging
// checkout's (in CI the default branch's `base/tools/`), never the judged tree's: a PR cannot
// change the code that judges it, and a `packages/cli` change reaches the gate only through a
// human-merged promote. It runs with the judged tree as working directory and needs nothing from
// the judged tree's `node_modules`.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ROOT, run, runForwarding } from "./sh.mjs";
import { BUNDLE } from "../promote.mjs";

/**
 * The branch a judged tree is compared against (`map drift`, `ratchet check --base`), as in
 * `review` and `ship`, spelled as a full ref: a tag named `origin/main` would win over the short
 * name.
 */
export const BASE_REF = "refs/remotes/origin/main";

/**
 * Runs the bundle of the checkout at `toolsRoot` with `args` in `root`: the result of `run`
 * (`{ code, stdout, stderr, out }`), or `{ missing }` naming the absent bundle. `options.input`
 * is its stdin, `options.timeout` (ms) ends it with `code` 124. With `options.signals` (the
 * launchers, #532) it runs through `runForwarding` and returns a promise of that result: a
 * SIGINT, SIGTERM or SIGHUP to this process is passed on to the bundle, which ends its checks.
 */
export function runBundle(args, root = ROOT, toolsRoot = ROOT, options = {}) {
  const bundle = join(toolsRoot, BUNDLE);
  if (!existsSync(bundle)) {
    return { missing: `${bundle} not found; run \`pnpm promote\` in ${toolsRoot}` };
  }
  const runner = options.signals === true ? runForwarding : run;
  return runner(process.execPath, [bundle, ...args], {
    cwd: root,
    env: { NO_COLOR: "1", FORCE_COLOR: "0" },
    input: options.input,
    timeout: options.timeout,
  });
}

/**
 * A gate check result from the bundle: green only on exit 0 with a result line matching `ok` on
 * stdout, so a bundle that exits 0 without judging stays red.
 */
export function bundleCheck(args, ok, root = ROOT, toolsRoot = ROOT) {
  const result = runBundle(args, root, toolsRoot);
  if (result.missing) return { status: "fail", output: result.missing };
  if (result.code === 0 && ok.test(result.stdout)) return { status: "pass" };
  const note =
    result.code === 0 ? `\n${BUNDLE} exited 0 without its result line (${ok.source})` : "";
  return { status: "fail", output: `${result.out}${note}` };
}
