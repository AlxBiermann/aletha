// Driver of features/init-detect.md: `aletha init detect`. Contract: ../SKILL.md.
import {
  cpSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import {
  DriveFailure,
  FIXTURES,
  ROOT,
  aletha,
  expectExact,
  makeTempDir,
  withFixtures,
} from "../scripts/drive.mjs";

const REFERENCE = {
  "vite-react": "stack: vite-react (dependencies vite and react)",
  next: "stack: next (dependency next)",
  electron: "stack: electron (dependency electron)",
  solid: "stack: solid (dependency solid-js)",
  angular: "stack: angular (dependency @angular/core)",
  vue: "stack: vue (dependency vue)",
};
const HARNESSES = "init/detect/harnesses";
const TWO_LOCKFILES = "init/detect/two-lockfiles";
const CARGO = "init/detect/cargo";
const MIXED = "init/detect/mixed";
const TWO_PYTHON_LOCKS = "init/detect/two-python-locks";
const NO_MANIFEST = "init/detect/no-manifest";
const ANGULAR = "init/detect/angular";
const NUXT = "init/detect/nuxt";
const VUE = "init/detect/vue";
const SOLID = "init/detect/solid";
/** What an install or a build leaves in a reference fixture; detection does not need it. */
const UNTRACKED = ["node_modules", "dist", ".next"];
const NODE =
  "stack: node (no dependency electron, next, @angular/core, nuxt, vue, solid-js, or vite with react)";
const NO_TOOLS = ["build tools: none", "harness: none", "ci: none"];
const BARE = ["typescript: no", ...NO_TOOLS];
const TYPESCRIPT = ["typescript: yes (dependency typescript)", ...NO_TOOLS];
const NO_JAVASCRIPT = [
  "stack: none (no package.json)",
  "package manager: none (no package.json)",
  "typescript: no",
];
const MANIFESTS =
  "package.json, pom.xml, build.gradle, build.gradle.kts, settings.gradle, settings.gradle.kts, Cargo.toml, pyproject.toml, requirements.txt, composer.json, go.mod and go.work";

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
  `${CARGO}/Cargo.toml`,
  `${MIXED}/package.json`,
  `${MIXED}/package-lock.json`,
  `${MIXED}/pom.xml`,
  `${TWO_PYTHON_LOCKS}/pyproject.toml`,
  `${TWO_PYTHON_LOCKS}/uv.lock`,
  `${TWO_PYTHON_LOCKS}/poetry.lock`,
  `${NO_MANIFEST}/README.md`,
  `${ANGULAR}/package.json`,
  `${NUXT}/package.json`,
  `${VUE}/package.json`,
  `${SOLID}/package.json`,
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
    const facts = name === "angular" ? TYPESCRIPT : BARE;
    expectExact({
      label: `the reference fixture ${name} is recognised, read as a plain folder`,
      args: ["init", "detect"],
      cwd: dir,
      exit: 0,
      out: text([stack, `package manager: pnpm (packageManager ${packageManager})`, ...facts]),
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
      "build tools: none",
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
      "build tools: none",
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

function driveCargo(dir) {
  const before = tree(dir);
  expectExact({
    label: "a Cargo root without package.json is detected, no JavaScript value guessed",
    args: ["init", "detect"],
    cwd: dir,
    exit: 0,
    out: text([...NO_JAVASCRIPT, "build tools: cargo (Cargo.toml)", "harness: none", "ci: none"]),
  });
  if (tree(dir) !== before) throw new DriveFailure("init detect changed the files of its root");
  writeFileSync(join(dir, "go.mod"), "module example.com/app\n");
  writeFileSync(join(dir, "build.gradle.kts"), "");
  expectExact({
    label: "several build tools are listed by name, their facts in the same order",
    args: ["init", "detect"],
    cwd: dir,
    exit: 0,
    out: text([
      ...NO_JAVASCRIPT,
      "build tools: cargo, go, gradle (Cargo.toml, go.mod, build.gradle.kts)",
      "harness: none",
      "ci: none",
    ]),
  });
}

function driveMixed(dir) {
  expectExact({
    label: "a root with package.json and pom.xml shows its JavaScript values and maven",
    args: ["init", "detect"],
    cwd: dir,
    exit: 0,
    out: text([
      NODE,
      "package manager: npm (package-lock.json)",
      "typescript: no",
      "build tools: maven (pom.xml)",
      "harness: none",
      "ci: none",
    ]),
  });
  for (const file of ["pyproject.toml", "uv.lock", "poetry.lock"]) {
    writeFileSync(join(dir, file), "");
  }
  expectExact({
    label: "with package.json, uv.lock and poetry.lock are both listed, not refused",
    args: ["init", "detect"],
    cwd: dir,
    exit: 0,
    out: text([
      NODE,
      "package manager: npm (package-lock.json)",
      "typescript: no",
      "build tools: maven, poetry, uv (pom.xml, poetry.lock, uv.lock)",
      "harness: none",
      "ci: none",
    ]),
  });
}

function driveTwoPythonLocks(dir) {
  expectExact({
    label: "uv.lock with poetry.lock is refused, naming both files",
    args: ["init", "detect"],
    cwd: dir,
    exit: 1,
    out: "init detect: uv.lock (uv) and poetry.lock (poetry) are lockfiles of 2 package managers next to pyproject.toml: delete the stale one\n",
  });
  rmSync(join(dir, "poetry.lock"));
  expectExact({
    label: "the fix the refusal names is accepted: uv by its lockfile",
    args: ["init", "detect"],
    cwd: dir,
    exit: 0,
    out: text([...NO_JAVASCRIPT, "build tools: uv (uv.lock)", "harness: none", "ci: none"]),
  });
}

function driveRefusedRoots(noManifest) {
  expectExact({
    label: "a folder with no manifest init knows is refused, naming the manifests",
    args: ["init", "detect"],
    cwd: noManifest,
    exit: 1,
    out: `init detect: no manifest init knows at the root: init reads ${MANIFESTS}; run it in the folder that holds one\n`,
  });
  const dir = makeTempDir();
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

/** The output of a fixture without lockfile, harness or CI whose stack line is `stack`. */
const npmOnly = (stack) =>
  text([stack, "package manager: npm (no packageManager field, no lockfile)", ...BARE]);

function driveAngular(dir) {
  const angular = npmOnly("stack: angular (dependency @angular/core)");
  expectExact({
    label: "a dependency @angular/core is the stack angular",
    args: ["init", "detect"],
    cwd: dir,
    exit: 0,
    out: angular,
  });
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const web = { ...manifest.dependencies, vite: "8.3.8", react: "19.3.1" };
  writeFileSync(join(dir, "package.json"), JSON.stringify({ ...manifest, dependencies: web }));
  expectExact({
    label: "angular stays first, followed by vite-react",
    args: ["init", "detect"],
    cwd: dir,
    exit: 0,
    out: npmOnly(
      "stack: angular, vite-react (dependency @angular/core, dependencies vite and react)",
    ),
  });
  const desktop = { ...web, electron: "45.4.1" };
  writeFileSync(join(dir, "package.json"), JSON.stringify({ ...manifest, dependencies: desktop }));
  expectExact({
    label: "electron takes precedence without hiding angular or vite-react",
    args: ["init", "detect"],
    cwd: dir,
    exit: 0,
    out: npmOnly(
      "stack: electron, angular, vite-react (dependency electron, dependency @angular/core, dependencies vite and react)",
    ),
  });
}

function driveNuxt(dir) {
  expectExact({
    label: "nuxt comes before vue when both match",
    args: ["init", "detect"],
    cwd: dir,
    exit: 0,
    out: npmOnly("stack: nuxt, vue (dependency nuxt, dependency vue)"),
  });
}

/**
 * In `dir`, whose manifest is the stack `stack` by its dependency `dependency`: the stack, still
 * with `vite` added (a Vite app with `app`), and both with `electron` added too.
 */
function driveViteStack(dir, { stack, dependency, app, label }) {
  const line = npmOnly(`stack: ${stack} (dependency ${dependency})`);
  expectExact({ label, args: ["init", "detect"], cwd: dir, exit: 0, out: line });
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const web = { ...manifest.dependencies, vite: "8.3.8" };
  writeFileSync(join(dir, "package.json"), JSON.stringify({ ...manifest, dependencies: web }));
  expectExact({
    label: `with vite added, a Vite app with ${app}, the stack is still ${stack}`,
    args: ["init", "detect"],
    cwd: dir,
    exit: 0,
    out: line,
  });
  const desktop = { ...web, electron: "45.4.1" };
  writeFileSync(join(dir, "package.json"), JSON.stringify({ ...manifest, dependencies: desktop }));
  expectExact({
    label: `with electron added, electron comes before ${stack}`,
    args: ["init", "detect"],
    cwd: dir,
    exit: 0,
    out: npmOnly(`stack: electron, ${stack} (dependency electron, dependency ${dependency})`),
  });
}

/** `init --help` names, in its `--cli` line, the line this checkout pins on a root without package.json. */
function driveHelp() {
  const { version } = JSON.parse(readFileSync(join(ROOT, "packages/cli/package.json"), "utf8"));
  const { code, out } = aletha(["init", "--help"], makeTempDir());
  const help = out.replace(/\s+/g, " ");
  const expected = `on a root without package.json \`npx --yes aletha@${version}\`)`;
  console.log(
    `## init --help: the --cli option\n$ aletha init --help\n${help.slice(help.indexOf("--cli"))}`,
  );
  if (code !== 0 || !help.includes(expected)) {
    throw new DriveFailure(`init --help: expected exit 0 and the --cli default ${expected}`);
  }
  console.log(`ok: the --cli help names ${expected}\n`);
}

export default function drive() {
  driveReference();
  driveHelp();
  withFixtures([HARNESSES, TWO_LOCKFILES, ANGULAR], (harnesses, twoLockfiles, angular) => {
    driveHarnesses(harnesses);
    driveTwoLockfiles(twoLockfiles);
    driveAngular(angular);
  });
  withFixtures([NUXT, VUE, SOLID], (nuxt, vue, solid) => {
    driveNuxt(nuxt);
    driveViteStack(vue, {
      stack: "vue",
      dependency: "vue",
      app: "Vue",
      label: "a dependency vue without nuxt is the stack vue",
    });
    driveViteStack(solid, {
      stack: "solid",
      dependency: "solid-js",
      app: "Solid",
      label: "a dependency solid-js, next to @solidjs/start, is the stack solid",
    });
  });
  withFixtures(
    [CARGO, MIXED, TWO_PYTHON_LOCKS, NO_MANIFEST],
    (cargo, mixed, twoPythonLocks, noManifest) => {
      driveCargo(cargo);
      driveMixed(mixed);
      driveTwoPythonLocks(twoPythonLocks);
      driveRefusedRoots(noManifest);
    },
  );
}
