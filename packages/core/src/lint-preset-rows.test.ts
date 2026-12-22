import { describe, expect, it } from "vitest";
import { InitGateError } from "./init-gate-validation.ts";
import { ratchetCommands } from "./init-gate.ts";
import {
  LINT_CONFIG_PATHS,
  LINT_PRESET_ROWS,
  lintPresetAt,
  lintPresetsAt,
} from "./lint-preset-rows.ts";

const RUFF_ARGS =
  "check --config .aletha/ratchet/ruff.toml --ignore-noqa --output-format sarif --output-file {reports}ruff.sarif --exit-zero .";

describe("LINT_PRESET_ROWS", () => {
  it("gives the python build tools the ruff step", () => {
    const steps = {
      uv: LINT_PRESET_ROWS.uv.steps[0],
      poetry: LINT_PRESET_ROWS.poetry.steps[0],
      pip: LINT_PRESET_ROWS.pip.steps[0],
    };
    expect(steps).toEqual({
      uv: {
        id: "ruff",
        run: `uv run --no-sync ruff ${RUFF_ARGS}`,
        phase: "static",
        admission: ["pyproject.toml", "uv.lock"],
        install: "`uv add --dev ruff`",
      },
      poetry: {
        id: "ruff",
        run: `poetry run ruff ${RUFF_ARGS}`,
        phase: "static",
        admission: ["pyproject.toml", "poetry.lock"],
        install: "`poetry add --group dev ruff`",
      },
      pip: {
        id: "ruff",
        run: `python -I -m ruff ${RUFF_ARGS}`,
        phase: "static",
        admission: ["pyproject.toml", "requirements.txt"],
        // pip resolves the newest ruff on every install unless requirements.txt pins it
        install:
          "a pinned line `ruff==<version>` in requirements.txt, then `python -I -m pip install -r requirements.txt`",
      },
    });
    // The planner takes each step and, without ESLint, admits new rules on a change to its paths
    // alone, all protected.
    const rows = Object.values(steps).map((step) => {
      const { check } = ratchetCommands({ cli: "npx aletha", sarifSteps: step ? [step] : [] });
      return check?.split(" --admit-new-rules-if-changed ")[1];
    });
    expect(rows).toEqual([
      ".aletha/ratchet pyproject.toml uv.lock",
      ".aletha/ratchet pyproject.toml poetry.lock",
      ".aletha/ratchet pyproject.toml requirements.txt",
    ]);
  });

  it("writes a ruff config with the thresholds ruff has, one shared by the python build tools", () => {
    const [config] = LINT_PRESET_ROWS.uv.configs;
    expect(LINT_PRESET_ROWS.poetry.configs).toEqual([config]);
    expect(LINT_PRESET_ROWS.pip.configs).toEqual([config]);
    expect(LINT_CONFIG_PATHS).toEqual([
      ".aletha/ratchet/ruff.toml",
      ".aletha/ratchet/.golangci.yml",
      ".aletha/ratchet/clippy.toml",
      ".aletha/ratchet/phpmd.yml",
      ".aletha/ratchet/checkstyle.xml",
      ".aletha/ratchet/checkstyle.init.gradle",
      ".aletha/ratchet/spotbugs.init.gradle",
    ]);
    const settings = (config?.text ?? "").split("\n").filter((line) => !line.startsWith("#"));
    expect(settings).toEqual([
      // an unprotected .gitignore or .ignore line must not hide a tracked file
      "respect-gitignore = false",
      // ruff's default without dist: environments, caches and dependencies at any depth
      'exclude = [".bzr", ".direnv", ".eggs", ".git", ".git-rewrite", ".hg", ".ipynb_checkpoints", ".mypy_cache", ".nox", ".pants.d", ".pyenv", ".pytest_cache", ".pytype", ".ruff_cache", ".svn", ".tox", ".venv", ".vscode", "__pypackages__", "_build", "buck-out", "node_modules", "site-packages", "venv"]',
      // the build output the ESLint ratchet skips, at the root only: src/build is a package
      'extend-exclude = ["./dist", "./build", "./out", "./.next", "./.angular", "./.nuxt", "./.output", "./.vinxi", "./coverage", "./.aletha"]',
      "",
      "[lint]",
      // complexity, max-params, max-lines-per-function (as statements), max-depth: nothing else
      'select = ["C901", "PLR0913", "PLR0915", "PLR1702"]',
      "preview = true",
      "explicit-preview-rules = true",
      "",
      "[lint.mccabe]",
      "max-complexity = 10",
      "",
      "[lint.pylint]",
      "max-args = 4",
      "max-nested-blocks = 3",
      "max-statements = 60",
      "",
    ]);
  });

  it("gives go the golangci-lint step, run from the module's pinned tool and never from vendor/", () => {
    const [step] = LINT_PRESET_ROWS.go.steps;
    expect(step).toEqual({
      id: "golangci-lint",
      // the folders of the module's packages `./...` reaches, `_hid` and `testdata/` ones included;
      // -mod=readonly: built from the module cache at go.mod's version; `go tool` would build a
      // vendor/ copy, which no policy protects
      run: "packages=$(go list -mod=readonly -deps -f '{{if .Module}}{{if .Module.Main}}{{.Dir}}{{end}}{{end}}' ./...) && go run -mod=readonly github.com/golangci/golangci-lint/v2/cmd/golangci-lint run --config .aletha/ratchet/.golangci.yml --output.text.path stderr --output.sarif.path {reports}golangci-lint.sarif --issues-exit-code 0 $packages",
      phase: "static",
      admission: ["go.mod", "go.sum"],
      install: "`go get -tool github.com/golangci/golangci-lint/v2/cmd/golangci-lint@<version>`",
    });
    const { check } = ratchetCommands({ cli: "npx aletha", sarifSteps: step ? [step] : [] });
    expect(check?.split(" --admit-new-rules-if-changed ")[1]).toBe(".aletha/ratchet go.mod go.sum");
  });

  it("writes a golangci-lint config with the thresholds, no issue caps and the standard linters", () => {
    const settings = (LINT_PRESET_ROWS.go.configs[0]?.text ?? "")
      .split("\n")
      .filter((line) => !line.startsWith("#"));
    expect(settings).toEqual([
      'version: "2"',
      "run:",
      // paths relative to the root, not to .aletha/ratchet/
      "  relative-path-mode: wd",
      "  tests: true",
      "linters:",
      // errcheck, govet, ineffassign, staticcheck, unused
      "  default: standard",
      "  enable: [cyclop, funlen, revive, godox, nolintlint]",
      "  settings:",
      "    cyclop:",
      "      max-complexity: 10",
      "    funlen:",
      "      lines: 60",
      "      statements: -1",
      "      ignore-comments: true",
      "    revive:",
      "      rules:",
      "        - name: argument-limit",
      "          arguments: [4]",
      "        - name: max-control-nesting",
      "          arguments: [3]",
      "        - name: file-length-limit",
      "          arguments: [{ max: 400, skipComments: true, skipBlankLines: true }]",
      // the comments golangci-lint and revive obey count as findings
      "    godox:",
      '      keywords: ["nolint", "/nolint", "revive:disable", "Code generated", "// Code generated"]',
      "    nolintlint:",
      "      require-specific: true",
      "      allow-unused: true",
      "  exclusions:",
      // a generated-code header hides no file from the linters that honour this setting
      "    generated: disable",
      // node_modules at any depth; the other folders the ESLint ratchet skips at the root alone,
      // so a package such as internal/build still counts
      "    paths:",
      '      - "(^|/)node_modules/"',
      "      - '^(dist|build|out|\\.next|\\.angular|\\.nuxt|\\.output|\\.vinxi|coverage|\\.aletha)/'",
      // golangci-lint's defaults drop findings: 50 per linter, 3 per text, one per line
      "issues:",
      "  max-issues-per-linter: 0",
      "  max-same-issues: 0",
      "  uniq-by-line: false",
      "",
    ]);
  });

  it("runs clippy in the exec row alone, with every Cargo.toml as its quoted admission glob", () => {
    const [step] = LINT_PRESET_ROWS.cargo.steps;
    if (step === undefined) throw new Error("cargo has no lint preset");
    const { check, checkExec } = ratchetCommands({ cli: "npx aletha", sarifSteps: [step] });
    expect(check).toBeUndefined();
    expect(checkExec?.split(" --admit-new-rules-if-changed ")[1]).toBe(
      ".aletha/ratchet ':(glob)**/Cargo.toml' .cargo/config.toml rust-toolchain.toml rust-toolchain",
    );
  });

  it("refuses an admission glob that is no pattern of the written policy, character for character", () => {
    const [step] = LINT_PRESET_ROWS.cargo.steps;
    if (step === undefined) throw new Error("cargo has no lint preset");
    const admission = ["**/Cargo.toml", "**/Cargo.*", "crates/*/Cargo.toml", "**/cargo.toml", "**"];
    let issues: readonly string[] = [];
    try {
      ratchetCommands({ cli: "npx aletha", sarifSteps: [{ ...step, admission }] });
    } catch (error) {
      if (!(error instanceof InitGateError)) throw error;
      issues = error.issues;
    }
    expect(issues).toEqual(
      admission
        .slice(1)
        .map(
          (glob) =>
            `sarifSteps.0.admission: the glob "${glob}" is no pattern of the policy init writes: name one of INITIAL_PROTECTED_PATHS exactly`,
        ),
    );
  });

  it("gives cargo the clippy step: every target of the workspace, --locked only with Cargo.lock, phase exec", () => {
    const row = LINT_PRESET_ROWS.cargo;
    // the threshold lints forced to warnings, so no #[allow] or [lints] table hides them, and
    // every denied lint capped at a warning, so it is counted, not a failed build
    const lints =
      "--cap-lints warn --force-warn clippy::cognitive_complexity --force-warn clippy::too_many_arguments --force-warn clippy::too_many_lines --force-warn clippy::excessive_nesting";
    // the messages into a file first, then the converter: no pipe hides cargo's exit
    const run = (cargo: string) =>
      `CLIPPY_CONF_DIR=.aletha/ratchet ${cargo} --workspace --all-targets --message-format=json -- ${lints} > {reports}clippy.json && clippy-sarif --input {reports}clippy.json --output {reports}clippy.sarif`;
    const step = {
      id: "clippy",
      run: run("cargo clippy"),
      phase: "exec",
      admission: ["**/Cargo.toml", ".cargo/config.toml", "rust-toolchain.toml", "rust-toolchain"],
      install:
        'a `rust-toolchain.toml` that pins the toolchain with clippy (`channel = "<version>"`, `components = ["clippy"]`) and `cargo install --locked clippy-sarif@<version>` on every machine and runner that runs the gate (no file of the repository pins clippy-sarif)',
    };
    expect(lintPresetAt(row, ["Cargo.toml", "src"])).toEqual({
      steps: [step],
      configs: row.configs,
    });
    expect(lintPresetAt(row, ["Cargo.lock", "Cargo.toml"])).toEqual({
      steps: [{ ...step, run: run("cargo clippy --locked") }],
      configs: row.configs,
    });
    // a row without `instead` is the same at every root
    expect(lintPresetAt(LINT_PRESET_ROWS.uv, ["Cargo.lock"])).toEqual(LINT_PRESET_ROWS.uv);
  });

  it("writes a clippy config with the thresholds clippy has, and no other setting", () => {
    const [config] = LINT_PRESET_ROWS.cargo.configs;
    expect(config?.path).toBe(".aletha/ratchet/clippy.toml");
    const settings = (config?.text ?? "").split("\n").filter((line) => !line.startsWith("#"));
    expect(settings).toEqual([
      "cognitive-complexity-threshold = 10",
      "too-many-arguments-threshold = 4",
      "too-many-lines-threshold = 60",
      // clippy counts the function's body: 4 lets a free function nest three blocks, as max-depth 3
      "excessive-nesting-threshold = 4",
      "",
    ]);
  });

  it("gives maven the checkstyle step, exec only, using the wrapper when present", () => {
    const row = LINT_PRESET_ROWS.maven;
    const args = [
      "-B -q -T1 org.codehaus.mojo:build-helper-maven-plugin:3.9.0:add-source",
      "'-Dsources=${project.build.testSourceDirectory}'",
      "-Dorg.slf4j.simpleLogger.log.org.apache.maven.plugin.internal.DefaultMavenPluginManager=debug",
      "org.apache.maven.plugins:maven-checkstyle-plugin:3.6.0:check",
      "'-Dcheckstyle.config.location=${maven.multiModuleProjectDirectory}/.aletha/ratchet/checkstyle.xml'",
      "'-Dcheckstyle.includes=**/*.java'",
      "-Dcheckstyle.output.format=sarif -Dcheckstyle.failOnViolation=false",
      "-Dcheckstyle.consoleOutput=false -Dcheckstyle.console=false",
      "-Dcheckstyle.includeResources=false -Dcheckstyle.includeTestResources=false",
      "'-Dcheckstyle.output.file=${maven.multiModuleProjectDirectory}/{reports}checkstyle-${project.groupId}@${project.artifactId}@${project.version}.sarif'",
    ].join(" ");
    for (const [entries, command] of [
      [["pom.xml", "mvnw.cmd"], "mvn"],
      [["pom.xml", "mvnw"], "./mvnw"],
    ] as const) {
      const { steps } = lintPresetAt(row, entries);
      expect(steps[0]?.run.startsWith(`cd -P . && trace=$(${command} ${args}) || `)).toBe(true);
      const admission = [".aletha/gate.json", "pom.xml"];
      expect(steps[0]).toMatchObject({ id: "checkstyle", phase: "exec", admission });
      const { check, checkExec } = ratchetCommands({ cli: "npx aletha", sarifSteps: steps });
      expect(check).toBeUndefined();
      expect(checkExec).toContain("--sarif .aletha/.cache/ratchet-checkstyle/*.sarif ");
      expect(checkExec?.split(" --admit-new-rules-if-changed ")[1]).toBe(
        ".aletha/ratchet .aletha/gate.json pom.xml",
      );
    }
  });

  it("gives gradle the checkstyle step through an init script", () => {
    const row = LINT_PRESET_ROWS.gradle;
    for (const [entries, command] of [
      [["build.gradle", "gradlew.bat"], "gradle"],
      [["build.gradle.kts", "gradlew"], "./gradlew"],
    ] as const) {
      const { steps, configs } = lintPresetAt(row, entries);
      const start = [
        `cd -P . && ${command} -q --no-configuration-cache --no-configure-on-demand`,
        "--init-script .aletha/ratchet/checkstyle.init.gradle",
        "-Daletha.reports={reports} :alethaCheckstyle && awk ",
      ].join(" ");
      expect(steps[0]?.run.slice(0, start.length)).toBe(start);
      const admission = [".aletha/gate.json"];
      expect(steps[0]).toMatchObject({ id: "checkstyle", phase: "exec", admission });
      const { check, checkExec } = ratchetCommands({ cli: "npx aletha", sarifSteps: steps });
      expect(check).toBeUndefined();
      // the versions are pinned in the scripts, below .aletha/ratchet
      expect(checkExec?.split(" --admit-new-rules-if-changed ")[1]).toBe(
        ".aletha/ratchet .aletha/gate.json",
      );
      expect(configs[0]).toBe(LINT_PRESET_ROWS.maven.configs[0]);
    }
    const script = row.configs.find(({ path }) => path.endsWith("/checkstyle.init.gradle"));
    expect(script?.text).toContain("'com.puppycrawl.tools:checkstyle:12.3.1'");
    // every source set of every project, whatever the build excludes; findings pass on
    expect(script?.text).toContain("sourceSets.collect { it.allJava }");
    expect(script?.text).toContain("task.excludes = []");
    expect(script?.text).toContain("task.ignoreFailures = true");
  });

  it("gives maven and gradle the spotbugs step", () => {
    const expected = {
      maven:
        "'-Dsources=${project.build.sourceDirectory}' com.github.spotbugs:spotbugs-maven-plugin:4.10.5.0:spotbugs ",
      gradle: "--init-script .aletha/ratchet/spotbugs.init.gradle ",
    };
    for (const tool of ["maven", "gradle"] as const) {
      const { steps } = lintPresetAt(LINT_PRESET_ROWS[tool], []);
      expect(steps.map(({ id, phase }) => [id, phase])).toEqual([
        ["checkstyle", "exec"],
        ["spotbugs", "exec"],
      ]);
      expect(steps[1]?.run).toContain(expected[tool]);
      expect(steps[1]?.admission).toEqual(steps[0]?.admission);
      const wrapped = lintPresetAt(LINT_PRESET_ROWS[tool], ["mvnw", "gradlew"]).steps[1]?.run;
      expect(wrapped).toMatch(tool === "maven" ? /\$\(\.\/mvnw / : /&& \.\/gradlew /);
    }
    const script = LINT_PRESET_ROWS.gradle.configs.find(({ path }) => path.includes("spotbugs"));
    // a cached report names the files of the checkout that wrote it
    for (const { path, text } of LINT_PRESET_ROWS.gradle.configs.slice(1))
      expect(text, path).toContain("task.outputs.doNotCacheIf(");
    expect(script?.text).toContain("'com.github.spotbugs.snom:spotbugs-gradle-plugin:6.5.15'");
    expect(script?.text).toContain("'com.github.spotbugs:spotbugs:4.10.5'");
  });

  it("plans checkstyle once for maven and gradle", () => {
    // the detection lists by name, the table has Maven first
    const both = lintPresetsAt(["gradle", "maven"], ["gradlew", "mvnw"]);
    expect(both).toEqual([lintPresetAt(LINT_PRESET_ROWS.maven, ["mvnw"])]);
    const steps = lintPresetsAt(["cargo", "gradle", "maven"], []).flatMap((one) => one.steps);
    expect(steps.map(({ id }) => id)).toEqual(["clippy", "checkstyle", "spotbugs"]);
    expect(ratchetCommands({ cli: "npx aletha", sarifSteps: steps }).checkExec).toBeDefined();
  });

  it("writes a checkstyle config with the thresholds and no unrelated checks", () => {
    const [config] = LINT_PRESET_ROWS.maven.configs;
    expect(config?.path).toBe(".aletha/ratchet/checkstyle.xml");
    // All three depth checks count enclosing statements, not the statement itself.
    expect(config?.text.match(/<(?:module|property) [^>]+>/g)).toEqual([
      '<module name="Checker">',
      '<module name="FileLength">',
      '<property name="max" value="400"/>',
      '<module name="TreeWalker">',
      '<module name="CyclomaticComplexity">',
      '<property name="max" value="10"/>',
      '<module name="NestedIfDepth">',
      '<property name="max" value="2"/>',
      '<module name="NestedForDepth">',
      '<property name="max" value="2"/>',
      '<module name="NestedTryDepth">',
      '<property name="max" value="2"/>',
      '<module name="ParameterNumber">',
      '<property name="max" value="4"/>',
      '<module name="MethodLength">',
      '<property name="max" value="60"/>',
      '<property name="countEmpty" value="false"/>',
    ]);
  });

  it("gives composer the phpmd step: the whole root from the ruleset's folder, suppressions reported, phase exec", () => {
    const excludes = [
      // dependencies at any depth; Composer's vendor/ and the build output at the root only
      "node_modules/*",
      ...["vendor", "dist", "build", "out", ".next", ".angular", ".nuxt", ".output", ".vinxi"].map(
        (folder) => `$root/${folder}/*`,
      ),
      "$root/coverage/*",
      "$root/.aletha/*",
    ].map((pattern) => `--exclude "${pattern}"`);
    const run = [
      // PDepend skips every file below a folder named like a VCS folder: refuse such a root
      `root=$(pwd -P) && if printf '%s' "$root" | grep -Eiq '/(\\.git|\\.svn|cvs|\\.bzr|\\.hg|sccs)'; then`,
      'echo "phpmd would skip every file: a folder of $root starts with .git, .svn, CVS, .bzr, .hg or SCCS" >&2;',
      "exit 1; fi",
      // what Symfony writes into its app, decided at each run
      `&& set -- && if node -e 'process.exit("symfony/framework-bundle" in require("./composer.json").require ? 0 : 1)' 2> /dev/null;`,
      'then set -- --exclude "$root/var/*" --exclude "$root/config/reference.php"; fi',
      // the protected folder as working directory: no pdepend.yml of the root is read
      '&& cd .aletha/ratchet && { GITHUB_ACTIONS=false "$root/vendor/bin/phpmd" analyze',
      "--ruleset phpmd.yml --strict --quiet --ignore-violations-on-exit",
      ...excludes,
      '"$@"',
      '--reportfile-sarif "$root/{reports}phpmd.sarif" --reportfile-text "$root/{reports}phpmd.txt" "$root"',
      // a parse error exits 3: its line of the text report goes to stderr, the exit stays
      `|| { status=$?; awk 'index($0, "\\t-\\t")' "$root/{reports}phpmd.txt" >&2; exit "$status"; }; }`,
    ].join(" ");
    const { steps } = LINT_PRESET_ROWS.composer;
    expect(steps).toEqual([
      {
        id: "phpmd",
        run,
        phase: "exec",
        admission: ["composer.json", "composer.lock"],
        install: "`composer require --dev phpmd/phpmd:^3` (pinned in `composer.lock`)",
      },
    ]);
    const { check, checkExec } = ratchetCommands({ cli: "npx aletha", sarifSteps: steps });
    expect(check).toBeUndefined();
    expect(checkExec?.split(" --admit-new-rules-if-changed ")[1]).toBe(
      ".aletha/ratchet composer.json composer.lock",
    );
  });

  it("gives composer the psalm step when the root has a psalm config: after phpmd, phase exec", () => {
    const row = LINT_PRESET_ROWS.composer;
    const psalm = {
      id: "psalm",
      run: [
        // the repository's own config; no baseline file, no cache; infos stay out of the log
        "{ vendor/bin/psalm --no-progress --no-cache --ignore-baseline --report-show-info=false",
        // one line per issue type, also on GitHub Actions; exit 2 (errors found) passes on
        '--output-format=count --report={reports}psalm.sarif || [ "$?" -eq 2 ]; }',
      ].join(" "),
      phase: "exec",
      admission: ["composer.json", "composer.lock", "psalm.xml", "psalm.xml.dist"],
      install: "`composer require --dev vimeo/psalm` (pinned in `composer.lock`)",
    };
    for (const config of ["psalm.xml", "psalm.xml.dist"]) {
      expect(lintPresetAt(row, ["composer.json", "composer.lock", config, "src"])).toEqual({
        steps: [...row.steps, psalm],
        configs: row.configs,
      });
    }
    // both run in the ratchet-exec row, phpmd first; a new psalm.xml admits new rules
    const { steps } = lintPresetAt(row, ["composer.json", "psalm.xml.dist"]);
    const { check, checkExec } = ratchetCommands({ cli: "npx aletha", sarifSteps: steps });
    expect(check).toBeUndefined();
    expect(checkExec).toContain(
      ' && rm -rf .aletha/.cache/ratchet-psalm && mkdir -p .aletha/.cache/ratchet-psalm && ( { vendor/bin/psalm --no-progress --no-cache --ignore-baseline --report-show-info=false --output-format=count --report=.aletha/.cache/ratchet-psalm/psalm.sarif || [ "$?" -eq 2 ]; } ) && npx aletha ratchet check --sarif .aletha/.cache/ratchet-phpmd/*.sarif .aletha/.cache/ratchet-psalm/*.sarif ',
    );
    expect(checkExec?.split(" --admit-new-rules-if-changed ")[1]).toBe(
      ".aletha/ratchet composer.json composer.lock psalm.xml psalm.xml.dist",
    );
  });

  it("gives composer no psalm step without a psalm config", () => {
    const row = LINT_PRESET_ROWS.composer;
    // a Psalm baseline or PHPStan's config is not Psalm's config
    const entries = ["composer.json", "composer.lock", "psalm-baseline.xml", "phpstan.neon", "src"];
    expect(lintPresetAt(row, entries)).toEqual({ steps: row.steps, configs: row.configs });
    // no other row has a further step
    const others = Object.entries(LINT_PRESET_ROWS).filter(([tool]) => tool !== "composer");
    expect(others.map(([, other]) => other.also)).toEqual(others.map(() => undefined));
  });

  it("writes a phpmd ruleset with the thresholds PHPMD has, each the largest value that passes", () => {
    const [config] = LINT_PRESET_ROWS.composer.configs;
    expect(config?.path).toBe(".aletha/ratchet/phpmd.yml");
    const settings = (config?.text ?? "").split("\n").filter((line) => !line.startsWith("#"));
    expect(settings).toEqual([
      "rules:",
      // PHPMD 3 reports a value above maximum
      "  - ref: rulesets/codesize.xml/CyclomaticComplexity",
      "    properties:",
      "      maximum: 10",
      "  - ref: rulesets/codesize.xml/ExcessiveParameterList",
      "    properties:",
      "      maximum: 4",
      // blank and comment lines not counted, as the ESLint ratchet counts them
      "  - ref: rulesets/codesize.xml/ExcessiveMethodLength",
      "    properties:",
      "      maximum: 60",
      "      ignore-whitespace: true",
      "  - ref: rulesets/codesize.xml/ExcessiveClassLength",
      "    properties:",
      "      maximum: 400",
      "      ignore-whitespace: true",
      "",
    ]);
  });
});
