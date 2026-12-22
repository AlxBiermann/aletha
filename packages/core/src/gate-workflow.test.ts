import { describe, expect, it } from "vitest";
import { GateWorkflowError, renderGateWorkflow } from "./index.ts";

// The file as data (jobs, permissions, pins, conditions) is tested with Stage 0's workflow
// readers in `packages/cli/src/gate/workflow.test.ts`; core stays pure, so it reads no files.
const CLI = "node tools/vendor/aletha.mjs";
const INSTALL = "corepack enable && pnpm install --frozen-lockfile --ignore-scripts";
const GATE_ARGS = 'gate run --phase static --root ../pr --results "$RUNNER_TEMP/aletha-gate.json"';
const PUBLISH_ARGS =
  'gate publish --results "$RUNNER_TEMP/aletha-gate-results/aletha-gate.json" --sha "$HEAD_SHA"';
const SCRIPTS_ON =
  "install: must switch lifecycle scripts off (--ignore-scripts, or --mode=skip-build for Yarn 2+): the judging job runs it in the pull request's tree";

function issuesOf(input: Parameters<typeof renderGateWorkflow>[0]): readonly string[] {
  try {
    renderGateWorkflow(input);
  } catch (error) {
    if (error instanceof GateWorkflowError) return error.issues;
    throw error;
  }
  throw new Error("expected renderGateWorkflow to throw");
}

/** The jobs `judge` and `publish` of a rendering: what stands before the two of the evidence. */
const gateJobs = (text: string): string => text.slice(0, text.indexOf("\n  evidence:\n"));
const NAME_BRANCH =
  'test "$(git rev-parse HEAD)" = "$HEAD_SHA" && git switch --quiet --force-create "$HEAD_REF"';

/** The commands of `gateJobs`, without the step that names the head branch in `pr/`. */
const runLines = (text: string): string[] =>
  gateJobs(text)
    .replace(NAME_BRANCH, "")
    .split("\n")
    .flatMap((line) => {
      const match = /^ {8}run: (.+)$/.exec(line);
      return match?.[1] === undefined ? [] : [match[1]];
    });

