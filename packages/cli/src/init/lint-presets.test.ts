import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { LINT_PRESET_ROWS, lintPresetAt, ratchetCommands } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../testing/index.ts";

/**
 * The logs ruff 0.17.6 wrote with the preset's config for `probe.py` (`base.sarif`) and for
 * `probe-grown.py` in its place (`grown.sarif`), run in `PROBE`, a git repository whose
 * `.gitignore` and `.ignore` each held the line `probe.py`, and which held `package.py` in each
 * folder of `NESTED` and `SKIPPED`, as the step runs it:
 * `ruff check --config .aletha/ratchet/ruff.toml --ignore-noqa --output-format sarif
 * --output-file <log> --exit-zero .`, then laid out by Prettier (the JSON is unchanged). That the
 * logs hold the findings shows `respect-gitignore = false` at work: ruff left the ignored file in.
 * Ruff writes absolute `file:` URIs, so each test moves them from `PROBE` to its own folder, where
 * the ratchet reads them as repository paths.
 */
const FIXTURES = resolve(import.meta.dirname, "../../../../fixtures/sarif/ruff");
const PROBE = "file:///private/tmp/aletha-ruff-probe/";
const BASELINE = "baseline.json";
/** Folders named like build output below the root, which ruff lints, as a tracked package. */
const NESTED = ["src/build", "src/dist", "src/out"];
/** Build output at the root and dependencies at any depth, which ruff skips. */
const SKIPPED = ["build/lib", "dist", "out", "node_modules/pkg", "src/node_modules/pkg"];

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fresh folder holding the probe tree and each log, its URIs moved below the folder. */
function workspace(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-ruff-preset-")));
  temps.push(dir);
  copyFileSync(join(FIXTURES, "probe.py"), join(dir, "probe.py"));
  for (const folder of [...NESTED, ...SKIPPED]) {
    mkdirSync(join(dir, folder), { recursive: true });
    copyFileSync(join(FIXTURES, "package.py"), join(dir, folder, "package.py"));
  }
  for (const log of ["base.sarif", "grown.sarif"]) {
    const text = readFileSync(join(FIXTURES, log), "utf8");
    expect(text).toContain(PROBE);
    writeFileSync(join(dir, log), text.replaceAll(PROBE, `${pathToFileURL(dir).href}/`));
  }
  return dir;
}

function ratchet(cwd: string, ...args: string[]) {
  const result = runCli(["ratchet", ...args, "--baseline", BASELINE], { cwd });
  return { code: result.status, out: result.stdout + result.stderr };
}

describe("the ruff preset in the ratchet", () => {
  it("judges the log ruff writes for the preset: four rules counted in a file .gitignore and .ignore list, one more finding red", () => {
    expect(readFileSync(join(FIXTURES, "ruff.toml"), "utf8")).toBe(
      LINT_PRESET_ROWS.uv?.config.text,
    );
    const dir = workspace();
    expect(ratchet(dir, "update", "--init", "--sarif", "base.sarif").code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, BASELINE), "utf8"))).toMatchObject({
      counts: {
        "probe.py": {
          "ruff/complex-structure": 1,
          "ruff/too-many-arguments": 1,
          "ruff/too-many-nested-blocks": 1,
          "ruff/too-many-statements": 1,
        },
      },
    });
    expect(ratchet(dir, "check", "--sarif", "base.sarif").code).toBe(0);
    // probe-grown.py adds a function with five parameters under `# noqa: PLR0913`.
    const grown = ratchet(dir, "check", "--sarif", "grown.sarif");
    expect(grown.code).toBe(1);
    expect(grown.out).toContain("probe.py: ruff/too-many-arguments 2 > 1 allowed\n");
    expect(grown.out).toContain(
      "  probe.py:106:5 Too many arguments in function definition (5 > 4)\n",
    );
  });

  it("counts a ruff finding in a package named build below the root, none in the root's build output or in node_modules", () => {
    const dir = workspace();
    expect(ratchet(dir, "update", "--init", "--sarif", "base.sarif").code).toBe(0);
    const { counts } = JSON.parse(readFileSync(join(dir, BASELINE), "utf8")) as {
      counts: Record<string, Record<string, number>>;
    };
    expect(Object.keys(counts).sort()).toEqual([
      "probe.py",
      ...NESTED.map((folder) => `${folder}/package.py`),
    ]);
    for (const folder of NESTED) {
      expect(counts[`${folder}/package.py`]).toEqual({ "ruff/too-many-arguments": 1 });
    }
  });
});

