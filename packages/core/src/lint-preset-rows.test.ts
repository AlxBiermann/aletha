import { describe, expect, it } from "vitest";
import { ratchetCommands } from "./init-gate.ts";
import { LINT_CONFIG_PATHS, LINT_PRESET_ROWS } from "./lint-preset-rows.ts";

const RUFF_ARGS =
  "check --config .aletha/ratchet/ruff.toml --ignore-noqa --output-format sarif --output-file {reports}ruff.sarif --exit-zero .";

describe("LINT_PRESET_ROWS", () => {
  it("gives the python build tools the ruff step, and the other build tools none yet", () => {
    const steps = {
      uv: LINT_PRESET_ROWS.uv?.step,
      poetry: LINT_PRESET_ROWS.poetry?.step,
      pip: LINT_PRESET_ROWS.pip?.step,
    };
    expect(steps).toEqual({
      uv: {
        id: "ruff",
        run: `uv run --no-sync ruff ${RUFF_ARGS}`,
        phase: "static",
        admission: ["pyproject.toml", "uv.lock"],
      },
      poetry: {
        id: "ruff",
        run: `poetry run ruff ${RUFF_ARGS}`,
        phase: "static",
        admission: ["pyproject.toml", "poetry.lock"],
      },
      pip: {
        id: "ruff",
        run: `python -I -m ruff ${RUFF_ARGS}`,
        phase: "static",
        admission: ["pyproject.toml", "requirements.txt"],
      },
    });
    // The planner takes each step and admits new rules on a change to its paths, all protected.
    const admits = Object.values(steps).map((step) => {
      const { check } = ratchetCommands({ cli: "npx aletha", sarifSteps: step ? [step] : [] });
      return check?.slice(check.indexOf(".aletha/ratchet "));
    });
    expect(admits).toEqual([
      ".aletha/ratchet pyproject.toml uv.lock",
      ".aletha/ratchet pyproject.toml poetry.lock",
      ".aletha/ratchet pyproject.toml requirements.txt",
    ]);
    expect(
      (["cargo", "go", "maven", "gradle", "composer"] as const).map(
        (tool) => LINT_PRESET_ROWS[tool],
      ),
    ).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  it("writes a ruff config with the thresholds ruff has, one shared by the python build tools", () => {
    const config = LINT_PRESET_ROWS.uv?.config;
    expect(LINT_PRESET_ROWS.poetry?.config).toBe(config);
    expect(LINT_PRESET_ROWS.pip?.config).toBe(config);
    expect(LINT_CONFIG_PATHS).toEqual([".aletha/ratchet/ruff.toml"]);
    const settings = (config?.text ?? "").split("\n").filter((line) => !line.startsWith("#"));
    expect(settings).toEqual([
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
});
