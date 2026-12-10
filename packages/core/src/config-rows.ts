/**
 * The rows `aletha init` adds to the first `.aletha/gate.json` only when the root configures the
 * tool: one row per tool, written for the detected build tool that runs it, after the build tools'
 * own rows (`build-tool-rows.ts`). Decided by the names of the root's entries alone, as `init
 * detect` decides everything. A config the names do not show (a `[tool.mypy]` table in
 * `pyproject.toml`) gets no row: the adopter adds it by hand. See docs/architecture/init-gate.md,
 * "Rows of a configured tool".
 */
import type { BuildToolName } from "./init-detect.ts";
import type { InitialBuildCheck } from "./init-gate.ts";
import { GOLANGCI_LINT_INSTALL, golangciLintRun } from "./lint-preset-rows.ts";

/** How one build tool runs a configured tool, and how the repository installs it pinned. */
interface ToolCommand {
  readonly run: string;
  /** Read after "install <tool> with": the version must end up pinned. */
  readonly install: string;
}

/** A configured tool's row: its gate `id`, the root entries that show its config, its commands. */
interface ConfigRow {
  readonly id: string;
  readonly entries: readonly string[];
  readonly commands: Partial<Readonly<Record<BuildToolName, ToolCommand>>>;
  /** The row's `fix`, naming the build tool's `install`. */
  readonly fix: (install: string) => string;
}

/**
 * mypy over `.`, without its incremental cache: a committed `.mypy_cache` whose entry matches a
 * file's size and time (or hash) would make mypy skip that file and report none of its errors.
 */
const MYPY = "mypy --no-incremental .";

/**
 * import-linter's arguments: the contracts of `.importlinter`, the file that adds the row (else a
 * `setup.cfg` with an `[importlinter]` section would win), without its cache: a committed
 * `.import_linter_cache` whose entry matches a file's size and time hides that file's imports.
 */
const LINT_IMPORTS_ARGS = "--config .importlinter --no-cache";
const LINT_IMPORTS = `lint-imports ${LINT_IMPORTS_ARGS}`;

/**
 * pip's import-linter, run by the interpreter the requirements were installed into rather than the
 * first `lint-imports` on `PATH` (a pipx or global one, unpinned): it has no `python -m
 * importlinter`, so `-c` calls its console script's function; `-I` keeps the root off `sys.path`
 * until import-linter adds it itself, after its own imports.
 */
const PIP_LINT_IMPORTS = `python -I -c "import sys; from importlinter.cli import lint_imports_command; sys.exit(lint_imports_command())" ${LINT_IMPORTS_ARGS}`;

/**
 * depguard alone, with the settings of the golangci-lint config the root has: golangci-lint finds
 * it in the working directory before any other folder, and `--enable-only` replaces the config's
 * linter list. `--issues-exit-code 1` keeps a finding red when the config sets
 * `run.issues-exit-code: 0`. Phase `exec`: golangci-lint opens every `goplugin` custom linter the
 * config names (`plugin.Open`, which runs the plugin's `init`) even under `--enable-only`, and the
 * plugin's `.so` can be any file of the repository.
 */
const DEPGUARD = golangciLintRun("--enable-only depguard --issues-exit-code 1");
const GOLANGCI_LINT_INSTALL_PINNED = `${GOLANGCI_LINT_INSTALL} (pinned in \`go.mod\` and \`go.sum\`)`;

/**
 * cargo-deny's four checks (advisories, bans, licenses, sources) with the root's `deny.toml` alone:
 * without `--config`, a deleted `deny.toml` lets an unprotected `.deny.toml` or a parent folder's
 * `deny.toml` take its place; with it, cargo-deny falls back to its default config, which allows
 * no licence (red). `--locked`, a cargo-deny flag before `check`, reaches `cargo metadata`: a
 * missing or stale `Cargo.lock` is red instead of being written by the gate. Phase `exec`: `cargo
 * metadata` runs the `rustc` wrapper `.cargo/config.toml` names, which can be any file.
 */
const CARGO_DENY = "cargo deny --locked --config deny.toml check";

/**
 * deptrac with the root's `deptrac.yaml` alone, from the project's Composer install: without
 * `--config-file`, deptrac reads a `deptrac.php` before `deptrac.yaml`, a name the policy does not
 * protect. `--no-cache`: a committed `.deptrac.cache` whose entry matches a file's hash keeps that
 * file's old dependencies. Phase `exec`: `vendor/bin/deptrac` loads the project's Composer
 * autoloader, which runs every file its `autoload.files` names.
 */
const DEPTRAC = "vendor/bin/deptrac analyse --config-file=deptrac.yaml --no-cache --no-progress";

