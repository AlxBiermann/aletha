import { describe, expect, it } from "vitest";
import { configRowChecks } from "./config-rows.ts";
import { checkPhase, parseGateConfig } from "./gate-config.ts";
import { detectRepo } from "./init-detect.ts";
import { initialGateConfig } from "./init-gate.ts";

/**
 * The `run` rows of the gate `init` plans for a root with `entries` (and a `package.json` with no
 * scripts when `packageJson`), as the gate's parser reads them, with the phase each runs in: the
 * build tools' rows, then the configured tools' rows, as `init` joins them.
 */
function plannedRows(entries: readonly string[], packageJson = false) {
  const detected = detectRepo({
    entries: packageJson ? ["package.json", ...entries] : entries,
    workflows: [],
    packageJson: packageJson ? { json: { name: "app" } } : null,
  });
  if ("problems" in detected) throw new Error(detected.problems.join("\n"));
  const { buildTools } = detected.detection;
  const buildChecks = [
    ...buildTools.flatMap(({ check, rival }) => (rival ? [] : [check])),
    ...configRowChecks(buildTools, entries),
  ];
  const config = initialGateConfig({ cli: "npx aletha", typescript: false, buildChecks });
  return parseGateConfig(config).checks.flatMap((check) =>
    "run" in check
      ? [{ id: check.id, run: check.run, phase: checkPhase(check), fix: check.fix }]
      : [],
  );
}

const plannedRow = (id: string, entries: readonly string[], packageJson = false) =>
  plannedRows(entries, packageJson).find((row) => row.id === id);

const mypyRow = (entries: readonly string[], packageJson = false) =>
  plannedRow("mypy", entries, packageJson);

const importLinterRow = (entries: readonly string[], packageJson = false) =>
  plannedRow("import-linter", entries, packageJson);

const depguardRow = (entries: readonly string[], packageJson = false) =>
  plannedRow("depguard", entries, packageJson);

/** The `fix` of the `import-linter` row for a build tool's `install`. */
const importLinterFix = (install: string) =>
  `import-linter did not run or found a broken contract: install import-linter with ${install}; then fix each import it names that crosses a contract at the import; changing a contract is a change to \`.importlinter\`, a protected file, and waits for a human`;