/**
 * The logs golangci-lint v2.15.0 (Go 1.27.5) wrote with the preset's config for `probe.go`
 * (`base.sarif`) and for `probe-grown.go` in its place (`grown.sarif`), in a module whose `go.mod`
 * pinned it with `go get -tool`, as the step runs it (`LINT_PRESET_ROWS.go.step.run`, the log in
 * place of `{reports}golangci-lint.sarif`), then laid out by Prettier (the JSON is unchanged).
 * golangci-lint names the linter as `ruleId` and writes paths relative to the root
 * (`relative-path-mode: wd`), also for the absolute package folders the step passes it.
 */
const GOLANGCI = resolve(import.meta.dirname, "../../../../fixtures/sarif/golangci-lint");

describe("the golangci-lint preset in the ratchet", () => {
  it("judges the log golangci-lint writes for the preset: one count per linter, a new //nolint red", () => {
    expect(readFileSync(join(GOLANGCI, ".golangci.yml"), "utf8")).toBe(
      LINT_PRESET_ROWS.go?.config.text,
    );
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-golangci-preset-")));
    temps.push(dir);
    for (const file of ["probe.go", "base.sarif", "grown.sarif"]) {
      copyFileSync(join(GOLANGCI, file), join(dir, file));
    }
    expect(ratchet(dir, "update", "--init", "--sarif", "base.sarif").code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, BASELINE), "utf8"))).toHaveProperty("counts", {
      "probe.go": {
        // Complex and Long; funlen reports Long on the same line (uniq-by-line: false)
        "golangci-lint/cyclop": 2,
        "golangci-lint/funlen": 1,
        // argument-limit, max-control-nesting and file-length-limit under one id
        "golangci-lint/revive": 3,
        // the //nolint:revive and //revive:disable-next-line comments
        "golangci-lint/godox": 2,
        "golangci-lint/errcheck": 1,
        "golangci-lint/govet": 1,
        "golangci-lint/ineffassign": 1,
        "golangci-lint/staticcheck": 2,
        "golangci-lint/unused": 1,
      },
    });
    expect(ratchet(dir, "check", "--sarif", "base.sarif").code).toBe(0);
    // probe-grown.go adds a function with five parameters under `//nolint:revive` at the end of
    // the file, which hides its argument-limit and the file-length-limit finding: revive drops to
    // 2, and the directive itself is the godox finding that turns the check red.
    const grown = ratchet(dir, "check", "--sarif", "grown.sarif");
    expect(grown.code).toBe(1);
    expect(grown.out).toContain("probe.go: golangci-lint/godox 3 > 2 allowed\n");
    expect(grown.out).toContain(
      '  probe.go:612:2 Line contains nolint//nolint/revive:disable/Code generated/// Code generated: "nolint:revive"\n',
    );
  });
});

/**
 * Maven 3.9.16, JDK 21, build-helper 3.9.0, Checkstyle plugin 3.6.0 (9.3).
 * configuration.txt is Maven's stdout filtered to the project, configLocation, outputFile,
 * source selection and skip flags of its two goals, in the order emitted by the plugin manager.
 * The preset ran on the fixture's reactor in CHECKSTYLE_ROOT with checkstyle.xml under
 * .aletha/ratchet/. The logs of the parent and the two `app` modules are parent.sarif,
 * main.sarif and base.sarif. For grown.sarif replace the line `// 83` of Probe.java with
 * `void grown(int a, int b, int c, int d, int e) {}` at the same indentation and rerun.
 */
