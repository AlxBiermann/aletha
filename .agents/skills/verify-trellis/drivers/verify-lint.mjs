// Driver of features/verify-lint.md: `trellis verify lint <skill-dir>`. Contract: ../SKILL.md.
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DriveFailure, FIXTURES, expectExact, expectRun, makeTempDir } from "../scripts/drive.mjs";

export const fixtures = [
  "verify-skill/verify-ok/SKILL.md",
  "verify-skill/verify-ok/app.mjs",
  "verify-skill/verify-ok/features/README.md",
  "verify-skill/verify-ok/features/counter.md",
  "verify-skill/verify-ok/drivers/counter.mjs",
];

const SKILL = "verify-skill/verify-ok";
const PROTECTED =
  "not allowed in a generated skill (a protected name, so its PR would wait for a human)";

/** A temp dir holding a copy of the fixture skill as `<name>/`, after `change(skillDir)`. */
function skillCopy(change, name = "verify-ok") {
  const parent = makeTempDir();
  const skill = join(parent, name);
  cpSync(join(FIXTURES, SKILL), skill, { recursive: true });
  change(skill);
  return parent;
}

/** Replaces `from` by `to` in `file`; a `from` the fixture lacks fails the drive. */
function replace(file, from, to) {
  const text = readFileSync(file, "utf8");
  if (!text.includes(from)) throw new DriveFailure(`fixture ${file} no longer holds "${from}"`);
  writeFileSync(file, text.replace(from, to));
}

/** `trellis verify lint <name>` on a changed copy: exit 1 and every line of `includes`. */
function refuses(label, change, includes, name = "verify-ok") {
  expectRun({
    label,
    args: ["verify", "lint", name],
    cwd: skillCopy(change, name),
    exit: 1,
    includes,
  });
}

/** The cases of each check, in the order `verify lint` reports them. */
const CASES = [
  [
    "structure: a symlink out of the skill folder is refused, not followed",
    (s) => {
      rmSync(join(s, "features/README.md"));
      symlinkSync("../../README.md", join(s, "features/README.md"));
    },
    [
      "verify-ok/features/README.md: symlink to ../../README.md points out of the skill folder and is not followed",
    ],
  ],
  [
    "required files: app.mjs is missing",
    (s) => rmSync(join(s, "app.mjs")),
    ["verify-ok/app.mjs: missing; it exports doctor(ctx) and launch(ctx)"],
  ],
  [
    "required files: features/README.md is missing",
    (s) => rmSync(join(s, "features/README.md")),
    [
      'verify-ok/features/README.md: missing; it holds the feature-map format and "Adding a feature"',
    ],
  ],
  [
    "required files: no feature map",
    (s) => {
      rmSync(join(s, "features/counter.md"));
      rmSync(join(s, "drivers/counter.mjs"));
    },
    ["verify-ok/features/: no feature map; add features/<id>.md and its driver drivers/<id>.mjs"],
  ],
  [
    "SKILL.md: a description without Use when",
    (s) => replace(join(s, "SKILL.md"), "Use when", "Handy for"),
    [
      'verify-ok/SKILL.md:3 description: must say when to use the skill in a sentence starting "Use when"',
    ],
  ],
  [
    "SKILL.md: a missing section",
    (s) => replace(join(s, "SKILL.md"), "## Cleanup\n", ""),
    ['verify-ok/SKILL.md:34 missing section "## Cleanup"'],
  ],
  [
    "SKILL.md: a placeholder",
    (s) => appendFileSync(join(s, "SKILL.md"), "\nStart it with <command>.\n"),
    ['verify-ok/SKILL.md:39 placeholder "<command>"'],
  ],
  [
    "feature map: the map lint's finding, at its line",
    (s) => replace(join(s, "features/counter.md"), "## Gotchas\n", ""),
    ['verify-ok/features/counter.md:23 missing section "## Gotchas"'],
  ],
  [
    "pairs: a map without a driver",
    (s) => rmSync(join(s, "drivers/counter.mjs")),
    [
      "verify-ok/features/counter.md: no driver drivers/counter.mjs; add the driver or remove the map",
    ],
  ],
  [
    "pairs: a driver without a map, and a file that is no driver",
    (s) => {
      cpSync(join(s, "drivers/counter.mjs"), join(s, "drivers/extra.mjs"));
      writeFileSync(join(s, "drivers/notes.txt"), "notes\n");
    },
    [
      "verify-ok/drivers/extra.mjs: no feature map features/extra.md; add the map (format in features/README.md) or remove the driver",
      "verify-ok/drivers/notes.txt: not a driver; drivers/ holds one <id>.mjs per feature map and nothing else",
    ],
  ],
  [
    "README: a table line and a line naming a map file list the features",
    (s) =>
      appendFileSync(join(s, "features/README.md"), "\n| counter | draft |\n\nSee counter.md.\n"),
    [
      'verify-ok/features/README.md:29 lists the features; the folder is the list (keep the format and "Adding a feature")',
      "verify-ok/features/README.md:31 lists the features",
    ],
  ],
  [
    "protected names: scripts/, AGENTS.md, package.json, tsconfig.json",
    (s) => {
      mkdirSync(join(s, "scripts"));
      writeFileSync(join(s, "scripts/helper.mjs"), "export {};\n");
      writeFileSync(join(s, "AGENTS.md"), "# Agents\n");
      writeFileSync(join(s, "package.json"), "{}\n");
      writeFileSync(join(s, "drivers/tsconfig.json"), "{}\n");
    },
    [
      `verify-ok/AGENTS.md: ${PROTECTED}; instructions belong in SKILL.md`,
      `verify-ok/package.json: ${PROTECTED}; the skill runs with the repo's own dependencies`,
      `verify-ok/scripts/: ${PROTECTED}; helpers belong in app.mjs or a driver`,
      `verify-ok/drivers/tsconfig.json: ${PROTECTED}; the skill is plain .mjs`,
    ],
  ],
];

