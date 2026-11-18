// Stage 1 checks: the promoted product CLI (`tools/vendor/trellis.mjs`, built by `pnpm promote`)
// judges the feature map. The bundle is the one next to this file, in the judging checkout (in CI
// the default branch's `base/tools/`), never the judged tree's: a PR cannot change the code that
// judges it, and a `packages/cli` change reaches the gate only through a human-merged promote.
// It runs with the judged tree as working directory and reads it as data (map files, git history),
// so both checks are phase `static`. It needs nothing from the judged tree's `node_modules`.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ROOT, run } from "../../lib/sh.mjs";
import { BUNDLE } from "../../promote.mjs";

/**
 * The branch the judged tree's commits are compared against, as in `review` and `ship`, spelled
 * as a full ref: a tag named `origin/main` would win over the short name and empty the diff.
 */
export const DRIFT_BASE = "refs/remotes/origin/main";

/**
 * Runs the bundle of the checkout at `toolsRoot` with `args` in `root`. Green only on exit 0 with
 * a result line matching `ok` on stdout, so a bundle that exits 0 without judging stays red.
 */
function trellis(args, ok, root, toolsRoot) {
  const bundle = join(toolsRoot, BUNDLE);
  if (!existsSync(bundle)) {
    return { status: "fail", output: `${bundle} not found; run \`pnpm promote\` in ${toolsRoot}` };
  }
  const result = run(process.execPath, [bundle, ...args], {
    cwd: root,
    env: { NO_COLOR: "1", FORCE_COLOR: "0" },
  });
  if (result.code === 0 && ok.test(result.stdout)) return { status: "pass" };
  const note =
    result.code === 0 ? `\n${BUNDLE} exited 0 without its result line (${ok.source})` : "";
  return { status: "fail", output: `${result.out}${note}` };
}

/** `trellis map lint` on every `.agents/skills/verify-*\/features/*.md` of the tree at `root`. */
export function lint(root = ROOT, toolsRoot = ROOT) {
  return trellis(["map", "lint"], /^map lint ok: [1-9]\d* file\(s\)$/m, root, toolsRoot);
}

/** `trellis map drift --base refs/remotes/origin/main` in the git checkout at `root`. */
export function drift(root = ROOT, toolsRoot = ROOT) {
  const ok = /^map drift ok: [1-9]\d* map file\(s\), /m;
  return trellis(["map", "drift", "--base", DRIFT_BASE], ok, root, toolsRoot);
}