const CHECKSTYLE = resolve(import.meta.dirname, "../../../../fixtures/sarif/checkstyle");
const CHECKSTYLE_ROOT = "/private/tmp/aletha-828.U78LuN4D/reactor/";

describe("the Maven preset in the ratchet", () => {
  it("judges the log checkstyle writes for the preset: all seven checks, one more test violation red", () => {
    expect(readFileSync(join(CHECKSTYLE, "checkstyle.xml"), "utf8")).toBe(
      LINT_PRESET_ROWS.maven?.config.text,
    );
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-checkstyle-")));
    temps.push(dir);
    const main = "main/src/main/java/Main.java";
    const test = "nested/tests/src/test/java/Probe.java";
    for (const file of [main, "main/src/main/java/Limit.java", test]) {
      mkdirSync(join(dir, file, ".."), { recursive: true });
      copyFileSync(join(CHECKSTYLE, file), join(dir, file));
    }
    for (const log of ["parent.sarif", "main.sarif", "base.sarif", "grown.sarif"]) {
      const text = readFileSync(join(CHECKSTYLE, log), "utf8");
      writeFileSync(join(dir, log), text.replaceAll(CHECKSTYLE_ROOT, `${dir}/`));
    }
    const logs = ["--sarif", "parent.sarif", "main.sarif"];
    expect(ratchet(dir, "update", "--init", ...logs, "base.sarif").code).toBe(0);
    // Limit.java is exactly at each boundary, Probe.java one over each. The two modules
    // have the same artifact id but separate logs, even though only one has main sources.
    expect(JSON.parse(readFileSync(join(dir, BASELINE), "utf8"))).toHaveProperty("counts", {
      [main]: { "Checkstyle/maxParam": 1 },
      [test]: {
        "Checkstyle/cyclomaticComplexity": 1,
        "Checkstyle/nested.if.depth": 1,
        "Checkstyle/nested.for.depth": 1,
        "Checkstyle/nested.try.depth": 1,
        "Checkstyle/maxParam": 1,
        "Checkstyle/maxLen.method": 1,
        "Checkstyle/maxLen.file": 1,
      },
    });
    expect(ratchet(dir, "check", ...logs, "base.sarif").code).toBe(0);
    const grown = ratchet(dir, "check", ...logs, "grown.sarif");
    expect(grown.code).toBe(1);
    expect(grown.out).toContain(`${test}: Checkstyle/maxParam 2 > 1 allowed\n`);
    expect(grown.out).toContain(`  ${test}:83:10 More than 4 parameters (found 5).\n`);
  });

  it("judges the log checkstyle writes for the preset only after a successful reactor run", () => {
    const row = LINT_PRESET_ROWS.maven;
    if (row === undefined) throw new Error("maven has no lint preset");
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-checkstyle-exit-")));
    temps.push(dir);
    // Even if a module wrote a valid log before the wrapper failed, do not judge partial results.
    const reports = ".aletha/.cache/ratchet-checkstyle";
    mkdirSync(join(dir, reports), { recursive: true });
    copyFileSync(join(CHECKSTYLE, "parent.sarif"), join(dir, reports, "stale.sarif"));
    copyFileSync(join(CHECKSTYLE, "parent.sarif"), join(dir, "parent.sarif"));
    writeFileSync(join(dir, "mvnw"), `#!/bin/sh\ncp parent.sarif ${reports}/\nexit 17\n`, {
      mode: 0o755,
    });
    const { steps } = lintPresetAt(row, ["pom.xml", "mvnw"]);
    const { checkExec } = ratchetCommands({ cli: "echo", sarifSteps: steps });
    const failed = spawnSync("sh", ["-c", checkExec ?? ""], { cwd: dir, encoding: "utf8" });
    expect(failed.status).toBe(17);
    expect(failed.stdout).not.toContain("ratchet check");
    expect(existsSync(join(dir, reports, "stale.sarif"))).toBe(false);
    expect(existsSync(join(dir, reports, "parent.sarif"))).toBe(true);
  });

  it("judges the log checkstyle writes for the preset only with every module and the generated config", () => {
    const row = LINT_PRESET_ROWS.maven;
    if (row === undefined) throw new Error("maven has no lint preset");
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha reactor ")));
    temps.push(dir);
    const config = join(dir, row.config.path);
    const trace = readFileSync(join(CHECKSTYLE, "configuration.txt"), "utf8").replaceAll(
      CHECKSTYLE_ROOT,
      `${dir}/`,
    );
    const inventory = join(dir, "configuration.txt");
    writeFileSync(inventory, trace);
    const logs = join(dir, "reactor");
    mkdirSync(logs);
    copyFileSync(join(CHECKSTYLE, "parent.sarif"), join(logs, "checkstyle-example@parent@1.sarif"));
    symlinkSync(".", join(dir, "alias"));
    writeFileSync(
      join(dir, "mvnw"),
      `#!/bin/sh
[ "$PWD" = "$(pwd -P)" ] || exit 8
cp -R reactor/. .aletha/.cache/ratchet-checkstyle/ && cat configuration.txt
`,
      { mode: 0o755 },
    );
    const { steps } = lintPresetAt(row, ["pom.xml", "mvnw"]);
    const { checkExec } = ratchetCommands({ cli: "echo", sarifSteps: steps });
    if (!checkExec) throw new Error("Missing exec ratchet");
    const check = () =>
      spawnSync("sh", ["-c", `cd alias && ${checkExec}`], { cwd: dir, encoding: "utf8" });
    copyFileSync(join(CHECKSTYLE, "main.sarif"), join(logs, "checkstyle-example.main@app@1.sarif"));
    const partial = check();
    expect(partial.status).not.toBe(0);
    expect(partial.stderr).toContain("missing report for example.tests@app@1");
    expect(partial.stdout).not.toContain("ratchet check");
    copyFileSync(
      join(CHECKSTYLE, "base.sarif"),
      join(logs, "checkstyle-example.tests@app@1.sarif"),
    );
    expect(check().stdout).toContain("ratchet check");
    writeFileSync(inventory, trace.replace(config, "google_checks.xml"));
    const conflict = check();
    expect(conflict.status).not.toBe(0);
    expect(conflict.stderr).toContain("conflicting configLocation");
    expect(conflict.stdout).not.toContain("ratchet check");
    writeFileSync(inventory, trace.replace("skip = false", "skip = true"));
    expect(check().stderr).toContain("skipped goal");
    for (const selection of ["sourceDirectories = [src/main/java]", "excludes = **/Probe.java"]) {
      writeFileSync(inventory, `${trace}[DEBUG]   (f) ${selection}\n`);
      expect(check().stderr).toContain("overridden source selection");
    }
    writeFileSync(inventory, trace.replace("**/*.java", "**/Main.java"));
    expect(check().stderr).toContain("restricted includes");
    writeFileSync(inventory, "");
    expect(check().stderr).toContain("incomplete reactor");
    writeFileSync(inventory, trace);
    copyFileSync(join(CHECKSTYLE, "parent.sarif"), join(logs, "unexpected.sarif"));
    expect(check().stderr).toContain("incomplete reactor");
  });
});

