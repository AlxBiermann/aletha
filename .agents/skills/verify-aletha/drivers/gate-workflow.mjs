// Driver of features/gate-workflow.md: `aletha gate workflow`. Contract: ../SKILL.md.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DriveFailure,
  aletha,
  copyFixture,
  expectExact,
  expectRun,
  makeTempDir,
} from "../scripts/drive.mjs";

// The command reads no file but the names in `--root`: a Go root, a Gradle root with
// `.java-version`, a Cargo root with `Cargo.lock` and one without, a uv root, a pip root with
// `requirements.txt` and `.python-version` (and a copy with `pyproject.toml` alone), a Composer
// root with `.php-version` and `composer.lock` (and a copy without either), a root with no build
// tool, and one whose two Python lockfiles the detection refuses.
export const fixtures = [
  "gate-workflow/go",
  "gate-workflow/gradle",
  "gate-workflow/cargo",
  "gate-workflow/uv",
  "gate-workflow/pip",
  "gate-workflow/composer",
  "init/detect/cargo",
  "init/detect/harnesses",
  "init/detect/two-python-locks",
];

const CLI = "node tools/vendor/aletha.mjs";
const INSTALL = "corepack enable && pnpm install --frozen-lockfile --ignore-scripts";
const GATE = `        run: ${CLI} gate run --phase static --root ../pr --results "$RUNNER_TEMP/aletha-gate.json"\n`;
const PUBLISH = `        run: ${CLI} gate publish --results "$RUNNER_TEMP/aletha-gate-results/aletha-gate.json" --sha "$HEAD_SHA"\n`;
const ARTIFACT = "          name: aletha-gate-results-${{ github.run_attempt }}\n";
/** The ID of `judge`'s own upload, and the download that takes it and nothing else. */
const RESULTS_ID = "    outputs:\n      results-id: ${{ steps.results.outputs.artifact-id }}\n";
const TAKE_BY_ID =
  "        with:\n          artifact-ids: ${{ needs.judge.outputs.results-id }}\n" +
  "          path: ${{ runner.temp }}/aletha-gate-results\n";
const ONLY_WITH_ID = "        if: ${{ needs.judge.outputs.results-id != '' }}\n";
const TOKEN = "        env:\n          GITHUB_TOKEN: ${{ github.token }}\n";
const INSTALL_BASE = `        working-directory: base\n        run: ${INSTALL}\n`;
const INSTALL_PR = `        working-directory: pr\n        run: ${INSTALL}\n`;
const JUDGE = "  judge:\n    name: aletha/judge\n";
const JUDGE_PERMISSIONS = "    permissions:\n      contents: read\n    # What `publish` takes";
const PUBLISH_JOB =
  "  publish:\n    name: aletha/publish\n    needs: judge\n    if: ${{ !cancelled() }}\n";
const PUBLISH_PERMISSIONS =
  "    permissions:\n      contents: read\n      checks: write\n    steps:\n";

/** `pr/` on a branch of the head branch's name, at the commit the event names or not at all. */
const HEAD_BRANCH =
  '        run: test "$(git rev-parse HEAD)" = "$HEAD_SHA" && git switch --quiet --force-create "$HEAD_REF"\n';
const PROOFS_JOB = "  evidence:\n    name: aletha/proofs\n";
const LINK_JOB = "  evidence-link:\n    name: aletha/evidence-link\n    needs: evidence\n";
const RERUN = `          ${CLI} evidence rerun --check 2>&1 | tee "$RUNNER_TEMP/aletha-proofs.txt"\n`;
const COMMENT = `        run: ${CLI} evidence comment --page-url "$PAGE_URL" --sha "$HEAD_SHA" --pr "$PR_NUMBER"\n`;
const BROWSERS = "pnpm exec playwright install --with-deps chromium";

/** The rendering of `args`, split into its jobs' texts by id. */
function jobTexts(args, cwd) {
  const { code, out } = aletha(args, cwd);
  const [, ...parts] = out.slice(out.indexOf("\njobs:\n")).split(/\n(?= {2}[a-z-]+:\n)/);
  const jobs = Object.fromEntries(parts.map((text) => [/^ {2}([a-z-]+):/.exec(text)?.[1], text]));
  if (code !== 0 || Object.keys(jobs).join() !== "judge,publish,evidence,evidence-link") {
    throw new DriveFailure(`the rendering has the jobs ${Object.keys(jobs).join()}`);
  }
  return jobs;
}

