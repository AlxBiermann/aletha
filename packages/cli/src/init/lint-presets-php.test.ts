import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { LINT_PRESET_ROWS, ratchetCommands } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../testing/index.ts";

const BASELINE = "baseline.json";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function ratchet(cwd: string, ...args: string[]) {
  const result = runCli(["ratchet", ...args, "--baseline", BASELINE], { cwd });
  return { code: result.status, out: result.stdout + result.stderr };
}

/**
 * The logs PHPMD 3.0.0 (PHP 8.5.13, Docker image `composer:2`) wrote with the preset's ruleset for
 * `probe.php` (`base.sarif`) and for `probe-grown.php` in its place (`grown.sarif`), as the step
 * runs them (`LINT_PRESET_ROWS.composer.steps[0].run`, the reports in place of `{reports}`), in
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
      LINT_PRESET_ROWS.composer.configs[0]?.text,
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
    const step = LINT_PRESET_ROWS.composer.steps[0];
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

describe("the phpmd step on a Symfony app", () => {
  /** The `--exclude` patterns the step gives a fake phpmd on a root with this `composer.json`. */
  function excludes(composer: string): string[] {
    const step = LINT_PRESET_ROWS.composer.steps[0];
    if (step === undefined) throw new Error("composer has no lint preset");
    const root = realpathSync(mkdtempSync(join(tmpdir(), "aletha phpmd-symfony-")));
    temps.push(root);
    mkdirSync(join(root, "vendor/bin"), { recursive: true });
    mkdirSync(join(root, ".aletha/ratchet"), { recursive: true });
    writeFileSync(join(root, "composer.json"), composer);
    const fake =
      '#!/bin/sh\nwhile [ "$#" -gt 0 ]; do if [ "$1" = --exclude ]; then printf \'%s\\n\' "$2"; fi; shift; done\n';
    writeFileSync(join(root, "vendor/bin/phpmd"), fake, { mode: 0o755 });
    const run = spawnSync("sh", ["-c", step.run], { cwd: root, encoding: "utf8" });
    expect(run).toMatchObject({ status: 0, stderr: "" });
    return run.stdout.trimEnd().replaceAll(root, "<root>").split("\n");
  }
  const generated = ["<root>/var/*", "<root>/config/reference.php"];

  it("excludes var/ and config/reference.php at the root, after the excludes of every root", () => {
    const symfony = excludes('{ "require": { "symfony/framework-bundle": "^8.2" } }');
    expect(symfony.slice(-2)).toEqual(generated);
    expect(symfony).toContain("<root>/vendor/*");
  });

  it.each(["{}", '{ "conflict": { "symfony/framework-bundle": "<5" } }', "no JSON"])(
    "excludes neither with the composer.json %s",
    (composer) => {
      const plain = excludes(composer);
      expect(plain).toContain("<root>/vendor/*");
      for (const pattern of generated) expect(plain).not.toContain(pattern);
    },
  );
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
    const step = LINT_PRESET_ROWS.composer.also?.step;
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