/**
 * The logs clippy-sarif 0.8.0 wrote of clippy 0.1.96 (Rust 1.96.1) with the preset's config for
 * `probe.rs` (`base.sarif`) and for `probe-grown.rs` in its place (`grown.sarif`), each as
 * `src/lib.rs` of a crate `probe` (edition 2024) without dependencies, as the step runs it
 * (`LINT_PRESET_ROWS.cargo.step.run`, the logs in place of `{reports}`), then laid out by Prettier
 * (the JSON is unchanged). `--all-targets` checks the library twice, as itself and as its test
 * harness, so each finding is in the log twice.
 */
const CLIPPY = resolve(import.meta.dirname, "../../../../fixtures/sarif/clippy");

describe("the clippy preset in the ratchet", () => {
  it("judges the log clippy-sarif writes for the preset: one count per lint, an #[allow]ed one red", () => {
    expect(readFileSync(join(CLIPPY, "clippy.toml"), "utf8")).toBe(
      LINT_PRESET_ROWS.cargo?.config.text,
    );
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-clippy-preset-")));
    temps.push(dir);
    mkdirSync(join(dir, "src"));
    copyFileSync(join(CLIPPY, "probe.rs"), join(dir, "src/lib.rs"));
    for (const file of ["base.sarif", "grown.sarif"]) {
      copyFileSync(join(CLIPPY, file), join(dir, file));
    }
    expect(ratchet(dir, "update", "--init", "--sarif", "base.sarif").code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, BASELINE), "utf8"))).toHaveProperty("counts", {
      "src/lib.rs": {
        // the four thresholds; too_many_lines under #[allow(clippy::too_many_lines)]
        "clippy/clippy::cognitive_complexity": 2,
        "clippy/clippy::excessive_nesting": 2,
        "clippy/clippy::too_many_arguments": 2,
        "clippy/clippy::too_many_lines": 2,
        // a lint clippy denies by default, capped at a warning
        "clippy/clippy::while_immutable_condition": 2,
        // rustc's own warning
        "clippy/unused_variables": 2,
      },
    });
    expect(ratchet(dir, "check", "--sarif", "base.sarif").code).toBe(0);
    // probe-grown.rs adds a function with five parameters under
    // #[allow(clippy::too_many_arguments)], which --force-warn overrides.
    const grown = ratchet(dir, "check", "--sarif", "grown.sarif");
    expect(grown.code).toBe(1);
    expect(grown.out).toContain("src/lib.rs: clippy/clippy::too_many_arguments 4 > 2 allowed\n");
    expect(grown.out).toContain("  src/lib.rs:128:1 this function has too many arguments (5/4)\n");
  });

  it("keeps cargo's exit when clippy fails to compile: the ratchet-exec row ends red before any log", () => {
    const step = LINT_PRESET_ROWS.cargo?.step;
    if (step === undefined) throw new Error("cargo has no lint preset");
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-clippy-exit-")));
    temps.push(dir);
    mkdirSync(join(dir, "bin"));
    // a cargo that prints its messages and exits with `$CARGO_EXIT`; a clippy-sarif that
    // converts whatever it gets into a valid empty log
    const fake = {
      cargo: 'echo "{\\"reason\\":\\"build-finished\\",\\"success\\":false}"; exit "$CARGO_EXIT"',
      "clippy-sarif": `touch converted; printf '{"version":"2.1.0","runs":[]}' > "$4"`,
    };
    for (const [name, body] of Object.entries(fake)) {
      writeFileSync(join(dir, "bin", name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    }
    // `echo` for the CLI: the row's `ratchet check` prints the globs it got
    const { checkExec } = ratchetCommands({ cli: "echo", sarifSteps: [step] });
    const row = (exit: number) =>
      spawnSync("sh", ["-c", checkExec ?? ""], {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...process.env,
          CARGO_EXIT: String(exit),
          PATH: `${join(dir, "bin")}${delimiter}${process.env.PATH ?? ""}`,
        },
      });
    const failed = row(101);
    expect(failed.status).toBe(101);
    expect(failed.stdout).not.toContain("ratchet check");
    expect(existsSync(join(dir, "converted"))).toBe(false);
    expect(existsSync(join(dir, ".aletha/.cache/ratchet-clippy/clippy.sarif"))).toBe(false);
    const compiled = row(0);
    expect(compiled.status).toBe(0);
    expect(compiled.stdout).toContain(
      "ratchet check --sarif .aletha/.cache/ratchet-clippy/clippy.sarif",
    );
    expect(existsSync(join(dir, "converted"))).toBe(true);
  });
});

