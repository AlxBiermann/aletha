// Driver of features/verify-new.md: `aletha verify new <app>` scaffolding a skill into a copy of the
// fixture app, and `aletha verify lint|list|doctor` on the skeleton. Contract: ../SKILL.md.
import { cpSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DriveFailure, FIXTURES, copyFixture, expectExact, expectRun } from "../scripts/drive.mjs";

export const fixtures = [
  "verify-skill/app/index.html",
  "verify-skill/verify-ok/features/counter.md",
  "verify-skill/verify-ok/drivers/counter.mjs",
];

const SKILL = ".agents/skills/verify-demo";
const CREATED = `created: ${SKILL} (3 files)\n`;
const DRAFT =
  "verify lint: verify-demo is a draft: no feature has a recorded passing run; run aletha verify drive <feature> --record (features: counter, second)\n";

/** Every entry under `dir`, sorted, folders with a trailing slash. */
function tree(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .map((entry) => {
      const path = join(entry.parentPath, entry.name).slice(dir.length + 1);
      return entry.isDirectory() ? `${path}/` : path;
    })
    .sort();
}

/** Fails the drive unless the skeleton in `root` holds exactly the scaffold's entries. */
function expectSkeleton(root) {
  const expected = ["SKILL.md", "app.mjs", "drivers/", "features/", "features/README.md"];
  const found = tree(join(root, SKILL));
  console.log(`## the skeleton's entries\n${found.join("\n")}`);
  if (JSON.stringify(found) !== JSON.stringify(expected)) {
    throw new DriveFailure(`the skeleton holds ${found.join(", ")}, not ${expected.join(", ")}`);
  }
  const readme = readFileSync(join(root, SKILL, "features/README.md"), "utf8");
  if (/^ *\|/m.test(readme) || !readme.includes("`aletha verify list`")) {
    throw new DriveFailure("features/README.md holds a table line or does not name verify list");
  }
  console.log("ok\n");
}

/** What the generator does to a skeleton, by hand: the placeholders written out, two features. */
function fillIn(root) {
  const skill = join(root, SKILL, "SKILL.md");
  writeFileSync(skill, readFileSync(skill, "utf8").replaceAll(/[<>]/g, ""));
  const from = join(FIXTURES, "verify-skill/verify-ok");
  for (const id of ["counter", "second"]) {
    cpSync(join(from, "features/counter.md"), join(root, SKILL, `features/${id}.md`));
    cpSync(join(from, "drivers/counter.mjs"), join(root, SKILL, `drivers/${id}.mjs`));
  }
}

function driveRefusals(root) {
  expectExact({
    label: "an existing skill folder is refused and kept",
    args: ["verify", "new", "demo"],
    cwd: root,
    exit: 1,
    out: `verify new: ${SKILL} already exists; nothing written (remove the folder or pick another name)\n`,
  });
  expectSkeleton(root);
  expectExact({
    label: "a name that is not kebab-case is refused",
    args: ["verify", "new", "Not_Kebab"],
    cwd: root,
    exit: 1,
    out: 'verify new: "Not_Kebab" is no app name: kebab-case of lowercase letters and digits, at most 57 characters (the skill is verify-<app>)\n',
  });
  if (existsSync(join(root, ".agents/skills/verify-Not_Kebab"))) {
    throw new DriveFailure("the refused name got a folder");
  }
  expectExact({
    label: "a root that is no folder is refused",
    args: ["verify", "new", "other", "--root", "nope"],
    cwd: root,
    exit: 1,
    out: "verify new: --root nope: no such folder\n",
  });
}

export default function drive() {
  const root = copyFixture("verify-skill/app");
  expectExact({
    label: "scaffolds the skeleton into the working directory",
    args: ["verify", "new", "demo"],
    cwd: root,
    exit: 0,
    out: CREATED,
  });
  expectSkeleton(root);
  expectRun({
    label: "the fresh skeleton is a draft: lint names the missing map and each placeholder",
    args: ["verify", "lint", SKILL],
    cwd: root,
    exit: 1,
    includes: [
      `${SKILL}/features/: no feature map; add features/<id>.md and its driver drivers/<id>.mjs`,
      `${SKILL}/SKILL.md:3 placeholder "<What this skill drives`,
      `${SKILL}/SKILL.md:13 placeholder "<What launch(ctx)`,
      `${SKILL}/SKILL.md:17 placeholder "<What doctor(ctx)`,
      `${SKILL}/SKILL.md:26 placeholder "<What the drivers do`,
      `${SKILL}/SKILL.md:33 placeholder "<What a drive of this app leaves`,
      `${SKILL}/SKILL.md:40 placeholder "<What else a run of this app leaves`,
      `${SKILL}/SKILL.md:46 placeholder "<What app.mjs and the drivers share`,
      "verify lint: 8 finding(s) in verify-demo",
    ],
  });
  expectExact({
    label: "the fresh skeleton cannot be listed: the runner refuses a skill with findings",
    args: ["verify", "list"],
    cwd: root,
    exit: 1,
    out: `verify list: verify-demo has 8 lint finding(s); see aletha verify lint ${SKILL}\n`,
  });
  driveRefusals(root);
  driveFilledIn(root);
}

/** The skeleton filled in: a valid draft whose maps `verify list` prints, and its app.mjs run. */
function driveFilledIn(root) {
  fillIn(root);
  expectExact({
    label: "filled in, the skeleton keeps the contract as a draft",
    args: ["verify", "lint", SKILL],
    cwd: root,
    exit: 0,
    out: "verify lint ok: verify-demo (2 feature(s), 0 verified)\n",
  });
  expectExact({
    label: "the command its README names lists the maps",
    args: ["verify", "list"],
    cwd: root,
    exit: 0,
    out: "counter\tdraft\nsecond\tdraft\n",
  });
  expectExact({
    label: "a draft is refused where a verified skill is required",
    args: ["verify", "lint", SKILL, "--require-verified"],
    cwd: root,
    exit: 1,
    out: DRAFT,
  });
  expectRun({
    label: "the scaffolded app.mjs loads and says it is not written",
    args: ["verify", "doctor"],
    cwd: root,
    exit: 1,
    includes: [
      "✖ doctor: app.mjs is not written yet: write doctor and launch for this app",
      "verify doctor failed: verify-demo",
    ],
  });
  expectExact({
    label: "--root scaffolds into another folder, named relative to it",
    args: ["verify", "new", "side-app", "--root", ".agents"],
    cwd: root,
    exit: 0,
    out: "created: .agents/skills/verify-side-app (3 files)\n",
  });
  if (!existsSync(join(root, ".agents/.agents/skills/verify-side-app/app.mjs"))) {
    throw new DriveFailure("--root .agents did not get the skeleton");
  }
}