export default function drive() {
  expectExact({
    label: "the fixture skill keeps the contract",
    args: ["verify", "lint", "verify-ok/"],
    cwd: skillCopy(() => {}),
    exit: 0,
    out: "verify lint ok: verify-ok (1 feature(s))\n",
  });
  expectExact({
    label: "a path that is no folder is refused with one line",
    args: ["verify", "lint", "nope"],
    cwd: skillCopy(() => {}),
    exit: 1,
    out: "verify lint: cannot read nope: no such folder\n",
  });
  expectExact({
    label: "a folder without SKILL.md is refused with one line",
    args: ["verify", "lint", "verify-ok"],
    cwd: skillCopy((s) => rmSync(join(s, "SKILL.md"))),
    exit: 1,
    out: "verify lint: cannot read verify-ok: no SKILL.md, so it is no skill folder\n",
  });
  refuses(
    "SKILL.md: a name that differs from the folder",
    () => {},
    ['verify-renamed/SKILL.md:2 name "verify-ok" must equal the folder name "verify-renamed"'],
    "verify-renamed",
  );
  for (const [label, change, includes] of CASES) refuses(label, change, includes);
  expectExact({
    label: "several problems: one line each, grouped in report order, then the count",
    args: ["verify", "lint", "verify-ok"],
    cwd: skillCopy((s) => {
      writeFileSync(join(s, "package.json"), "{}\n");
      rmSync(join(s, "drivers/counter.mjs"));
      appendFileSync(join(s, "SKILL.md"), "\nTBD\n");
      rmSync(join(s, "app.mjs"));
    }),
    exit: 1,
    out: [
      "verify-ok/app.mjs: missing; it exports doctor(ctx) and launch(ctx)",
      'verify-ok/SKILL.md:39 placeholder "TBD"',
      "verify-ok/features/counter.md: no driver drivers/counter.mjs; add the driver or remove the map",
      `verify-ok/package.json: ${PROTECTED}; the skill runs with the repo's own dependencies`,
      "verify lint: 4 finding(s) in verify-ok",
      "",
    ].join("\n"),
  });
}