const CONFIG_ROWS: readonly ConfigRow[] = [
  {
    id: "mypy",
    entries: ["mypy.ini", ".mypy.ini"],
    commands: {
      uv: {
        run: `uv run --no-sync ${MYPY}`,
        install: "`uv add --dev mypy` (pinned in `uv.lock`), then `uv sync`",
      },
      poetry: {
        run: `poetry run ${MYPY}`,
        install: "`poetry add --group dev mypy` (pinned in `poetry.lock`)",
      },
      pip: {
        run: `python -I -m ${MYPY}`,
        install:
          "a line `mypy==<version>` in `requirements.txt`, then `python -I -m pip install -r requirements.txt`",
      },
    },
    fix: (install) =>
      `mypy did not run or found type errors: install mypy with ${install}; then repair each error it names at its cause`,
  },
  {
    id: "import-linter",
    entries: [".importlinter"],
    commands: {
      uv: {
        run: `uv run --no-sync ${LINT_IMPORTS}`,
        install: "`uv add --dev import-linter` (pinned in `uv.lock`), then `uv sync`",
      },
      poetry: {
        run: `poetry run ${LINT_IMPORTS}`,
        install: "`poetry add --group dev import-linter` (pinned in `poetry.lock`)",
      },
      pip: {
        run: PIP_LINT_IMPORTS,
        install:
          "a line `import-linter==<version>` in `requirements.txt`, then `python -I -m pip install -r requirements.txt`",
      },
    },
    fix: (install) =>
      `import-linter did not run or found a broken contract: install import-linter with ${install}; then fix each import it names that crosses a contract at the import; changing a contract is a change to \`.importlinter\`, a protected file, and waits for a human`,
  },
  {
    id: "depguard",
    entries: [".golangci.yml", ".golangci.yaml", ".golangci.toml", ".golangci.json"],
    commands: {
      go: { run: DEPGUARD, install: GOLANGCI_LINT_INSTALL_PINNED },
    },
    fix: (install) =>
      `depguard did not run or found an import that crosses a rule: install golangci-lint with ${install}; then fix each import it names at the import. A config without depguard rules gets depguard's default rule \`Main\`, which allows the standard library alone: declare the module's boundaries as rules under \`linters.settings.depguard.rules\`; changing a rule is a change to the golangci-lint config, a protected file, and waits for a human`,
  },
  {
    id: "cargo-deny",
    entries: ["deny.toml"],
    commands: {
      cargo: {
        run: CARGO_DENY,
        install:
          "`cargo install --locked cargo-deny@<version>` on every machine and runner that runs the gate (no file of the repository pins it)",
      },
    },
    fix: (install) =>
      `cargo-deny did not run or found an advisory, licence, banned crate or source that \`deny.toml\` refuses: install cargo-deny with ${install}; it fetches the advisory database and the crates, so it needs the network, and \`--locked\` needs a committed \`Cargo.lock\` that matches \`Cargo.toml\` (\`cargo generate-lockfile\`). Then fix each finding in \`Cargo.toml\` and \`Cargo.lock\`, or admit it in \`deny.toml\`, a protected file, a change that waits for a human`,
  },
  {
    id: "deptrac",
    entries: ["deptrac.yaml"],
    commands: {
      composer: {
        run: DEPTRAC,
        install: "`composer require --dev deptrac/deptrac` (pinned in `composer.lock`)",
      },
    },
    fix: (install) =>
      `deptrac did not run or found a dependency that crosses a layer: install deptrac with ${install}; then fix each dependency it names at the class that depends; changing a layer, the ruleset or a skipped violation is a change to \`deptrac.yaml\`, a protected file, and waits for a human`,
  },
];

/** A detected build tool as `init detect` reports it: `rival` tools get no row. */
interface BuildToolSeen {
  readonly value: BuildToolName;
  readonly rival: boolean;
}

/**
 * The rows of the tools the root configures (one of a row's `entries` is among `entries`), each
 * for every detected build tool not marked `rival` that has a command for it, in the table's
 * order: phase `exec`, with a `fix` that names the install.
 */
export function configRowChecks(
  buildTools: readonly BuildToolSeen[],
  entries: readonly string[],
): InitialBuildCheck[] {
  const tools = buildTools.flatMap(({ value, rival }) => (rival ? [] : [value]));
  return CONFIG_ROWS.flatMap(({ id, entries: shown, commands, fix }) => {
    if (!shown.some((entry) => entries.includes(entry))) return [];
    return tools.flatMap((tool) => {
      const command = commands[tool];
      return command === undefined ? [] : [{ id, run: command.run, fix: fix(command.install) }];
    });
  });
}
