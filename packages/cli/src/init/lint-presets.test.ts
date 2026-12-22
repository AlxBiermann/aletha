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

/** One step of a Java preset with the wrapper, then a `ratchet check` that only prints its line. */
function stepShell(tool: "maven" | "gradle", id: string): string {
  const { steps } = lintPresetAt(LINT_PRESET_ROWS[tool], ["mvnw", "gradlew"]);
  const sarifSteps = steps.filter((step) => step.id === id);
  return ratchetCommands({ cli: "echo", sarifSteps }).checkExec ?? "";
}

function judge(cwd: string, command: string) {
  return spawnSync("sh", ["-c", command], { cwd, encoding: "utf8" });
}

describe("the ruff preset in the ratchet", () => {
  it("judges the log ruff writes for the preset: four rules counted in a file .gitignore and .ignore list, one more finding red", () => {
    expect(readFileSync(join(FIXTURES, "ruff.toml"), "utf8")).toBe(
      LINT_PRESET_ROWS.uv.configs[0]?.text,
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
 * pinned it with `go get -tool`, as the step runs it (`LINT_PRESET_ROWS.go.steps[0].run`, the log in
 * place of `{reports}golangci-lint.sarif`), then laid out by Prettier (the JSON is unchanged).
 * golangci-lint names the linter as `ruleId` and writes paths relative to the root
 * (`relative-path-mode: wd`), also for the absolute package folders the step passes it.
 */
const GOLANGCI = resolve(import.meta.dirname, "../../../../fixtures/sarif/golangci-lint");

describe("the golangci-lint preset in the ratchet", () => {
  it("judges the log golangci-lint writes for the preset: one count per linter, a new //nolint red", () => {
    expect(readFileSync(join(GOLANGCI, ".golangci.yml"), "utf8")).toBe(
      LINT_PRESET_ROWS.go.configs[0]?.text,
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
      LINT_PRESET_ROWS.maven.configs[0]?.text,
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
    const failed = judge(dir, stepShell("maven", "checkstyle"));
    expect(failed.status).toBe(17);
    expect(failed.stdout).not.toContain("ratchet check");
    expect(existsSync(join(dir, reports, "stale.sarif"))).toBe(false);
    expect(existsSync(join(dir, reports, "parent.sarif"))).toBe(true);
  });

  it("judges the log checkstyle writes for the preset only with every module and the generated config", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha reactor ")));
    temps.push(dir);
    const config = join(dir, ".aletha/ratchet/checkstyle.xml");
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
    const check = () => judge(dir, `cd alias && ${stepShell("maven", "checkstyle")}`);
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
 * Gradle 9.9.4, JDK 21, Checkstyle 12.3.1: the logs and `projects.tsv` that the preset's init
 * script wrote in `GRADLE_ROOT` for the sources of `CHECKSTYLE`, the projects `main` and
 * `nested:tests` and one without Java sources (`resources`); `grown.sarif` as there.
 */
const CHECKSTYLE_GRADLE = resolve(CHECKSTYLE, "../checkstyle-gradle");
const GRADLE_ROOT = "/private/tmp/aletha-1198/checkstyle/";
/**
 * SpotBugs 4.10.5 through both plugins (Gradle's 6.5.15, Maven's 4.10.5.0 on Maven 3.9.16) in
 * `SPOTBUGS_ROOT`. Both wrote the same logs. `configuration.txt` is Maven's stdout with the events
 * of the compile, add-source and SpotBugs goals, without those of the session and the plugin's
 * artifacts; `grown.sarif` is app.sarif after a second `text.trim();` method in `app`. `tests` has
 * only a `package-info.java`, so no main class.
 */
const SPOTBUGS = resolve(CHECKSTYLE, "../spotbugs");
const SPOTBUGS_ROOT = "/private/tmp/aletha-1198/sb/";

/** A folder with copies of `files` of the fixture `from`, its logs moved from `root`. */
function reactor(from: string, root: string, files: readonly string[]): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha java ")));
  temps.push(dir);
  for (const file of files) {
    const text = readFileSync(join(from, file), "utf8").replaceAll(root, `${dir}/`);
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
}

/**
 * Runs the step `id` with a wrapper that puts `logs` (their names in the reports folder, from the
 * files of `dir`) there, prints `printed` and exits `status`.
 */
function wrapped(
  dir: string,
  [tool, id]: readonly ["maven" | "gradle", string],
  run: { logs: Record<string, string>; printed?: string; status?: number },
) {
  const copies = Object.entries(run.logs).map(
    ([name, file]) => `cp ${file} '.aletha/.cache/ratchet-${id}/${name}'\n`,
  );
  const print = run.printed === undefined ? "" : `cat ${run.printed}\n`;
  const script = `#!/bin/sh\n${copies.join("")}${print}exit ${String(run.status ?? 0)}\n`;
  writeFileSync(join(dir, tool === "maven" ? "mvnw" : "gradlew"), script, { mode: 0o755 });
  const { status, stdout, stderr } = judge(dir, stepShell(tool, id));
  return { judged: stdout.includes("ratchet check"), status, stderr };
}

function without(logs: Record<string, string>, name: string): Record<string, string> {
  return Object.fromEntries(Object.entries(logs).filter(([key]) => key !== name));
}

describe("the Gradle preset in the ratchet", () => {
  it("judges the report gradle writes for the checkstyle preset: rule ids by check class, one more red", () => {
    const main = "main/src/main/java/Main.java";
    const test = "nested/tests/src/test/java/Probe.java";
    const dir = reactor(CHECKSTYLE_GRADLE, GRADLE_ROOT, [
      "main.sarif",
      "base.sarif",
      "grown.sarif",
    ]);
    for (const file of [main, test]) {
      mkdirSync(join(dir, file, ".."), { recursive: true });
      copyFileSync(join(CHECKSTYLE, file), join(dir, file));
    }
    const checks = "Checkstyle/com.puppycrawl.tools.checkstyle.checks";
    const logs = ["--sarif", "main.sarif"];
    expect(ratchet(dir, "update", "--init", ...logs, "base.sarif").code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, BASELINE), "utf8"))).toHaveProperty("counts", {
      [main]: { [`${checks}.sizes.ParameterNumberCheck`]: 1 },
      [test]: {
        [`${checks}.metrics.CyclomaticComplexityCheck`]: 1,
        [`${checks}.coding.NestedIfDepthCheck`]: 1,
        [`${checks}.coding.NestedForDepthCheck`]: 1,
        [`${checks}.coding.NestedTryDepthCheck`]: 1,
        [`${checks}.sizes.ParameterNumberCheck`]: 1,
        [`${checks}.sizes.MethodLengthCheck`]: 1,
        [`${checks}.sizes.FileLengthCheck`]: 1,
      },
    });
    expect(ratchet(dir, "check", ...logs, "base.sarif").code).toBe(0);
    const grown = ratchet(dir, "check", ...logs, "grown.sarif");
    expect(grown.code).toBe(1);
    expect(grown.out).toContain(`${test}: ${checks}.sizes.ParameterNumberCheck 2 > 1 allowed\n`);
  });

  it("refuses an incomplete gradle checkstyle run", () => {
    const files = ["main.sarif", "base.sarif", "projects.tsv"];
    const dir = reactor(CHECKSTYLE_GRADLE, GRADLE_ROOT, files);
    const step = ["gradle", "checkstyle"] as const;
    const facts = readFileSync(join(dir, "projects.tsv"), "utf8");
    const logs = {
      "checkstyle-0.sarif": "main.sarif",
      "checkstyle-2.sarif": "base.sarif",
      "projects.tsv": "projects.tsv",
    };
    const judged = (text: string) => {
      writeFileSync(join(dir, "projects.tsv"), text);
      return wrapped(dir, step, { logs });
    };
    expect(judged(facts)).toMatchObject({ judged: true, status: 0 });
    expect(wrapped(dir, step, { logs, status: 17 })).toMatchObject({ judged: false, status: 17 });
    const nested = ":nested:tests:alethaCheckstyleProject";
    const row = `${nested}\tdone\t1\t0`;
    for (const [run, message] of [
      [
        wrapped(dir, step, { logs: without(logs, "checkstyle-2.sarif") }),
        `missing report of ${nested}`,
      ],
      [wrapped(dir, step, { logs: without(logs, "projects.tsv") }), "projects.tsv"],
      [judged(facts.replace(row, `${nested}\tSKIPPED\t1\t0`)), `${nested} did not run (SKIPPED)`],
      [
        judged(facts.replace(row, `${nested}\tNO-SOURCE\t1\t1`)),
        `1 of 1 files left out by ${nested}`,
      ],
      [judged(facts.replace("ratchet/checkstyle.xml", "x.xml")), "changed settings of :main:"],
      [judged(facts.replace("12.3.1", "9.3")), "changed settings of :main:"],
      [judged(facts.replace("ratchet-checkstyle/", "x/")), "redirected report of :main:"],
      [judged(""), "no project with the java plugin has Java sources"],
    ] as const) {
      expect(run.judged, message).toBe(false);
      expect(run.status, message).not.toBe(0);
      expect(run.stderr).toContain(message);
    }
  });
});

describe("the SpotBugs preset in the ratchet", () => {
  const app = "app/src/main/java/example/Bugs.java";
  const lib = "lib/src/main/java/example/Bugs.java";

  it("judges the log spotbugs writes: one count per bug pattern below each module, one more red", () => {
    const sources = [app, lib, "app.sarif", "lib.sarif", "grown.sarif"];
    const dir = reactor(SPOTBUGS, SPOTBUGS_ROOT, sources);
    const logs = ["--sarif", "lib.sarif"];
    expect(ratchet(dir, "update", "--init", ...logs, "app.sarif").code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, BASELINE), "utf8"))).toHaveProperty("counts", {
      [app]: {
        "SpotBugs/EI_EXPOSE_REP": 1,
        "SpotBugs/ES_COMPARING_PARAMETER_STRING_WITH_EQ": 1,
        "SpotBugs/RV_RETURN_VALUE_IGNORED": 1,
      },
      // the same class name in another module is another file
      [lib]: { "SpotBugs/RV_RETURN_VALUE_IGNORED": 1 },
    });
    expect(ratchet(dir, "check", ...logs, "app.sarif").code).toBe(0);
    const grown = ratchet(dir, "check", ...logs, "grown.sarif");
    expect(grown.code).toBe(1);
    expect(grown.out).toContain(`${app}: SpotBugs/RV_RETURN_VALUE_IGNORED 2 > 1 allowed\n`);
  });

  it("refuses an incomplete spotbugs run", () => {
    const dir = reactor(SPOTBUGS, SPOTBUGS_ROOT, [
      app,
      lib,
      "tests/src/main/java/example/package-info.java",
      "app.sarif",
      "lib.sarif",
      "projects.tsv",
      "configuration.txt",
    ]);
    const trace = readFileSync(join(dir, "configuration.txt"), "utf8");
    const facts = readFileSync(join(dir, "projects.tsv"), "utf8");
    const gradleLogs = {
      "spotbugs-0.sarif": "app.sarif",
      "spotbugs-1.sarif": "lib.sarif",
      "projects.tsv": "projects.tsv",
    };
    const mavenLogs = {
      "spotbugs-example@app@1.sarif": "app.sarif",
      "spotbugs-example@lib@1.sarif": "lib.sarif",
    };
    const gradle = (text: string, logs: Record<string, string> = gradleLogs) => {
      writeFileSync(join(dir, "projects.tsv"), text);
      return wrapped(dir, ["gradle", "spotbugs"], { logs });
    };
    const maven = (text: string, logs: Record<string, string> = mavenLogs, status = 0) => {
      writeFileSync(join(dir, "configuration.txt"), text);
      return wrapped(dir, ["maven", "spotbugs"], { logs, printed: "configuration.txt", status });
    };
    // app and lib have classes; tests holds only a package-info.java and needs neither
    for (const module of ["app", "lib"]) {
      mkdirSync(join(dir, module, "target/classes/example"), { recursive: true });
      writeFileSync(join(dir, module, "target/classes/example/Bugs.class"), "");
    }
    expect(gradle(facts)).toMatchObject({ judged: true });
    expect(maven(trace)).toMatchObject({ judged: true, status: 0 });
    expect(maven(trace, mavenLogs, 17)).toMatchObject({ judged: false, status: 17 });
    const parameter = (line: string) =>
      maven(trace.replace("(s) debug = false", `(s) debug = false\n[DEBUG]   (s) ${line}`));
    const set = (key: string, value: string) =>
      maven(trace.replace(new RegExp(`(\\(s\\) ${key} = ).*`), `$1${value}`));
    // app's class folder is empty and there is no log of app, as when its compiler failed
    const uncompiled = (text: string) => {
      const classes = join(dir, "app/target/classes/example/Bugs.class");
      rmSync(classes);
      const run = maven(text, without(mavenLogs, "spotbugs-example@app@1.sarif"));
      writeFileSync(classes, "");
      return run;
    };
    const event = (goal: string) =>
      new RegExp(
        `\\[DEBUG\\] Configuring mojo execution '[^']*:${goal}:[^]*?end configuration --\n`,
      );
    const ofApp = (sources: string) =>
      gradle(facts.replace("done\t1\t0", "NO-SOURCE\t0\t0").replace("1 done true", sources));
    const settings = facts.replace("4.10.5.jar", "4.10.5.jar excludeFilter");
    for (const [run, message] of [
      [gradle(facts, without(gradleLogs, "spotbugs-1.sarif")), "missing report of :lib:"],
      [gradle(facts.replace("done", "SKIPPED")), ":app:alethaSpotbugsProject did not run"],
      [gradle(settings), "changed settings of :app:"],
      [gradle(""), "no project with the java plugin has classes"],
      [gradle(facts.replace("done", "FROM-CACHE")), "did not run (FROM-CACHE)"],
      [ofApp("1 SKIPPED true"), "sources not compiled for :app:"],
      [ofApp("1 done false"), "a compiler that ignores errors for :app:"],
      [ofApp("1 NO-SOURCE true"), "sources without classes for :app:"],
      [
        uncompiled(trace.replace("failOnError = true", "failOnError = false")),
        "a compiler that ignores errors in example@app@1",
      ],
      [uncompiled(trace.replace(event("compile"), "")), "sources not compiled in example@app@1"],
      [uncompiled(trace), "sources without classes in example@app@1"],
      // --fail-never: the run goes on after app's compiler failed, and ends with 0
      [uncompiled(trace.replace(event("spotbugs"), "")), "no SpotBugs run in example@app@1"],
      [maven(`${trace}[ERROR] Failed to execute goal x on project app\n`), "a failed module"],
      [
        maven(trace, { "spotbugs-example@app@1.sarif": "app.sarif" }),
        "missing report for example@lib@1",
      ],
      [set("skip", "true"), "skipped goal in example@app@1"],
      [parameter("excludeFilterFile = x.xml"), "restricted analysis by excludeFilterFile"],
      [parameter("omitVisitors = FindReturnRef"), "restricted analysis by omitVisitors"],
      [parameter("maxRank = 1"), "restricted analysis by maxRank"],
      [set("excludeBugsFiles", "[old.xml]"), "restricted analysis by excludeBugsFiles"],
      [set("effort", "Min"), "restricted analysis by effort or threshold"],
      [set("threshold", "High"), "restricted analysis by effort or threshold"],
      [set("failOnError", "false"), "overridden goal in example@app@1"],
      [set("sarifOutputDirectory", `${dir}/x`), "redirected report in example@app@1"],
      [set("classFilesDirectory", `${dir}/x`), "conflicting classFilesDirectory in example@app@1"],
      [
        maven(trace.replace("(f) outputD", "(f) skipMain = true\n[DEBUG]   (f) outputD")),
        "skipped compiler in example@app@1",
      ],
      [maven("", {}), "no goal was logged"],
    ] as const) {
      expect(run.judged, message).toBe(false);
      expect(run.status, message).not.toBe(0);
      expect(run.stderr).toContain(message);
    }
  });
});

/**
 * The logs clippy-sarif 0.8.0 wrote of clippy 0.1.96 (Rust 1.96.1) with the preset's config for
 * `probe.rs` (`base.sarif`) and for `probe-grown.rs` in its place (`grown.sarif`), each as
 * `src/lib.rs` of a crate `probe` (edition 2024) without dependencies, as the step runs it
 * (`LINT_PRESET_ROWS.cargo.steps[0].run`, the logs in place of `{reports}`), then laid out by Prettier
 * (the JSON is unchanged). `--all-targets` checks the library twice, as itself and as its test
 * harness, so each finding is in the log twice.
 */
const CLIPPY = resolve(import.meta.dirname, "../../../../fixtures/sarif/clippy");

describe("the clippy preset in the ratchet", () => {
  it("judges the log clippy-sarif writes for the preset: one count per lint, an #[allow]ed one red", () => {
    expect(readFileSync(join(CLIPPY, "clippy.toml"), "utf8")).toBe(
      LINT_PRESET_ROWS.cargo.configs[0]?.text,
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
    const step = LINT_PRESET_ROWS.cargo.steps[0];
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
