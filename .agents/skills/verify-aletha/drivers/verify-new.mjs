// Driver of features/verify-new.md: `aletha verify new <app>` scaffolding a skill into a copy of the
// fixture app, and `aletha verify lint|list|doctor` on the skeleton. Contract: ../SKILL.md.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import {
  BIN,
  DriveFailure,
  ENV,
  FIXTURES,
  copyFixture,
  expectExact,
  expectRun,
  git,
  makeTempDir,
} from "../scripts/drive.mjs";

/** A valid policy, copied into the local folder that the local-mode case makes by hand. */
const POLICY = "policy/valid/.aletha/policy.json";

export const fixtures = [
  POLICY,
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

/**
 * Runs `aletha <args>` in `cwd` with `ALETHA_HOME=home`, prints it, asserts its whole output:
 * equal to `out`, or matched by it when it is a RegExp.
 */
function expectWithHome({ label, args, cwd, home, exit, out: expected }) {
  const env = { ...ENV, ALETHA_HOME: home };
  const result = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: "utf8", env });
  if (result.error) throw result.error;
  const code = result.status ?? 1;
  const out = result.stdout + result.stderr;
  console.log(`## ${label}`);
  // A temp home is shown as <home>, so the transcript holds no absolute temp path.
  const masked = (text) => (isAbsolute(home) ? text.replaceAll(home, "<home>") : text);
  console.log(
    `$ ${masked(`ALETHA_HOME=${home}`)} aletha ${args.join(" ")}   (cwd: temp repository)`,
  );
  process.stdout.write(masked(out));
  console.log(`exit ${code}`);
  const matches = expected instanceof RegExp ? expected.test(out) : out === expected;
  if (code !== exit || !matches) {
    throw new DriveFailure(
      `${label}: expected exit ${exit} and output ${expected instanceof RegExp ? String(expected) : JSON.stringify(expected)}, got exit ${code} and ${JSON.stringify(out)}`,
    );
  }
  console.log("ok\n");
}

/** Fails the drive unless the repository's `git status --porcelain` is empty. */
function expectClean(tree) {
  const result = spawnSync("git", ["status", "--porcelain"], {
    cwd: tree,
    encoding: "utf8",
    env: ENV,
  });
  if (result.status !== 0 || result.stdout !== "") {
    throw new DriveFailure(
      `git status --porcelain is not empty in the repository: ${result.stdout}`,
    );
  }
  console.log("git status --porcelain: empty\n");
}

/**
 * Local mode: a temp git repository of the fixture app without Aletha files, and its local folder
 * under a temp `ALETHA_HOME` made by hand (a policy). `verify new` writes the skeleton there,
 * named by its absolute path; the repository stays clean; `verify install` lands next to it.
 * A relative `ALETHA_HOME` is refused.
 */
function driveLocalFolder() {
  const tree = join(makeTempDir(), "app");
  cpSync(join(FIXTURES, "verify-skill/app"), tree, { recursive: true });
  git(["init", "-q", "-b", "main"], tree);
  git(["add", "-A"], tree);
  git(["commit", "-q", "-m", "base"], tree);
  const home = join(makeTempDir(), "home");
  const key = createHash("sha256")
    .update(realpathSync(join(tree, ".git")))
    .digest("hex");
  const folder = join(home, `app-${key.slice(0, 8)}`);
  mkdirSync(join(folder, ".aletha"), { recursive: true });
  copyFileSync(join(FIXTURES, POLICY), join(folder, ".aletha/policy.json"));
  const skill = join(folder, SKILL);
  expectWithHome({
    label: "local mode: the skeleton goes into the local folder, named by its absolute path",
    args: ["verify", "new", "demo"],
    cwd: tree,
    home,
    exit: 0,
    out: `created: ${skill} (3 files)\n`,
  });
  expectSkeleton(folder);
  expectClean(tree);
  expectWithHome({
    label: "local mode: a second scaffold names the local folder's skill in its refusal",
    args: ["verify", "new", "demo"],
    cwd: tree,
    home,
    exit: 1,
    out: `verify new: ${skill} already exists; nothing written (remove the folder or pick another name)\n`,
  });
  expectWithHome({
    label:
      "local mode: verify list finds the skeleton in the local folder and refuses its findings",
    args: ["verify", "list"],
    cwd: tree,
    home,
    exit: 1,
    out: `verify list: verify-demo has 8 lint finding(s); see aletha verify lint ${skill}\n`,
  });
  const generator = join(folder, ".agents/skills/create-verification-skill");
  expectWithHome({
    label: "local mode: verify install puts the generator next to it, named by its absolute path",
    args: ["verify", "install"],
    cwd: tree,
    home,
    exit: 0,
    out: new RegExp(
      `^installed: ${generator.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\([1-9][0-9]* files\\)\\n$`,
    ),
  });
  if (!existsSync(join(generator, "SKILL.md"))) {
    throw new DriveFailure(`verify install wrote no ${generator}/SKILL.md`);
  }
  expectClean(tree);
  expectWithHome({
    label: "local mode: a relative ALETHA_HOME is refused",
    args: ["verify", "new", "other"],
    cwd: tree,
    home: "relative/home",
    exit: 1,
    out: 'verify new: ALETHA_HOME must be an absolute path, got "relative/home"\n',
  });
  expectClean(tree);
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
  driveLocalFolder();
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