describe("renderGateWorkflow", () => {
  it("gives the same bytes for the same inputs, newline-terminated", () => {
    const text = renderGateWorkflow({ cli: CLI, install: INSTALL });
    expect(renderGateWorkflow({ cli: CLI, install: INSTALL })).toBe(text);
    expect(text.endsWith('--pr "$PR_NUMBER"\n')).toBe(true);
    expect(text.endsWith("\n\n")).toBe(false);
  });

  it("prints the two command lines with the given CLI, and the install only when given", () => {
    const gate = `${CLI} ${GATE_ARGS}`;
    const publish = `${CLI} ${PUBLISH_ARGS}`;
    expect(runLines(renderGateWorkflow({ cli: CLI }))).toEqual([gate, publish]);
    // judge: base/, pr/, the gate; publish: base/, the publishing.
    expect(runLines(renderGateWorkflow({ cli: CLI, install: INSTALL }))).toEqual([
      INSTALL,
      INSTALL,
      gate,
      INSTALL,
      publish,
    ]);
  });

  it("says in the file what a pull request from a fork gets", () => {
    expect(renderGateWorkflow({ cli: CLI })).toContain(
      "# A pull request from a fork gets a read-only token",
    );
  });

  // A plain scalar starting with one of these, or ending in a colon, is not the string written.
  const AWKWARD = [
    ...["-", "[", "{", "&", "*", "!", "|", ">", "%", "@", "`", "'", "#", "?", "2", ".", "~"].map(
      (start) => `${start}x it's b --ignore-scripts`,
    ),
    "--ignore-scripts make install:",
    " npm ci --ignore-scripts",
    "npm ci --ignore-scripts ",
    "echo a: b --ignore-scripts # c",
    // One trigger each, after a plain start.
    "echo a: b --ignore-scripts",
    "npm ci --ignore-scripts # c",
    "npm ci --ignore-scripts x:",
    "--ignore-scripts",
  ];

  it("single-quotes a command YAML would not read back as written", () => {
    expect(runLines(renderGateWorkflow({ cli: '"$NODE" it\'s.mjs' }))[0]).toBe(
      `'"$NODE" it''s.mjs ${GATE_ARGS}'`,
    );
    for (const command of AWKWARD) {
      expect(runLines(renderGateWorkflow({ cli: CLI, install: command }))[0]).toBe(
        `'${command.replaceAll("'", "''")}'`,
      );
    }
    for (const start of ["./install.sh", "../x", "/usr/bin/env pnpm i", "$PNPM i", "_x"]) {
      const command = `${start} --ignore-scripts`;
      expect(runLines(renderGateWorkflow({ cli: CLI, install: command }))[0]).toBe(command);
    }
  });

  it("refuses a blank input", () => {
    expect(issuesOf({ cli: "" })).toEqual(["cli: must not be blank"]);
    expect(issuesOf({ cli: CLI, browsers: " " })).toEqual(["browsers: must not be blank"]);
    expect(issuesOf({ cli: CLI, install: " " })).toEqual(["install: must not be blank"]);
  });

  it("refuses a character outside printable ASCII, naming it", () => {
    expect(issuesOf({ cli: "node x.mjs\n      - run: evil" })).toEqual([
      "cli: must hold printable ASCII only, found \\u000a",
    ]);
    expect(issuesOf({ cli: CLI, install: "pnpm\tinstall --ignore-scripts" })).toEqual([
      "install: must hold printable ASCII only, found \\u0009",
    ]);
    expect(issuesOf({ cli: "node \u00e4.mjs" })).toEqual([
      "cli: must hold printable ASCII only, found \\u00e4",
    ]);
  });

  it("refuses an Actions expression", () => {
    expect(issuesOf({ cli: "node x.mjs ${{ github.token }}" })).toEqual([
      "cli: must not contain ${{ (Actions would evaluate it inside the script)",
    ]);
    expect(issuesOf({ cli: CLI, install: "echo ${{secrets.X}} --ignore-scripts" })).toEqual([
      "install: must not contain ${{ (Actions would evaluate it inside the script)",
    ]);
  });

  it("refuses an install command that leaves lifecycle scripts on", () => {
    for (const install of [
      "pnpm install --frozen-lockfile",
      "npm ci --ignore-scripts=false",
      "npm ci --no-ignore-scripts",
      "npm ci x--ignore-scripts",
      "yarn install --mode=update-lockfile",
    ]) {
      expect(issuesOf({ cli: CLI, install })).toEqual([SCRIPTS_ON]);
    }
    for (const install of [
      "npm ci --ignore-scripts",
      "--ignore-scripts",
      "yarn install --immutable --mode=skip-build",
      "yarn install --mode skip-build",
    ]) {
      expect(runLines(renderGateWorkflow({ cli: CLI, install }))).toHaveLength(5);
    }
    // `cli` is the default branch's own command line and carries no such demand.
    expect(runLines(renderGateWorkflow({ cli: "npx aletha" }))).toHaveLength(2);
  });

  it("reports every problem of both inputs, cli first", () => {
    expect(issuesOf({ cli: " ", install: "a\n${{ x }}" })).toEqual([
      "cli: must not be blank",
      "install: must hold printable ASCII only, found \\u000a",
      "install: must not contain ${{ (Actions would evaluate it inside the script)",
      SCRIPTS_ON,
    ]);
  });
});