/**
 * The logs PHPMD 3.0.0 (PHP 8.5.13, Docker image `composer:2`) wrote with the preset's ruleset for
 * `probe.php` (`base.sarif`) and for `probe-grown.php` in its place (`grown.sarif`), as the step
 * runs them (`LINT_PRESET_ROWS.composer.step.run`, the reports in place of `{reports}`), in
 * `PHPMD_PROBE`, a Composer root with PHPMD in `vendor/`, a `phpmd.xml.dist` that raised
 * `ExcessiveParameterList` to 10 and `package.php` in each folder of `PHPMD_NESTED` and of
 * `build`, `dist`, `out`, `.aletha`, `node_modules/pkg` and `src/node_modules/pkg`; then laid out
 * by Prettier (the JSON is unchanged). PHPMD writes absolute `file:` URIs, each slash escaped as
 * `\/`, which the test moves.
 */
const PHPMD = resolve(import.meta.dirname, "../../../../fixtures/sarif/phpmd");
const PHPMD_PROBE = String.raw`file:\/\/\/tmp\/aletha-phpmd-probe\/`;
/** Folders named like build output or Composer's `vendor/` below the root, which PHPMD lints. */
const PHPMD_NESTED = ["src/build", "src/dist", "src/out", "src/vendor"];

describe("the phpmd preset in the ratchet", () => {
  it("judges the log phpmd writes for the preset: one count per rule, a suppressed finding red", () => {
    expect(readFileSync(join(PHPMD, "phpmd.yml"), "utf8")).toBe(
      LINT_PRESET_ROWS.composer?.config.text,
    );
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-phpmd-preset-")));
    temps.push(dir);
    copyFileSync(join(PHPMD, "probe.php"), join(dir, "probe.php"));
    for (const folder of PHPMD_NESTED) {
      mkdirSync(join(dir, folder), { recursive: true });
      copyFileSync(join(PHPMD, "package.php"), join(dir, folder, "package.php"));
    }
    for (const log of ["base.sarif", "grown.sarif"]) {
      const text = readFileSync(join(PHPMD, log), "utf8");
      expect(text).toContain(PHPMD_PROBE);
      writeFileSync(join(dir, log), text.replaceAll(PHPMD_PROBE, `${pathToFileURL(dir).href}/`));
    }
    expect(ratchet(dir, "update", "--init", "--sarif", "base.sarif").code).toBe(0);
    const parameters = { "PHPMD/CodeSizeRules/ExcessiveParameterList": 1 };
    expect(JSON.parse(readFileSync(join(dir, BASELINE), "utf8"))).toHaveProperty("counts", {
      // the four thresholds, each one over: ExcessiveParameterList under #[SuppressWarnings] and
      // ExcessiveMethodLength under @SuppressWarnings(PHPMD), which --strict reports
      "probe.php": {
        "PHPMD/CodeSizeRules/CyclomaticComplexity": 1,
        "PHPMD/CodeSizeRules/ExcessiveClassLength": 1,
        "PHPMD/CodeSizeRules/ExcessiveMethodLength": 1,
        ...parameters,
      },
      // build output and vendor/ are skipped at the root only
      ...Object.fromEntries(PHPMD_NESTED.map((folder) => [`${folder}/package.php`, parameters])),
    });
    expect(ratchet(dir, "check", "--sarif", "base.sarif").code).toBe(0);
    // probe-grown.php adds a function with five parameters under
    // #[SuppressWarnings(ExcessiveParameterList::class)], which --strict reports.
    const grown = ratchet(dir, "check", "--sarif", "grown.sarif");
    expect(grown.code).toBe(1);
    expect(grown.out).toContain(
      "probe.php: PHPMD/CodeSizeRules/ExcessiveParameterList 2 > 1 allowed\n",
    );
    expect(grown.out).toContain(
      "  probe.php:641 The function grown has 5 parameters. Consider reducing the number of parameters to 4 or less.\n",
    );
  });

  it("keeps phpmd's exit when a file does not parse, with its error, and refuses a root PDepend skips", () => {
    const step = LINT_PRESET_ROWS.composer?.step;
    if (step === undefined) throw new Error("composer has no lint preset");
    const base = realpathSync(mkdtempSync(join(tmpdir(), "aletha-phpmd-exit-")));
    temps.push(base);
    // a phpmd that writes a text report with a violation, a parse error and its trace, and an
    // empty log, notes its working directory and exits with `$PHPMD_EXIT`
    const fake = [
      "#!/bin/sh",
      'while [ "$#" -gt 0 ]; do case "$1" in --reportfile-text) text=$2;; --reportfile-sarif) sarif=$2;; esac; shift; done',
      `printf '/r/a.php:3\\tExcessiveParameterList\\tThe function a has 5 parameters.\\n\\t-\\tUnexpected token: {, line: 2, col: 12, file: /r/bad.php.\\n#0 /r/vendor/trace.php(1)\\n' > "$text"`,
      `printf '{"version":"2.1.0","runs":[]}' > "$sarif"`,
      'pwd > "$sarif.cwd"',
      'exit "$PHPMD_EXIT"',
    ].join("\n");
    const root = (folder: string) => {
      const dir = join(base, folder);
      mkdirSync(join(dir, "vendor/bin"), { recursive: true });
      mkdirSync(join(dir, ".aletha/ratchet"), { recursive: true });
      writeFileSync(join(dir, "vendor/bin/phpmd"), `${fake}\n`, { mode: 0o755 });
      return dir;
    };
    // `echo` for the CLI: the row's `ratchet check` prints the globs it got
    const { checkExec } = ratchetCommands({ cli: "echo", sarifSteps: [step] });
    const row = (cwd: string, exit: number) =>
      spawnSync("sh", ["-c", checkExec ?? ""], {
        cwd,
        encoding: "utf8",
        env: { ...process.env, PHPMD_EXIT: String(exit) },
      });
    const dir = root("app");
    const log = join(dir, ".aletha/.cache/ratchet-phpmd/phpmd.sarif");
    const failed = row(dir, 3);
    expect(failed.status).toBe(3);
    expect(failed.stderr).toBe("\t-\tUnexpected token: {, line: 2, col: 12, file: /r/bad.php.\n");
    expect(failed.stdout).not.toContain("ratchet check");
    const passed = row(dir, 0);
    expect(passed.status).toBe(0);
    expect(passed.stdout).toContain(
      "ratchet check --sarif .aletha/.cache/ratchet-phpmd/phpmd.sarif",
    );
    // run from the ruleset's folder, where no pdepend.yml of the root is read
    expect(readFileSync(`${log}.cwd`, "utf8")).toBe(`${join(dir, ".aletha/ratchet")}\n`);
    // below a folder whose name starts with CVS, PDepend would analyse no file
    const skipped = root("CvsHome/app");
    const refused = row(skipped, 0);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toBe(
      `phpmd would skip every file: a folder of ${skipped} starts with .git, .svn, CVS, .bzr, .hg or SCCS\n`,
    );
    expect(existsSync(join(skipped, ".aletha/.cache/ratchet-phpmd/phpmd.sarif"))).toBe(false);
  });
});

