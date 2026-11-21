// Driver of features/map-drift.md: `trellis map drift`. Contract: ../SKILL.md.
import { commitChange, expectRun, initGitRepo, withFixtures } from "../scripts/drive.mjs";

export const fixtures = [
  "feature-map/repo/.agents/skills/verify-demo/features/greet.md",
  "feature-map/repo/src/greet/index.js",
  "feature-map/repo/src/other.js",
];

export default function drive() {
  const map = ".agents/skills/verify-demo/features/greet.md";
  const covered = "src/greet/index.js";
  const uncovered = "src/other.js";
  withFixtures(
    ["feature-map/repo", "feature-map/repo", "feature-map/repo"],
    (coveredOnly, withMap, outside) => {
      for (const dir of [coveredOnly, withMap, outside]) initGitRepo(dir);
      commitChange(coveredOnly, [covered, uncovered]);
      expectRun({
        label: "covered file changed without its map drifts: map and path named",
        args: ["map", "drift", "--base", "main"],
        cwd: coveredOnly,
        exit: 1,
        includes: [`${map}: covered files changed since main`, `  ${covered}\n`, "fix: "],
      });
      commitChange(withMap, [covered, map]);
      expectRun({
        label: "covered file changed together with its map is accepted",
        args: ["map", "drift", "--base", "main"],
        cwd: withMap,
        exit: 0,
        includes: ["map drift ok: 1 map file(s), 2 changed file(s) since main"],
      });
      commitChange(outside, [uncovered]);
      expectRun({
        label: "change outside every covers is accepted",
        args: ["map", "drift", "--base", "main"],
        cwd: outside,
        exit: 0,
        includes: ["map drift ok: 1 map file(s), 1 changed file(s) since main"],
      });
    },
  );
}
