// Driver of features/skills-lint.md: `aletha skills lint`. Contract: ../SKILL.md.
import { cpSync, mkdirSync, readFileSync, readdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { FIXTURES, expectExact, gitAt, makeTempDir, withFixtures } from "../scripts/drive.mjs";

const CASES = "skills/cases";

export const fixtures = [
  `${CASES}/README.md`,
  `${CASES}/valid/several/alpha/SKILL.md`,
  `${CASES}/valid/several/beta-2/SKILL.md`,
  `${CASES}/invalid/name--folder/correct/SKILL.md`,
];

/** A temp repository (no git: its root is itself) whose `.agents/skills` holds `valid/several`. */
function repository() {
  const root = makeTempDir();
  cpSync(join(FIXTURES, CASES, "valid/several"), join(root, ".agents/skills"), { recursive: true });
  mkdirSync(join(root, ".claude"));
  symlinkSync("../.agents/skills", join(root, ".claude/skills"));
  symlinkSync("alpha", join(root, ".agents/skills/alpha-alias"));
  return root;
}

function driveRepository() {
  const root = repository();
  for (const args of [
    ["skills", "lint"],
    ["skills", "lint", ".claude/skills"],
  ]) {
    expectExact({
      label: `the repository's skills pass, each once (${args.join(" ")})`,
      args,
      cwd: root,
      exit: 0,
      out: "skills ok: 2 skill(s)\n",
    });
  }
  cpSync(
    join(FIXTURES, CASES, "invalid/name--folder/correct"),
    join(root, ".agents/skills/correct"),
    { recursive: true },
  );
  symlinkSync("../../..", join(root, ".agents/skills/outside"));
  expectExact({
    label: "a name that differs from its folder and a link out of the repository are refused",
    args: ["skills", "lint", ".claude/skills"],
    cwd: root,
    exit: 1,
    out: [
      '.agents/skills/correct/SKILL.md: `name` "corrected" must equal the folder name "correct"',
      ".agents/skills/outside: symlink to ../../.. points out of the repository; put the skill itself here",
      "skills lint: 2 finding(s) in 3 skill(s)",
      "",
    ].join("\n"),
  });
}

/**
 * `--root` (#559): in a git repository whose skills pass, a subfolder with a misnamed skill. Run
 * in the subfolder, `skills lint` still lints the git root's skills; with `--root .` it lints the
 * subfolder's, with paths relative to it; a directory out of that root and a root that is no
 * folder are refused.
 */
function driveRoot() {
  const root = repository();
  gitAt(["init", "-q"], root, "2026-11-28T00:00:00Z");
  const sub = join(root, "sub");
  cpSync(
    join(FIXTURES, CASES, "invalid/name--folder/correct"),
    join(sub, ".agents/skills/correct"),
    { recursive: true },
  );
  expectExact({
    label: "without --root, a run in a subfolder lints the git root's skills",
    args: ["skills", "lint"],
    cwd: sub,
    exit: 0,
    out: "skills ok: 2 skill(s)\n",
  });
  expectExact({
    label: "with --root, the named folder's skills are linted, paths relative to it",
    args: ["skills", "lint", "--root", "."],
    cwd: sub,
    exit: 1,
    out: [
      '.agents/skills/correct/SKILL.md: `name` "corrected" must equal the folder name "correct"',
      "skills lint: 1 finding(s) in 1 skill(s)",
      "",
    ].join("\n"),
  });
  expectExact({
    label: "with --root, a directory out of the named folder is refused",
    args: ["skills", "lint", "..", "--root", "."],
    cwd: sub,
    exit: 1,
    out: "skills lint: .. leads out of the repository; lint the skills where they live\n",
  });
  expectExact({
    label: "a --root that is no folder is refused",
    args: ["skills", "lint", "--root", "nope"],
    cwd: sub,
    exit: 1,
    out: "skills lint: cannot read --root nope: no such folder\n",
  });
}

/**
 * Every invalid shared case, linted as a directory: the product prints exactly its `expected.txt`
 * and the count line (each folder of the case is one skill).
 */
function driveCases() {
  const names = readdirSync(join(FIXTURES, CASES, "invalid")).sort();
  for (const name of names) {
    withFixtures([`${CASES}/invalid/${name}`], (dir) => {
      const expected = readFileSync(join(dir, "expected.txt"), "utf8").trimEnd().split("\n");
      const skills = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory());
      const count = `skills lint: ${expected.length} finding(s) in ${skills.length} skill(s)`;
      expectExact({
        label: `shared case invalid/${name} is refused as pinned`,
        args: ["skills", "lint", "."],
        cwd: dir,
        exit: 1,
        out: [...expected, count, ""].join("\n"),
      });
    });
  }
}

export default function drive() {
  driveRepository();
  driveRoot();
  driveCases();
}