/**
 * The logs Psalm 7.34.0 (PHP 8.5.13, Docker image `composer:2`, `GITHUB_ACTIONS=true`) wrote for
 * `probe.php` (`base.sarif`) and for `probe-grown.php` in its place (`grown.sarif`), as the step
 * runs it (`LINT_PRESET_ROWS.composer.also.step.run`, the log in place of `{reports}`), in a
 * Composer root with Psalm in `vendor/`, the fixture's `psalm.xml` and its `psalm-baseline.xml`,
 * which Psalm's `--set-baseline` wrote for `probe.php`; then laid out by Prettier (the JSON is
 * unchanged). Psalm writes URIs relative to the root.
 */
const PSALM = resolve(import.meta.dirname, "../../../../fixtures/sarif/psalm");

describe("the psalm step in the ratchet", () => {
  it("judges the log psalm writes: one count per issue type despite the baseline file, one more type error red", () => {
    const baselined = readFileSync(join(PSALM, "psalm-baseline.xml"), "utf8");
    for (const issue of ["InvalidArgument", "InvalidReturnType", "UndefinedFunction"]) {
      expect(baselined).toContain(`<${issue}>`);
    }
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-psalm-step-")));
    temps.push(dir);
    for (const file of ["probe.php", "base.sarif", "grown.sarif"]) {
      copyFileSync(join(PSALM, file), join(dir, file));
    }
    expect(ratchet(dir, "update", "--init", "--sarif", "base.sarif").code).toBe(0);
    // --ignore-baseline: the errors psalm-baseline.xml lists are counted; the MissingReturnType
    // the config makes an info is not (--report-show-info=false), nor the InvalidReturnStatement
    // under @psalm-suppress, which Aletha's own rules count as a comment (php/no-comments)
    expect(JSON.parse(readFileSync(join(dir, BASELINE), "utf8"))).toHaveProperty("counts", {
      "probe.php": {
        "Psalm/InvalidArgument": 1,
        "Psalm/InvalidReturnType": 1,
        "Psalm/UndefinedFunction": 1,
      },
    });
    expect(ratchet(dir, "check", "--sarif", "base.sarif").code).toBe(0);
    // probe-grown.php adds a function that passes false for a string
    const grown = ratchet(dir, "check", "--sarif", "grown.sarif");
    expect(grown.code).toBe(1);
    expect(grown.out).toContain("probe.php: Psalm/InvalidArgument 2 > 1 allowed\n");
    expect(grown.out).toContain(
      "  probe.php:33:19 Argument 1 of length cannot be false, false value provided to parameter with type string\n",
    );
  });

  it("passes psalm's exit 2 on to the ratchet, and keeps any other exit red", () => {
    const step = LINT_PRESET_ROWS.composer?.also?.step;
    if (step === undefined) throw new Error("composer has no psalm step");
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-psalm-exit-")));
    temps.push(dir);
    mkdirSync(join(dir, "vendor/bin"), { recursive: true });
    // a psalm that writes an empty log where --report names and exits with `$PSALM_EXIT`
    const fake = [
      "#!/bin/sh",
      'for arg in "$@"; do case "$arg" in --report=*) report=${arg#--report=};; esac; done',
      `printf '{"version":"2.1.0","runs":[]}' > "$report"`,
      'exit "$PSALM_EXIT"',
    ].join("\n");
    writeFileSync(join(dir, "vendor/bin/psalm"), `${fake}\n`, { mode: 0o755 });
    // `echo` for the CLI: the row's `ratchet check` prints the globs it got
    const { checkExec } = ratchetCommands({ cli: "echo", sarifSteps: [step] });
    const row = (exit: number) =>
      spawnSync("sh", ["-c", checkExec ?? ""], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, PSALM_EXIT: String(exit) },
      });
    // 0: no error; 2: errors found, which the ratchet judges
    for (const exit of [0, 2]) {
      const passed = row(exit);
      expect(passed.status).toBe(0);
      expect(passed.stdout).toContain(
        "ratchet check --sarif .aletha/.cache/ratchet-psalm/psalm.sarif",
      );
    }
    // 1: a config Psalm cannot read, 255: a PHP fatal error
    for (const exit of [1, 255]) {
      const failed = row(exit);
      expect(failed.status).toBe(1);
      expect(failed.stdout).not.toContain("ratchet check");
    }
  });
});