describe("renderGateWorkflow with build tools", () => {
  const SETUP_GO = [
    "      - uses: actions/setup-go@d8cbb8045d7f43706b9177cceb36c1f91a6644d5 # v7.1.0",
    "        with:",
    "          go-version-file: pr/go.mod",
    "          cache: false",
  ];
  const install = (directory: string) => [
    `      - name: Install ${directory}/`,
    `        working-directory: ${directory}`,
    `        run: ${INSTALL}`,
  ];
  const GATE = "      - name: Gate, static phase";
  /** The judge's steps from Node 24's input to the gate step's name. */
  const nodeToGate = (text: string): string[] => {
    const lines = text.split("\n");
    return lines.slice(lines.indexOf("          node-version: 24"), lines.indexOf(GATE) + 1);
  };
  const ALL = ["maven", "gradle", "cargo", "uv", "poetry", "pip", "composer", "go"];
  const GATE_RUN = `        run: ${CLI} ${GATE_ARGS}`;
  /** The gate step's lines, from its name to its `run:`. */
  const gateStep = (text: string): string[] => {
    const lines = text.split("\n");
    const at = lines.indexOf(GATE);
    return lines.slice(at, lines.indexOf(GATE_RUN, at) + 1);
  };
  const gateWith = (env: string[]) => [
    GATE,
    "        working-directory: base",
    ...(env.length === 0 ? [] : ["        env:", ...env]),
    GATE_RUN,
  ];
  const UV_GATE_ENV = ["          UV_PROJECT_ENVIRONMENT: ${{ runner.temp }}/aletha-uv-venv"];
  const POETRY_GATE_ENV = [
    "          POETRY_VIRTUALENVS_CREATE: true",
    "          POETRY_VIRTUALENVS_IN_PROJECT: false",
    "          POETRY_VIRTUALENVS_PATH: ${{ runner.temp }}/aletha-poetry-venvs",
  ];

  it("go row: sets up Go after Node 24 and installs nothing in pr/, with or without go.sum", () => {
    // `go mod download` would add missing go.sum lines: the gate would judge a tree the PR lacks.
    for (const rootEntries of [["go.mod", "go.sum", "main.go"], ["go.mod"]]) {
      const go = { buildTools: ["go"], rootEntries };
      expect(nodeToGate(renderGateWorkflow({ cli: CLI, install: INSTALL, ...go }))).toEqual([
        "          node-version: 24",
        ...SETUP_GO,
        ...install("base"),
        ...install("pr"),
        GATE,
      ]);
      expect(nodeToGate(renderGateWorkflow({ cli: CLI, ...go }))).toEqual([
        "          node-version: 24",
        ...SETUP_GO,
        GATE,
      ]);
    }
    // A workspace without go.mod at the root takes its Go version from go.work.
    expect(
      nodeToGate(renderGateWorkflow({ cli: CLI, buildTools: ["go"], rootEntries: ["go.work"] })),
    ).toEqual([
      "          node-version: 24",
      ...SETUP_GO.slice(0, 2),
      "          go-version-file: pr/go.work",
      "          cache: false",
      GATE,
    ]);
  });

  it("adds no step for no build tool", () => {
    const plain = renderGateWorkflow({ cli: CLI, install: INSTALL });
    expect(renderGateWorkflow({ cli: CLI, install: INSTALL, buildTools: [] })).toBe(plain);
    expect(renderGateWorkflow({ cli: CLI, install: INSTALL, rootEntries: ["uv.lock"] })).toBe(
      plain,
    );
  });

  const setupJava = (version: string) => [
    "      - uses: actions/setup-java@d1374f8ac74474200d16ef8ecee22c7ae7a51880 # v6.3.0",
    "        with:",
    "          distribution: temurin",
    `          ${version}`,
  ];

  it("sets up the jdk once for Maven, Gradle and both, with no install step of its own", () => {
    for (const buildTools of [["maven"], ["gradle"], ["maven", "gradle"], ["gradle", "maven"]]) {
      const rootEntries = ["pom.xml", "build.gradle.kts"];
      expect(
        nodeToGate(renderGateWorkflow({ cli: CLI, install: INSTALL, buildTools, rootEntries })),
      ).toEqual([
        "          node-version: 24",
        ...setupJava("java-version: latest"),
        ...install("base"),
        ...install("pr"),
        GATE,
      ]);
      expect(nodeToGate(renderGateWorkflow({ cli: CLI, buildTools, rootEntries }))).toEqual([
        "          node-version: 24",
        ...setupJava("java-version: latest"),
        GATE,
      ]);
    }
  });

  it("takes the jdk version from .java-version only; .sdkmanrc or .tool-versions gives latest", () => {
    const cases: [string[], string][] = [
      [
        [".tool-versions", ".sdkmanrc", ".java-version", "pom.xml"],
        "java-version-file: pr/.java-version",
      ],
      [[".sdkmanrc", "pom.xml"], "java-version: latest"],
      [[".tool-versions", "pom.xml"], "java-version: latest"],
    ];
    for (const [rootEntries, version] of cases) {
      const text = renderGateWorkflow({ cli: CLI, buildTools: ["maven", "gradle"], rootEntries });
      expect(nodeToGate(text)).toEqual(["          node-version: 24", ...setupJava(version), GATE]);
    }
  });

  it("puts the jdk before Go, in table order, and installs nothing in pr/", () => {
    const rootEntries = ["go.mod", "pom.xml", ".java-version"];
    const text = renderGateWorkflow({ cli: CLI, buildTools: ["go", "maven"], rootEntries });
    expect(nodeToGate(text)).toEqual([
      "          node-version: 24",
      ...setupJava("java-version-file: pr/.java-version"),
      ...SETUP_GO,
      GATE,
    ]);
  });

  const SETUP_RUST = [
    "      - uses: actions-rust-lang/setup-rust-toolchain@a188e68d0fd2bd36ad51dccb2b07ba6e75105f30 # v2.0.1",
    "        with:",
    "          rust-src-dir: pr",
    "          cache: false",
  ];
  const LOCKED_FETCH = [
    "      - name: Install pr/ (cargo)",
    "        working-directory: pr",
    "        run: cargo fetch --locked",
  ];

  it("sets up the rust toolchain of pr/ without a toolchain input; cargo fetch --locked with Cargo.lock, no fetch without", () => {
    const cases: [string[], string[]][] = [
      [["Cargo.toml", "Cargo.lock", "rust-toolchain.toml"], LOCKED_FETCH],
      [["Cargo.toml", "Cargo.lock"], LOCKED_FETCH],
      // `cargo fetch` would write `pr/Cargo.lock`: the gate would judge a tree the PR lacks.
      [["Cargo.toml", "rust-toolchain"], []],
      [["Cargo.toml"], []],
    ];
    for (const [rootEntries, fetch] of cases) {
      const options = { cli: CLI, buildTools: ["cargo"], rootEntries };
      expect(nodeToGate(renderGateWorkflow({ ...options, install: INSTALL }))).toEqual([
        "          node-version: 24",
        ...SETUP_RUST,
        ...install("base"),
        ...install("pr"),
        ...fetch,
        GATE,
      ]);
      expect(nodeToGate(renderGateWorkflow(options))).toEqual([
        "          node-version: 24",
        ...SETUP_RUST,
        ...fetch,
        GATE,
      ]);
    }
  });

  it("puts rust between the jdk and Go, in table order; only cargo installs in pr/", () => {
    const rootEntries = ["go.mod", "pom.xml", "Cargo.toml", "Cargo.lock"];
    const buildTools = ["go", "cargo", "maven"];
    expect(nodeToGate(renderGateWorkflow({ cli: CLI, buildTools, rootEntries }))).toEqual([
      "          node-version: 24",
      ...setupJava("java-version: latest"),
      ...SETUP_RUST,
      ...SETUP_GO,
      ...LOCKED_FETCH,
      GATE,
    ]);
  });

  const setupPhp = (versionFile: string[]) => [
    "      - uses: shivammathur/setup-php@eb7c497e18156a6bbabfef1d3a82760b9eda3962 # 2.40.0",
    "        with:",
    ...versionFile,
    "          coverage: none",
    "          github-token: ''",
    "        env:",
    "          COMPOSER_PROJECT_DIR: pr",
  ];
  const VERSION_FILE = ["          php-version-file: pr/.php-version"];
  const COMPOSER_INSTALL = [
    "      - name: Install pr/ (composer)",
    "        working-directory: pr",
    "        run: composer install --no-interaction --no-progress --no-scripts --no-plugins",
  ];

  it("composer row: sets up php from pr/.php-version only when the root has one; installs without scripts and plugins only with composer.lock", () => {
    const cases: [string[], string[], string[]][] = [
      [["composer.json", "composer.lock", ".php-version"], VERSION_FILE, COMPOSER_INSTALL],
      // setup-php fails on a named file that is missing; without one it reads COMPOSER_PROJECT_DIR.
      [["composer.json", "composer.lock"], [], COMPOSER_INSTALL],
      // `composer install` without a lockfile would write `pr/composer.lock`.
      [["composer.json", ".php-version"], VERSION_FILE, []],
      [["composer.json"], [], []],
    ];
    for (const [rootEntries, versionFile, composerInstall] of cases) {
      const options = { cli: CLI, buildTools: ["composer"], rootEntries };
      expect(nodeToGate(renderGateWorkflow({ ...options, install: INSTALL }))).toEqual([
        "          node-version: 24",
        ...setupPhp(versionFile),
        ...install("base"),
        ...install("pr"),
        ...composerInstall,
        GATE,
      ]);
      expect(nodeToGate(renderGateWorkflow(options))).toEqual([
        "          node-version: 24",
        ...setupPhp(versionFile),
        ...composerInstall,
        GATE,
      ]);
    }
  });

  it("puts php between rust and Go, in table order; cargo and composer install in pr/", () => {
    const rootEntries = ["go.mod", "Cargo.toml", "Cargo.lock", "composer.json", "composer.lock"];
    const buildTools = ["go", "composer", "cargo"];
    expect(nodeToGate(renderGateWorkflow({ cli: CLI, buildTools, rootEntries }))).toEqual([
      "          node-version: 24",
      ...SETUP_RUST,
      ...setupPhp([]),
      ...SETUP_GO,
      ...LOCKED_FETCH,
      ...COMPOSER_INSTALL,
      GATE,
    ]);
  });

  // No `working-directory: pr`: the action's `uv python find` there would start a committed
  // `pr/.venv/bin/python`; no `version-file`: one without a `required-version` fails the action.
  const SETUP_UV = [
    "      - uses: astral-sh/setup-uv@36300bab3f61b84e19f32b6bd26b7897f3c7e951 # v10.4.2",
    "        with:",
    "          enable-cache: false",
    "          add-problem-matchers: false",
  ];
  // The environment outside `pr/`: uv would reuse a committed `pr/.venv` and start its python.
  const UV_SYNC = [
    "      - name: Install pr/ (uv)",
    "        working-directory: pr",
    '        run: UV_PROJECT_ENVIRONMENT="$RUNNER_TEMP/aletha-uv-venv" uv sync --locked --no-install-workspace --no-build',
  ];

  it("uv row: sets up uv outside pr/ without its cache or matcher; syncs the lockfile into an environment outside pr/ without building, workspace members left out", () => {
    for (const rootEntries of [["pyproject.toml", "uv.lock", ".python-version"], ["uv.lock"]]) {
      const options = { cli: CLI, buildTools: ["uv"], rootEntries };
      expect(nodeToGate(renderGateWorkflow({ ...options, install: INSTALL }))).toEqual([
        "          node-version: 24",
        ...SETUP_UV,
        ...install("base"),
        ...install("pr"),
        ...UV_SYNC,
        GATE,
      ]);
    }
  });

  const setupPython = (version: string) => [
    "      - uses: actions/setup-python@6d4fd22b20465ccc0f7354476588e8df7c9ca0e0 # v7.1.0",
    "        with:",
    `          ${version}`,
  ];
  const PYTHON_VERSION_FILE = "python-version-file: pr/.python-version";
  // Every `virtualenvs` setting from the environment: a `poetry.toml` must not put the
  // environment in `pr/`, where Poetry would reuse a committed one and start its python.
  const POETRY_INSTALL = [
    "      - name: Install pr/ (poetry)",
    "        working-directory: pr",
    `        run: 'pipx install poetry==2.5.2 && POETRY_VIRTUALENVS_CREATE=true POETRY_VIRTUALENVS_IN_PROJECT=false POETRY_VIRTUALENVS_PATH="$RUNNER_TEMP/aletha-poetry-venvs" POETRY_INSTALLER_ONLY_BINARY=:all: POETRY_INSTALLER_NO_BINARY=:none: poetry install --no-root --no-directory --no-interaction'`,
  ];
  // `-I`: without it `python -m` puts `pr/` first on `sys.path`, and a `pip.py` there would run.
  const PIP_INSTALL = [
    "      - name: Install pr/ (pip)",
    "        working-directory: pr",
    "        run: 'python -I -m pip install --only-binary :all: -r requirements.txt'",
  ];

  it("python rows: poetry and pip take pr/.python-version only, else 3.x; poetry installs binaries only, pip requirements.txt only", () => {
    const cases: [string, string[], string, string[]][] = [
      [
        "poetry",
        ["pyproject.toml", "poetry.lock", ".python-version"],
        PYTHON_VERSION_FILE,
        POETRY_INSTALL,
      ],
      // setup-python reads no version from a .tool-versions without python or such a pyproject.toml
      // and falls back to the runner's system Python, where pip refuses to install.
      [
        "poetry",
        ["pyproject.toml", "poetry.lock", ".tool-versions"],
        "python-version: 3.x",
        POETRY_INSTALL,
      ],
      [
        "pip",
        ["requirements.txt", ".python-version", "pyproject.toml"],
        PYTHON_VERSION_FILE,
        PIP_INSTALL,
      ],
      ["pip", ["requirements.txt", ".tool-versions"], "python-version: 3.x", PIP_INSTALL],
      // Its dependencies install only by building the project: no install.
      ["pip", ["pyproject.toml"], "python-version: 3.x", []],
    ];
    for (const [tool, rootEntries, version, pythonInstall] of cases) {
      const options = { cli: CLI, buildTools: [tool], rootEntries };
      expect(nodeToGate(renderGateWorkflow({ ...options, install: INSTALL }))).toEqual([
        "          node-version: 24",
        ...setupPython(version),
        ...install("base"),
        ...install("pr"),
        ...pythonInstall,
        GATE,
      ]);
    }
  });

  it("python rows share one setup-python step; uv and python sit between rust and php, in table order", () => {
    const rootEntries = ["Cargo.toml", "pyproject.toml", "requirements.txt", "composer.json"];
    const buildTools = ["composer", "pip", "poetry", "uv", "cargo"];
    expect(nodeToGate(renderGateWorkflow({ cli: CLI, buildTools, rootEntries }))).toEqual([
      "          node-version: 24",
      ...SETUP_RUST,
      ...SETUP_UV,
      ...setupPython("python-version: 3.x"),
      ...setupPhp([]),
      ...UV_SYNC,
      ...POETRY_INSTALL,
      ...PIP_INSTALL,
      GATE,
    ]);
  });

  // A static row runs `uv run --no-sync <tool>` in `pr/`: without the install's
  // `UV_PROJECT_ENVIRONMENT` uv would make an empty `pr/.venv` and find no tool.
  it("gate step: points uv at the environment its install made", () => {
    for (const buildTools of [["uv"], ["cargo", "uv", "go"]]) {
      for (const install of [INSTALL, undefined]) {
        const options = { cli: CLI, install, buildTools, rootEntries: ["uv.lock", "Cargo.lock"] };
        const text = renderGateWorkflow(options);
        expect(gateStep(text)).toEqual(gateWith(UV_GATE_ENV));
        // The same directory the install wrote, `$RUNNER_TEMP` in the shell.
        expect(runLines(text)).toContain(
          'UV_PROJECT_ENVIRONMENT="$RUNNER_TEMP/aletha-uv-venv" uv sync --locked --no-install-workspace --no-build',
        );
      }
    }
  });

  // `poetry run` in `pr/` looks for the environment where the settings say, whatever a
  // `poetry.toml` there says: the three values the install used.
  it("gate step: points poetry at the environment its install made", () => {
    const rootEntries = ["pyproject.toml", "poetry.lock", "uv.lock", "requirements.txt"];
    const cases: [string[], string[]][] = [
      [["poetry"], POETRY_GATE_ENV],
      [["poetry", "pip"], POETRY_GATE_ENV],
      // Both, in table order: uv's first.
      [
        ["poetry", "uv"],
        [...UV_GATE_ENV, ...POETRY_GATE_ENV],
      ],
    ];
    for (const [buildTools, env] of cases) {
      const text = renderGateWorkflow({ cli: CLI, install: INSTALL, buildTools, rootEntries });
      expect(gateStep(text)).toEqual(gateWith(env));
      const poetry = runLines(text).filter((line) => line.includes(" poetry install "));
      expect(poetry).toHaveLength(1);
      expect(poetry[0]).toContain(
        ' POETRY_VIRTUALENVS_CREATE=true POETRY_VIRTUALENVS_IN_PROJECT=false POETRY_VIRTUALENVS_PATH="$RUNNER_TEMP/aletha-poetry-venvs" ',
      );
    }
  });

  it("gate step: no env without uv or poetry, and never a token", () => {
    const others = ALL.filter((tool) => tool !== "uv" && tool !== "poetry");
    const rootEntries = ["go.mod", "Cargo.lock", "requirements.txt", "composer.lock"];
    for (const buildTools of [[], ...others.map((tool) => [tool]), others]) {
      for (const install of [INSTALL, undefined]) {
        const text = renderGateWorkflow({ cli: CLI, install, buildTools, rootEntries });
        expect(gateStep(text)).toEqual(gateWith([]));
      }
    }
    // Every row at once: the gate step names only where the installs put their environments,
    // under the runner's temp directory, never a token, a secret or a value of the pull request.
    const text = renderGateWorkflow({ cli: CLI, install: INSTALL, buildTools: ALL, rootEntries });
    const env = gateStep(text).slice(3, -1);
    expect(env).toEqual([...UV_GATE_ENV, ...POETRY_GATE_ENV]);
    for (const line of env) {
      expect(line).toMatch(/^ {10}[A-Z_]+: (?:true|false|\$\{\{ runner\.temp \}\}\/[a-z-]+)$/);
    }
    expect(gateJobs(text).split("github.token")).toHaveLength(2);
    expect(text).not.toContain("secrets");
  });

  it("renders the publish job byte for byte the same: publish without toolchain", () => {
    const publishOf = (text: string) => gateJobs(text).slice(text.indexOf("\n  publish:\n"));
    for (const extra of [{}, { install: INSTALL }]) {
      const plain = renderGateWorkflow({ cli: CLI, ...extra });
      const tooled = renderGateWorkflow({
        cli: CLI,
        ...extra,
        buildTools: ALL,
        rootEntries: ["go.mod"],
      });
      expect(publishOf(tooled)).toBe(publishOf(plain));
      expect(publishOf(plain).length).toBeGreaterThan(100);
      // The difference is in judge: the measure compares the jobs, not two equal files.
      expect(tooled).not.toBe(plain);
    }
  });

  it("refuses build tools the table does not know, naming the known ones, and one named twice", () => {
    const known = "known: maven, gradle, cargo, uv, poetry, pip, composer, go";
    expect(issuesOf({ cli: CLI, buildTools: ["go", "rust", "go", "__proto__"] })).toEqual([
      'buildTools: "go" is named more than once',
      `buildTools: unknown build tool "rust"; ${known}`,
      `buildTools: unknown build tool "__proto__"; ${known}`,
    ]);
    expect(issuesOf({ cli: " ", buildTools: ["maven", "maven"] })).toEqual([
      "cli: must not be blank",
      'buildTools: "maven" is named more than once',
    ]);
  });
});
