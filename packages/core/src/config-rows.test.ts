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

const mypyRow = (entries: readonly string[], packageJson = false) =>
  plannedRows(entries, packageJson).find(({ id }) => id === "mypy");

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
});
