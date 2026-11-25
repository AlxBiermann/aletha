// Driver of features/init-detect.md: `aletha init detect`. Contract: ../SKILL.md.
import { cpSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  DriveFailure,
  FIXTURES,
  expectExact,
  makeTempDir,
  withFixtures,
} from "../scripts/drive.mjs";

const REFERENCE = {
  "vite-react": "stack: vite-react (dependencies vite and react)",
  next: "stack: next (dependency next)",
  electron: "stack: electron (dependency electron)",
};
const HARNESSES = "init/detect/harnesses";
const TWO_LOCKFILES = "init/detect/two-lockfiles";
/** What an install or a build leaves in a reference fixture; detection does not need it. */
const UNTRACKED = ["node_modules", "dist", ".next"];
const NODE = "stack: node (no dependency electron, next, or vite with react)";
const BARE = ["typescript: no", "harness: none", "ci: none"];

export const fixtures = [
  ...Object.keys(REFERENCE).flatMap((name) => [
    `reference/${name}`,
    `reference/${name}/package.json`,
  ]),
  `${HARNESSES}/package.json`,
  `${HARNESSES}/package-lock.json`,
  `${HARNESSES}/.claude/.gitkeep`,
  `${HARNESSES}/.codex/.gitkeep`,
  `${HARNESSES}/.cursor/.gitkeep`,
  `${HARNESSES}/.omp/.gitkeep`,
  `${HARNESSES}/.github/workflows/ci.yml`,
  `${TWO_LOCKFILES}/package.json`,
  `${TWO_LOCKFILES}/package-lock.json`,
  `${TWO_LOCKFILES}/yarn.lock`,
];

const text = (lines) => `${lines.join("\n")}\n`;

/** Every path below `dir` with its file's content: what a command that writes nothing leaves. */
function tree(dir) {
  const paths = readdirSync(dir, { recursive: true }).sort();
  return JSON.stringify(
    paths.map((path) => {
      const file = join(dir, path);
      return [path, statSync(file).isFile() ? readFileSync(file, "utf8") : null];
    }),
  );
}

/** A temp copy of a reference fixture as git holds it: without its install and build output. */
function referenceCopy(name) {
  const dir = makeTempDir();
  cpSync(join(FIXTURES, "reference", name), dir, {
    recursive: true,
    filter: (source) => !UNTRACKED.includes(basename(source)),
  });
  return dir;
}

function driveReference() {
  for (const [name, stack] of Object.entries(REFERENCE)) {
    const dir = referenceCopy(name);
    const { packageManager } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    expectExact({
      label: `the reference fixture ${name} is recognised, read as a plain folder`,
      args: ["init", "detect"],
      cwd: dir,
      exit: 0,
      out: text([stack, `package manager: pnpm (packageManager ${packageManager})`, ...BARE]),
    });
  }
}

function driveHarnesses(dir) {
  const before = tree(dir);
  expectExact({
    label: "four harnesses, a workflow file and npm by its lockfile are found",
    args: ["init", "detect", "--root", "."],
    cwd: dir,
    exit: 0,
    out: text([
      NODE,
      "package manager: npm (package-lock.json)",
      "typescript: no",
      "harness: claude, codex, cursor, omp (.claude, .codex, .cursor, .omp)",
      "ci: github-actions (.github/workflows/ci.yml)",
    ]),
  });
  if (tree(dir) !== before) throw new DriveFailure("init detect changed the files of its root");
  writeFileSync(join(dir, ".github/workflows", "a\nharness: forged.yml"), "");
  expectExact({
    label: "a workflow file name with a line break is refused, escaped, and forges no line",
    args: ["init", "detect"],
    cwd: dir,
    exit: 1,
    out: 'init detect: .github/workflows: the file name "a\\u{a}harness: forged.yml" holds a control or format character or a line break: rename the file\n',
  });
}

function driveTwoLockfiles(dir) {
  expectExact({
    label: "lockfiles of two managers without the packageManager field are refused",
    args: ["init", "detect"],
    cwd: dir,
    exit: 1,
    out: "init detect: package-lock.json (npm) and yarn.lock (yarn) are lockfiles of 2 package managers: delete the stale ones, or name the manager in the packageManager field of package.json\n",
  });
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      ...manifest,
      packageManager: "yarn@4.12.0",
      devDependencies: { typescript: "6.0.3" },
    }),
  );
  expectExact({
    label: "the fix the refusal names is accepted: the field decides over the lockfiles",
    args: ["init", "detect"],
    cwd: dir,
    exit: 0,
    out: text([
      NODE,
      "package manager: yarn (packageManager yarn@4.12.0)",
      "typescript: yes (dependency typescript)",
      "harness: none",
      "ci: none",
    ]),
  });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ packageManager: "deno@2.5.0" }));
  expectExact({
    label: "a packageManager value of an unknown manager is refused",
    args: ["init", "detect"],
    cwd: dir,
    exit: 1,
    out: 'init detect: package.json: packageManager "deno@2.5.0" names a package manager init does not know: set it to one of pnpm, npm, yarn, bun, followed by @ and its version\n',
  });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ packageManager: "pnpm@1\nci: forged\u001b[31m" }),
  );
  expectExact({
    label: "a packageManager value with a line break and an escape sequence is refused, unprinted",
    args: ["init", "detect"],
    cwd: dir,
    exit: 1,
    out: "init detect: package.json: packageManager: expected a name and version such as pnpm@11.25.0, in printable characters without spaces, or no such key\n",
  });
}

function driveRefusedRoots() {
  const dir = makeTempDir();
  expectExact({
    label: "a folder without package.json is refused",
    args: ["init", "detect"],
    cwd: dir,
    exit: 1,
    out: "init detect: no package.json at the root: init sets up JavaScript and TypeScript repositories; run it in the folder that holds the package.json\n",
  });
  expectExact({
    label: "a --root that is no folder is refused",
    args: ["init", "detect", "--root", "missing"],
    cwd: dir,
    exit: 1,
    out: "init detect: missing is no folder: name the repository's root folder with --root\n",
  });
  writeFileSync(join(dir, "manifest.json"), '{"dependencies":{"next":"16.4.6"}}');
  symlinkSync("manifest.json", join(dir, "package.json"));
  expectExact({
    label: "a package.json that is a symlink is refused, not read",
    args: ["init", "detect"],
    cwd: dir,
    exit: 1,
    out: "init detect: package.json is a symlink: init reads the manifest only from a regular file; put the file itself at the root\n",
  });
}

export default function drive() {
  driveReference();
  withFixtures([HARNESSES, TWO_LOCKFILES], (harnesses, twoLockfiles) => {
    driveHarnesses(harnesses);
    driveTwoLockfiles(twoLockfiles);
  });
  driveRefusedRoots();
}