/** What a job that reads the pull request must not hold, and what one with a token must not reach. */
function jobsApart(args, cwd) {
  const jobs = jobTexts(args, cwd);
  const problems = [];
  for (const id of ["judge", "evidence"]) {
    if (/^ +[a-z-]+: write$/m.test(jobs[id])) problems.push(`${id} has a write permission`);
    if (jobs[id].includes("github.token")) problems.push(`${id} is handed the token`);
    if (!jobs[id].includes(HEAD_BRANCH)) problems.push(`${id} does not name the head branch`);
  }
  for (const [id, scope] of [
    ["publish", "checks"],
    ["evidence-link", "pull-requests"],
  ]) {
    const writes = jobs[id].match(/^ {6}[a-z-]+: write$/gm)?.map((line) => line.trim());
    if (writes?.join() !== `${scope}: write`) problems.push(`${id} writes ${writes?.join()}`);
    if (
      /path: pr$|working-directory: pr$|\.\.\/pr|ref: \$\{\{ github\.event\.pull_request/m.test(
        jobs[id],
      )
    ) {
      problems.push(`${id} reaches the pull request's tree`);
    }
    if (/setup-(?:go|java|php|python|rust-toolchain|uv)|Install pr\//.test(jobs[id])) {
      problems.push(`${id} has a toolchain step`);
    }
  }
  if (!jobs.publish.includes(TAKE_BY_ID) || !jobs.publish.includes(ONLY_WITH_ID)) {
    problems.push("publish does not take the results by the ID of judge's upload");
  }
  if (jobs.publish.includes("aletha-gate-results-")) problems.push("publish names the artifact");
  for (const [id, text] of Object.entries(jobs)) {
    const nodes = text.split("actions/setup-node@").length - 1;
    const uncached = text.split("          package-manager-cache: false\n").length - 1;
    if (nodes !== uncached) problems.push(`${id} lets setup-node cache`);
  }
  console.log("## no job with a write permission checks out, installs or reads pr/");
  if (problems.length > 0) throw new DriveFailure(problems.join("; "));
  console.log("ok\n");
}

// Go in `judge`, and no install step of its own: `go mod download` would write missing `go.sum`
// lines, so the gate would judge a tree the pull request does not hold.
const SETUP_GO =
  "          node-version: 24\n" +
  "      - uses: actions/setup-go@d8cbb8045d7f43706b9177cceb36c1f91a6644d5 # v7.1.0\n" +
  "        with:\n          go-version-file: pr/go.mod\n          cache: false\n" +
  "      - name: Install base/\n";
const GO_NO_INSTALL = `${INSTALL_PR}      - name: Gate, static phase\n`;

// The JDK of a Gradle root, from its `.java-version`, and no install step after the `--install`.
const SETUP_JAVA =
  "          node-version: 24\n" +
  "      - uses: actions/setup-java@d1374f8ac74474200d16ef8ecee22c7ae7a51880 # v6.3.0\n" +
  "        with:\n          distribution: temurin\n          java-version-file: pr/.java-version\n" +
  `      - name: Install base/\n${INSTALL_BASE}      - name: Install pr/\n${INSTALL_PR}` +
  "      - name: Gate, static phase\n";

/** `--root` on a Gradle root: the JDK in `judge` only, and nothing that runs a build. */
function driveJdk(dir) {
  const gradle = copyFixture("gate-workflow/gradle");
  const args = ["gate", "workflow", "--cli", CLI, "--install", INSTALL, "--root", gradle];
  expectRun({
    label: "--root on a Gradle root sets up the JDK of .java-version and installs nothing more",
    args,
    cwd: dir,
    exit: 0,
    includes: [SETUP_JAVA],
  });
  jobsApart(args, dir);
}

// The Rust toolchain `pr/` names (no `toolchain` input), then the crates fetched in `pr/` with
// `Cargo.lock`; without it no fetch (`cargo fetch` would write `pr/Cargo.lock`).
const SETUP_RUST =
  "          node-version: 24\n" +
  "      - uses: actions-rust-lang/setup-rust-toolchain@a188e68d0fd2bd36ad51dccb2b07ba6e75105f30 # v2.0.1\n" +
  "        with:\n          rust-src-dir: pr\n          cache: false\n      - name: Install base/\n";
const LOCKED_FETCH = "      - name: Install pr/ (cargo)\n        working-directory: pr\n";

/** `--root` on Cargo roots: the toolchain in `judge` only, a locked fetch with `Cargo.lock`. */
function driveRust(dir) {
  const cases = [
    [
      "gate-workflow/cargo",
      "with Cargo.lock fetches --locked",
      `${LOCKED_FETCH}        run: cargo fetch --locked\n`,
    ],
    ["init/detect/cargo", "without Cargo.lock fetches nothing", ""],
  ];
  for (const [fixture, what, fetch] of cases) {
    const args = ["gate", "workflow", "--cli", CLI, "--install", INSTALL];
    args.push("--root", copyFixture(fixture));
    expectRun({
      label: `--root on a Cargo root ${what}, after the Rust toolchain of pr/`,
      args,
      cwd: dir,
      exit: 0,
      includes: [SETUP_RUST, `${INSTALL_PR}${fetch}      - name: Gate, static phase\n`],
    });
    jobsApart(args, dir);
  }
}

// uv in `judge`, set up outside `pr/` (in `pr/` the action's `uv python find` would start a
// committed `pr/.venv/bin/python`) without its cache or problem matcher, then the locked sync that
// builds nothing (no source distribution, and no workspace member, which uv builds even under
// `--no-build`) into an environment outside `pr/`: uv would reuse a committed `pr/.venv` and
// start its python.
const SETUP_UV =
  "          node-version: 24\n" +
  "      - uses: astral-sh/setup-uv@36300bab3f61b84e19f32b6bd26b7897f3c7e951 # v10.4.2\n" +
  "        with:\n          enable-cache: false\n" +
  "          add-problem-matchers: false\n      - name: Install base/\n";
const UV_SYNC =
  "      - name: Install pr/ (uv)\n        working-directory: pr\n" +
  '        run: UV_PROJECT_ENVIRONMENT="$RUNNER_TEMP/aletha-uv-venv" uv sync --locked --no-install-workspace --no-build\n';
// The gate step gets the same values as the install: a static row's `uv run --no-sync` or
// `poetry run` in `pr/` reaches the environment there (without them uv makes an empty `pr/.venv`).
// Roots without uv or Poetry get no `env:` on the gate step.
const UV_GATE_ENV =
  "        env:\n          UV_PROJECT_ENVIRONMENT: ${{ runner.temp }}/aletha-uv-venv\n";
const POETRY_GATE_ENV =
  "        env:\n          POETRY_VIRTUALENVS_CREATE: true\n" +
  "          POETRY_VIRTUALENVS_IN_PROJECT: false\n" +
  "          POETRY_VIRTUALENVS_PATH: ${{ runner.temp }}/aletha-poetry-venvs\n";

// Python in `judge`, from `pr/.python-version` only (else 3.x: setup-python would fall back to the
// runner's system Python), then Poetry's binary-only install into an environment outside `pr/`
// whatever `poetry.toml` says, or pip's isolated (`-I`: no `pip.py` from `pr/`) binary-only
// install of `requirements.txt`; a `pyproject.toml` alone installs nothing, as its dependencies
// install only by building it.
const setupPython = (version) =>
  "          node-version: 24\n" +
  "      - uses: actions/setup-python@6d4fd22b20465ccc0f7354476588e8df7c9ca0e0 # v7.1.0\n" +
  `        with:\n          ${version}\n      - name: Install base/\n`;
const POETRY_INSTALL =
  "      - name: Install pr/ (poetry)\n        working-directory: pr\n" +
  `        run: 'pipx install poetry==2.5.2 && POETRY_VIRTUALENVS_CREATE=true POETRY_VIRTUALENVS_IN_PROJECT=false POETRY_VIRTUALENVS_PATH="$RUNNER_TEMP/aletha-poetry-venvs" POETRY_INSTALLER_ONLY_BINARY=:all: POETRY_INSTALLER_NO_BINARY=:none: poetry install --no-root --no-directory --no-interaction'\n`;
const PIP_INSTALL =
  "      - name: Install pr/ (pip)\n        working-directory: pr\n" +
  "        run: 'python -I -m pip install --only-binary :all: -r requirements.txt'\n";

/** `--root` on uv, Poetry and pip roots: the toolchain in `judge` only, installs that build nothing. */
function drivePython(dir) {
  const bare = copyFixture("gate-workflow/pip");
  for (const name of ["requirements.txt", ".python-version"]) rmSync(join(bare, name));
  writeFileSync(join(bare, "pyproject.toml"), '[project]\nname = "bare"\nversion = "0.1.0"\n');
  // The uv root with Poetry's lockfile instead: the command reads names only.
  const poetry = copyFixture("gate-workflow/uv");
  rmSync(join(poetry, "uv.lock"));
  writeFileSync(join(poetry, "poetry.lock"), "");
  // A uv root that commits `.venv/bin/python`: the setup step still names no `pr/` directory.
  const planted = copyFixture("gate-workflow/uv");
  mkdirSync(join(planted, ".venv", "bin"), { recursive: true });
  writeFileSync(join(planted, ".venv", "pyvenv.cfg"), "home = /usr/bin\n");
  writeFileSync(join(planted, ".venv", "bin", "python"), "#!/bin/sh\n");
  const cases = [
    [
      copyFixture("gate-workflow/uv"),
      "a uv root syncs uv.lock and points the gate step at that environment",
      SETUP_UV,
      UV_SYNC,
      UV_GATE_ENV,
    ],
    [
      planted,
      "a uv root with a committed .venv sets up uv outside pr/",
      SETUP_UV,
      UV_SYNC,
      UV_GATE_ENV,
    ],
    [
      poetry,
      "a Poetry root takes .python-version, installs binaries only and points the gate step at that environment",
      setupPython("python-version-file: pr/.python-version"),
      POETRY_INSTALL,
      POETRY_GATE_ENV,
    ],
    [
      copyFixture("gate-workflow/pip"),
      "a pip root takes .python-version and installs requirements.txt binaries only",
      setupPython("python-version-file: pr/.python-version"),
      PIP_INSTALL,
      "",
    ],
    [
      bare,
      "a pyproject.toml alone takes 3.x and installs nothing",
      setupPython("python-version: 3.x"),
      "",
      "",
    ],
  ];
  for (const [root, what, setup, install, gateEnv] of cases) {
    const args = ["gate", "workflow", "--cli", CLI, "--install", INSTALL, "--root", root];
    expectRun({
      label: `--root: ${what}, after its setup step`,
      args,
      cwd: dir,
      exit: 0,
      includes: [
        setup,
        `${INSTALL_PR}${install}      - name: Gate, static phase\n        working-directory: base\n${gateEnv}${GATE}`,
      ],
    });
    jobsApart(args, dir);
  }
}

// PHP in `judge` with no token (`github-token` emptied: setup-php would write the job's token into
// `~/.composer/auth.json`); the version from `pr/.php-version` only when the root has one
// (setup-php fails on a named file that is missing), and the install without scripts and plugins
// only with `composer.lock` (`composer install` would write `pr/composer.lock`).
const setupPhp = (versionFile) =>
  "          node-version: 24\n" +
  "      - uses: shivammathur/setup-php@eb7c497e18156a6bbabfef1d3a82760b9eda3962 # 2.40.0\n" +
  `        with:\n${versionFile}          coverage: none\n          github-token: ''\n` +
  "        env:\n          COMPOSER_PROJECT_DIR: pr\n      - name: Install base/\n";
const COMPOSER_INSTALL =
  "      - name: Install pr/ (composer)\n        working-directory: pr\n" +
  "        run: composer install --no-interaction --no-progress --no-scripts --no-plugins\n";

/** `--root` on Composer roots: PHP in `judge` only, the install with `composer.lock`. */
function driveComposer(dir) {
  const locked = copyFixture("gate-workflow/composer");
  const unlocked = copyFixture("gate-workflow/composer");
  for (const name of ["composer.lock", ".php-version"]) rmSync(join(unlocked, name));
  const cases = [
    [
      locked,
      "with .php-version and composer.lock takes the version file and installs",
      "          php-version-file: pr/.php-version\n",
      COMPOSER_INSTALL,
    ],
    [unlocked, "with composer.json alone names no version file and installs nothing", "", ""],
  ];
  for (const [root, what, versionFile, install] of cases) {
    const args = ["gate", "workflow", "--cli", CLI, "--install", INSTALL, "--root", root];
    expectRun({
      label: `--root on a Composer root ${what}, after PHP without a token`,
      args,
      cwd: dir,
      exit: 0,
      includes: [
        setupPhp(versionFile),
        `${INSTALL_PR}${install}      - name: Gate, static phase\n`,
      ],
    });
    jobsApart(args, dir);
  }
}

/** `--root`: the toolchain of a Go root in `judge` only, and the roots it refuses. */
function driveRoot(dir) {
  const go = copyFixture("gate-workflow/go");
  const args = ["gate", "workflow", "--cli", CLI, "--install", INSTALL, "--root", go];
  expectRun({
    label:
      "--root on a Go root without go.sum sets up Go after Node 24 and installs nothing in pr/",
    args,
    cwd: dir,
    exit: 0,
    includes: [SETUP_GO, GO_NO_INSTALL],
  });
  jobsApart(args, dir);
  const plain = aletha(["gate", "workflow", "--cli", CLI], dir).out;
  expectExact({
    label: "--root on a root with no build tool prints the plain file",
    args: ["gate", "workflow", "--cli", CLI, "--root", copyFixture("init/detect/harnesses")],
    cwd: dir,
    exit: 0,
    out: plain,
  });
  expectExact({
    label: "--root on a missing directory is refused",
    args: ["gate", "workflow", "--cli", CLI, "--root", "missing"],
    cwd: dir,
    exit: 1,
    out: "gate workflow: --root: missing is not a directory\n",
  });
  expectExact({
    label: "--root on a root with uv.lock and poetry.lock is refused as the detection refuses it",
    args: ["gate", "workflow", "--cli", CLI, "--root", copyFixture("init/detect/two-python-locks")],
    cwd: dir,
    exit: 1,
    out: "gate workflow: uv.lock (uv) and poetry.lock (poetry) are lockfiles of 2 package managers next to pyproject.toml: delete the stale one\n",
  });
}

export default function drive() {
  const dir = makeTempDir();
  const both = ["gate", "workflow", "--cli", CLI, "--install", INSTALL];
  expectRun({
    label: "prints the four-job workflow for this repo's CLI and install command",
    args: both,
    cwd: dir,
    exit: 0,
    includes: [
      "name: aletha\n\non:\n  pull_request:\n\npermissions:\n  contents: read\n",
      JUDGE,
      JUDGE_PERMISSIONS,
      INSTALL_BASE,
      INSTALL_PR,
      GATE,
      `${ARTIFACT}          path: \${{ runner.temp }}/aletha-gate.json\n`,
      PUBLISH_JOB,
      PUBLISH_PERMISSIONS,
      RESULTS_ID,
      TAKE_BY_ID,
      TOKEN,
      PUBLISH,
      HEAD_BRANCH,
      PROOFS_JOB,
      RERUN,
      LINK_JOB,
      COMMENT,
    ],
  });
  jobsApart(both, dir);
  expectRun({
    label: "--browsers installs the browser in the job that runs the proofs",
    args: [...both, "--browsers", BROWSERS],
    cwd: dir,
    exit: 0,
    includes: [
      `        working-directory: pr\n        run: ${BROWSERS}\n      - name: Run the proofs`,
    ],
  });
  if (jobTexts([...both, "--browsers", BROWSERS], dir).judge.includes("playwright")) {
    throw new DriveFailure("judge installs a browser");
  }
  expectRun({
    label: "without --install the file has the two command lines and no install step",
    args: ["gate", "workflow", "--cli", CLI],
    cwd: dir,
    exit: 0,
    includes: [
      `      - name: Gate, static phase\n        working-directory: base\n${GATE}`,
      PUBLISH,
    ],
  });
  jobsApart(["gate", "workflow", "--cli", CLI], dir);
  expectExact({
    label: "an Actions expression in --cli is refused",
    args: ["gate", "workflow", "--cli", "node x.mjs ${{ github.token }}"],
    cwd: dir,
    exit: 1,
    out: "gate workflow: cli: must not contain ${{ (Actions would evaluate it inside the script)\n",
  });
  expectExact({
    label: "a blank --install is refused",
    args: ["gate", "workflow", "--cli", "node x.mjs", "--install", " "],
    cwd: dir,
    exit: 1,
    out: "gate workflow: install: must not be blank\n",
  });
  expectExact({
    label: "an --install that leaves lifecycle scripts on is refused",
    args: ["gate", "workflow", "--cli", CLI, "--install", "pnpm install --frozen-lockfile"],
    cwd: dir,
    exit: 1,
    out: "gate workflow: install: must switch lifecycle scripts off (--ignore-scripts, or --mode=skip-build for Yarn 2+): the judging job runs it in the pull request's tree\n",
  });
  expectExact({
    label: "a line break in --cli is refused",
    args: ["gate", "workflow", "--cli", "node x.mjs\n      - run: id"],
    cwd: dir,
    exit: 1,
    out: "gate workflow: cli: must hold printable ASCII only, found \\u000a\n",
  });
  expectRun({
    label: "--cli has no default",
    args: ["gate", "workflow", "--install", INSTALL],
    cwd: dir,
    exit: 1,
    includes: ["error: required option '--cli <command line>' not specified\n"],
  });
  driveJdk(dir);
  driveRust(dir);
  drivePython(dir);
  driveComposer(dir);
  driveRoot(dir);
}
