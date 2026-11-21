// Driver of features/map-lint.md: `trellis map lint`. Contract: ../SKILL.md.
import { expectRun, withFixtures } from "../scripts/drive.mjs";

export const fixtures = [
  "feature-map/repo/.agents/skills/verify-demo/features/greet.md",
  "feature-map/missing-section/no-gotchas.md",
  "feature-map/placeholder/todo.md",
  "feature-map/bad-status/bad-status.md",
];

export default function drive() {
  withFixtures(
    [
      "feature-map/repo",
      "feature-map/missing-section",
      "feature-map/placeholder",
      "feature-map/bad-status",
    ],
    (repo, missingSection, placeholder, badStatus) => {
      expectRun({
        label: "valid feature map of a verify skill is accepted, README.md skipped",
        args: ["map", "lint"],
        cwd: repo,
        exit: 0,
        includes: ["map lint ok: 1 file(s)"],
      });
      expectRun({
        label: "missing section is named with the file",
        args: ["map", "lint", "."],
        cwd: missingSection,
        exit: 1,
        includes: ['no-gotchas.md:21 missing section "## Gotchas"'],
      });
      expectRun({
        label: "placeholder is named with its line",
        args: ["map", "lint", "."],
        cwd: placeholder,
        exit: 1,
        includes: ['todo.md:13 placeholder "TODO"'],
      });
      expectRun({
        label: "invalid status is named by its key",
        args: ["map", "lint", "."],
        cwd: badStatus,
        exit: 1,
        includes: ["bad-status.md:5 status: "],
      });
    },
  );
}
