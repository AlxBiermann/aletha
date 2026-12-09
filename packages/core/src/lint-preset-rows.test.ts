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
    expect(
      (["cargo", "maven", "gradle", "composer"] as const).map((tool) => LINT_PRESET_ROWS[tool]),
    ).toEqual([undefined, undefined, undefined, undefined]);
  });

  it("writes a ruff config with the thresholds ruff has, one shared by the python build tools", () => {
    const config = LINT_PRESET_ROWS.uv?.config;
    expect(LINT_PRESET_ROWS.poetry?.config).toBe(config);
    expect(LINT_PRESET_ROWS.pip?.config).toBe(config);
    expect(LINT_CONFIG_PATHS).toEqual([
      ".aletha/ratchet/ruff.toml",
      ".aletha/ratchet/.golangci.yml",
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
    const step = LINT_PRESET_ROWS.go?.step;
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
    const settings = (LINT_PRESET_ROWS.go?.config.text ?? "")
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
});