describe("configRowChecks", () => {
  it("adds mypy when the root has a mypy config", () => {
    const roots = {
      uv: ["pyproject.toml", "uv.lock", "mypy.ini"],
      poetry: ["pyproject.toml", "poetry.lock", ".mypy.ini"],
      pip: ["requirements.txt", "mypy.ini"],
    };
    const rows = Object.fromEntries(
      Object.entries(roots).map(([tool, entries]) => {
        const planned = plannedRows(entries);
        const ids = planned.map(({ id }) => id);
        // the mypy row comes right after the build tool's own row
        expect(ids.indexOf("mypy")).toBe(ids.indexOf("pytest") + 1);
        return [tool, planned.find(({ id }) => id === "mypy")];
      }),
    );
    expect(rows).toEqual({
      uv: {
        id: "mypy",
        run: "uv run --no-sync mypy --no-incremental .",
        phase: "exec",
        fix: "mypy did not run or found type errors: install mypy with `uv add --dev mypy` (pinned in `uv.lock`), then `uv sync`; then repair each error it names at its cause",
      },
      poetry: {
        id: "mypy",
        run: "poetry run mypy --no-incremental .",
        phase: "exec",
        fix: "mypy did not run or found type errors: install mypy with `poetry add --group dev mypy` (pinned in `poetry.lock`); then repair each error it names at its cause",
      },
      pip: {
        id: "mypy",
        run: "python -I -m mypy --no-incremental .",
        phase: "exec",
        fix: "mypy did not run or found type errors: install mypy with a line `mypy==<version>` in `requirements.txt`, then `python -I -m pip install -r requirements.txt`; then repair each error it names at its cause",
      },
    });
    // next to package.json the row stays the Python tool's
    expect(mypyRow(["pyproject.toml", "uv.lock", "mypy.ini"], true)?.run).toBe(
      "uv run --no-sync mypy --no-incremental .",
    );
  });

  it("adds no mypy row without a mypy config or a python build tool", () => {
    // a [tool.mypy] table or a setup.cfg section is not seen by names alone
    expect(mypyRow(["pyproject.toml", "uv.lock", "setup.cfg"])).toBeUndefined();
    expect(mypyRow(["requirements.txt", "mypy.ini.bak", "mypy"])).toBeUndefined();
    // no python build tool, or only rival lockfiles that leave the tool undecided
    expect(mypyRow(["go.mod", "mypy.ini"])).toBeUndefined();
    expect(mypyRow([".mypy.ini"], true)).toBeUndefined();
    expect(mypyRow(["pyproject.toml", "uv.lock", "poetry.lock", "mypy.ini"], true)).toBeUndefined();
  });

  it("adds import-linter when the root has contracts", () => {
    const rows = {
      uv: importLinterRow(["pyproject.toml", "uv.lock", ".importlinter"]),
      poetry: importLinterRow(["pyproject.toml", "poetry.lock", ".importlinter"]),
      pip: importLinterRow(["requirements.txt", ".importlinter"]),
    };
    expect(rows).toEqual({
      uv: {
        id: "import-linter",
        run: "uv run --no-sync lint-imports --config .importlinter --no-cache",
        phase: "exec",
        fix: importLinterFix("`uv add --dev import-linter` (pinned in `uv.lock`), then `uv sync`"),
      },
      poetry: {
        id: "import-linter",
        run: "poetry run lint-imports --config .importlinter --no-cache",
        phase: "exec",
        fix: importLinterFix("`poetry add --group dev import-linter` (pinned in `poetry.lock`)"),
      },
      pip: {
        id: "import-linter",
        run: 'python -I -c "import sys; from importlinter.cli import lint_imports_command; sys.exit(lint_imports_command())" --config .importlinter --no-cache',
        phase: "exec",
        fix: importLinterFix(
          "a line `import-linter==<version>` in `requirements.txt`, then `python -I -m pip install -r requirements.txt`",
        ),
      },
    });
    // after the build tool's row and the mypy row, next to package.json too
    const ids = plannedRows(["pyproject.toml", "uv.lock", "mypy.ini", ".importlinter"], true).map(
      ({ id }) => id,
    );
    expect(ids.slice(0, 3)).toEqual(["pytest", "mypy", "import-linter"]);
  });

  it("adds no import-linter row without contracts", () => {
    // contracts in pyproject.toml or setup.cfg are not seen by names alone
    expect(importLinterRow(["pyproject.toml", "uv.lock", "setup.cfg"])).toBeUndefined();
    expect(
      importLinterRow(["requirements.txt", "importlinter", ".importlinter.bak"]),
    ).toBeUndefined();
    // no python build tool, or only rival lockfiles that leave the tool undecided
    expect(importLinterRow(["go.mod", ".importlinter"])).toBeUndefined();
    expect(importLinterRow([".importlinter"], true)).toBeUndefined();
    expect(
      importLinterRow(["pyproject.toml", "uv.lock", "poetry.lock", ".importlinter"], true),
    ).toBeUndefined();
  });

  it("adds depguard when the go root has a golangci-lint config", () => {
    const configs = [".golangci.yml", ".golangci.yaml", ".golangci.toml", ".golangci.json"];
    for (const config of configs) {
      const planned = plannedRows(["go.mod", "go.sum", config]);
      // right after the build tool's row
      expect(planned.map(({ id }) => id).slice(0, 2)).toEqual(["go-test", "depguard"]);
      expect(planned[1]).toEqual({
        id: "depguard",
        run: "packages=$(go list -mod=readonly -deps -f '{{if .Module}}{{if .Module.Main}}{{.Dir}}{{end}}{{end}}' ./...) && go run -mod=readonly github.com/golangci/golangci-lint/v2/cmd/golangci-lint run --enable-only depguard --issues-exit-code 1 $packages",
        phase: "exec",
        fix: "depguard did not run or found an import that crosses a rule: install golangci-lint with `go get -tool github.com/golangci/golangci-lint/v2/cmd/golangci-lint@<version>` (pinned in `go.mod` and `go.sum`); then fix each import it names at the import. A config without depguard rules gets depguard's default rule `Main`, which allows the standard library alone: declare the module's boundaries as rules under `linters.settings.depguard.rules`; changing a rule is a change to the golangci-lint config, a protected file, and waits for a human",
      });
    }
    // a go.work root gets it too, next to package.json as well
    expect(depguardRow(["go.work", ".golangci.yml"], true)?.phase).toBe("exec");
  });

  it("adds no depguard row without a golangci-lint config or go", () => {
    // aletha's own ratchet config is not the repository's
    expect(depguardRow(["go.mod", ".aletha", "golangci.yml", ".golangci.yml.bak"])).toBeUndefined();
    // no go build tool
    expect(depguardRow([".golangci.yml"], true)).toBeUndefined();
    expect(depguardRow(["pyproject.toml", "uv.lock", ".golangci.yaml"])).toBeUndefined();
  });

  it("adds cargo-deny when the root has a deny.toml", () => {
    for (const entries of [
      ["Cargo.toml", "Cargo.lock", "deny.toml"],
      ["Cargo.toml", "deny.toml"],
    ]) {
      const planned = plannedRows(entries);
      // right after the build tool's row, with or without a Cargo.lock
      expect(planned.map(({ id }) => id).slice(0, 2)).toEqual(["cargo-test", "cargo-deny"]);
      expect(planned[1]).toEqual({
        id: "cargo-deny",
        run: "cargo deny --locked --config deny.toml check",
        phase: "exec",
        fix: "cargo-deny did not run or found an advisory, licence, banned crate or source that `deny.toml` refuses: install cargo-deny with `cargo install --locked cargo-deny@<version>` on every machine and runner that runs the gate (no file of the repository pins it); it fetches the advisory database and the crates, so it needs the network, and `--locked` needs a committed `Cargo.lock` that matches `Cargo.toml` (`cargo generate-lockfile`). Then fix each finding in `Cargo.toml` and `Cargo.lock`, or admit it in `deny.toml`, a protected file, a change that waits for a human",
      });
    }
  });

  it("adds no cargo-deny row without a deny.toml", () => {
    const cargoDenyRow = (entries: readonly string[]) => plannedRow("cargo-deny", entries);
    expect(cargoDenyRow(["Cargo.toml", "Cargo.lock"])).toBeUndefined();
    // names cargo-deny reads only when deny.toml is missing, which the row's --config does not
    expect(cargoDenyRow(["Cargo.toml", "Cargo.lock", ".deny.toml", ".cargo"])).toBeUndefined();
    // no cargo build tool
    expect(cargoDenyRow(["go.mod", "deny.toml"])).toBeUndefined();
  });

  it("adds deptrac when the composer root has layers", () => {
    for (const entries of [
      ["composer.json", "composer.lock", "deptrac.yaml"],
      ["composer.json", "deptrac.yaml", "deptrac.baseline.yaml"],
    ]) {
      const planned = plannedRows(entries);
      // right after the build tool's row, with or without a composer.lock
      expect(planned.map(({ id }) => id).slice(0, 2)).toEqual(["phpunit", "deptrac"]);
      expect(planned[1]).toEqual({
        id: "deptrac",
        run: "vendor/bin/deptrac analyse --config-file=deptrac.yaml --no-cache --no-progress",
        phase: "exec",
        fix: "deptrac did not run or found a dependency that crosses a layer: install deptrac with `composer require --dev deptrac/deptrac` (pinned in `composer.lock`); then fix each dependency it names at the class that depends; changing a layer, the ruleset or a skipped violation is a change to `deptrac.yaml`, a protected file, and waits for a human",
      });
    }
  });

  it("adds no deptrac row without layers", () => {
    const deptracRow = (entries: readonly string[]) => plannedRow("deptrac", entries);
    expect(deptracRow(["composer.json", "composer.lock"])).toBeUndefined();
    // configs the policy does not protect: deptrac.php wins without --config-file, the others need it
    const unprotected = ["deptrac.yml", "depfile.yaml", "deptrac.php"];
    expect(deptracRow(["composer.json", "composer.lock", ...unprotected])).toBeUndefined();
    // no composer build tool
    expect(deptracRow(["pyproject.toml", "uv.lock", "deptrac.yaml"])).toBeUndefined();
  });
});
