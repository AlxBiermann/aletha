// Stage 1 checks: the promoted product CLI judges the feature map (runner and its guarantees:
// tools/lib/bundle.mjs). It reads the judged tree as data (map files, git history), so both checks
// are phase `static`.
import { BASE_REF, bundleCheck } from "../../lib/bundle.mjs";
import { ROOT } from "../../lib/sh.mjs";

/** `trellis map lint` on every `.agents/skills/verify-*\/features/*.md` of the tree at `root`. */
export function lint(root = ROOT, toolsRoot = ROOT) {
  return bundleCheck(["map", "lint"], /^map lint ok: [1-9]\d* file\(s\)$/m, root, toolsRoot);
}

/** `trellis map drift --base refs/remotes/origin/main` in the git checkout at `root`. */
export function drift(root = ROOT, toolsRoot = ROOT) {
  const ok = /^map drift ok: [1-9]\d* map file\(s\), /m;
  return bundleCheck(["map", "drift", "--base", BASE_REF], ok, root, toolsRoot);
}
