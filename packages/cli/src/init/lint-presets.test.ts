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
import { delimiter, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { LINT_PRESET_ROWS, ratchetCommands } from "@aletha/core";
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
