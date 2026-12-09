# Stack packs (G-4, G-6) and framework presets (G-7)

A stack pack brings one language to the gate Aletha builds for TypeScript: Python and Go (PRD
G-4), Java/Spring, Rust and PHP (G-6). A framework preset brings one more JavaScript framework to
G-1: Angular, Vue/Nuxt and SolidJS (G-7). The owner's decisions on #675 set the engine and the
packaging below; the tickets named here complete each part.

## The six parts of a stack pack

| Part                         | Where it lives on `main`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Ticket                                                                                                |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Detection                    | the build tool table `BUILD_TOOLS` in `packages/core/src/init-detect.ts:114-127` (its names in `BUILD_TOOL_NAMES`, line 88): `aletha init` recognises a root by the names of its entries alone                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | #678 done                                                                                             |
| Default protected paths      | `INITIAL_PROTECTED_PATHS` in `packages/core/src/init-policy.ts:11`: manifests, lockfiles, lint and compiler config of every ecosystem ([init-policy.md](init-policy.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | #676 done                                                                                             |
| Toolchain in the PR workflow | `packages/core/src/gate-workflow.ts`: the `Toolchain` interface from line 121 and one row per build tool in `TOOLCHAINS` from line 168, setup action pinned by SHA and an install that runs no code of the pull request ([gate-workflow.md](gate-workflow.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | #680 done                                                                                             |
| Lint preset in the ratchet   | the preset's linter writes SARIF; `parseSarifResults` in `packages/core/src/sarif.ts` reads it, `aletha ratchet check\|update --sarif <file…>` judges it. `aletha init` runs it as one entry of `sarifSteps` (`{ id, run, phase, admission }`, [init-gate.md](init-gate.md#sarif-steps)): `static` linters in the `ratchet` row, `exec` ones in `ratchet-exec`, its config under `.aletha/ratchet/`. Each build tool's preset is a row of `LINT_PRESET_ROWS` in `packages/core/src/lint-preset-rows.ts` ([init-gate.md](init-gate.md#lint-presets-of-the-build-tools)). Thresholds as in [ratchet.md](ratchet.md): `complexity` 10, `max-depth` 3, `max-params` 4, `max-lines-per-function` 60, `max-lines` 400, each mapped to the language linter's own rule | #677 done (SARIF input), #799 done (SARIF steps), #802 done (the table, Python); presets #684 to #687 |
| Aletha's own rules           | no comments, no flake workarounds, no imperative timers, written for ast-grep (next section)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | #682                                                                                                  |
| Reference fixture            | one repository per language with the preset active                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | #683 to #687                                                                                          |

Python (#683) and Go (#684) are G-4 and have the same six parts; Java/Spring (#685), Rust (#686)
and PHP (#687) are G-6.

| Stack  | Build tools                      | Lint preset                                                                                                                                                                                                                                                                                                                                                                                                                 | Gaps                                                                                                                                                                                                                     |
| ------ | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Python | uv, Poetry, pip                  | ruff from the repository's environment with `.aletha/ratchet/ruff.toml`: `C901`, `PLR0913`, `PLR1702`, `PLR0915`; phase `static`; admission `pyproject.toml` and the lockfile                                                                                                                                                                                                                                               | `max-lines` 400 (no ruff rule); `max-lines-per-function` 60 counted as 60 statements                                                                                                                                     |
| Go     | Go modules (`go.mod`, `go.work`) | golangci-lint v2 pinned by the module's `tool` directive, run with `go run -mod=readonly` and `.aletha/ratchet/.golangci.yml` over the module's packages that `go list -deps ./...` reaches: its standard linters, `cyclop`, `funlen`, `revive` (`argument-limit`, `max-control-nesting`, `file-length-limit`), and `godox` and `nolintlint` counting suppression comments; phase `static`; admission `go.mod` and `go.sum` | the log names linters, not rules: revive's three thresholds share one count; `funlen` counts the lines between the braces; a `//nolint` that names `godox` hides itself, and an existing one widened or moved hides more |

## Engine for Aletha's own rules outside JS: ast-grep

- **Decision (owner, #675).** Aletha's own rules for a language other than JavaScript are
  [ast-grep](https://ast-grep.github.io/) rules: MIT licensed, one binary, rules in YAML, and no
  Python runtime in a repository that has none.
- **One rule file per rule and language.** Each rule's message keeps the contract of
  `packages/eslint-plugin/src/message-contract.ts`: it names the root-cause fix.
- **SARIF without a conversion step.** The decision assumed ast-grep's JSON output would need
  converting. It does not: `ast-grep scan --format sarif` writes SARIF itself
  (<https://ast-grep.github.io/reference/cli/scan.html>), so its log reaches the ratchet through
  `--sarif` like any other linter's. `parseSarifResults` names each finding's rule
  `<tool.driver.name>/<rule>`. Whether the log of the version Aletha pins passes
  `parseSarifResults` is checked in #682, not here.
- **Rejected: Semgrep CE.** LGPL-2.1, and it needs a Python runtime.

## Packaging

- **Inside `aletha`, no package per stack (owner, #675).** Detection, protected paths and gate
  rows stay in the `aletha` package.
- **A framework's ESLint preset** stays in `@aletha/eslint-plugin` next to `react` and `electron`
  ([eslint-plugin.md](eslint-plugin.md)), not in a verifier package (#273). That package is
  published as `eslint-plugin-aletha` and loaded by the repo's own ESLint, while a verifier package
  `@aletha/verify-<stack>` is inlined in the CLI bundle, which ESLint never loads.
- **The verifier part of a stack** (the framework reference V-1's generator needs) is a package
  `@aletha/verify-<stack>`: [Verifier packages](verify-skill.md#verifier-packages-273).

## Framework presets (G-7)

A framework preset has these parts:

- a stack row in `STACKS` (`packages/core/src/init-detect.ts`; the first match wins, so a
  framework row goes before the rows it would otherwise fall into; the `node` fallback's fact is
  built from the rows, so the row is all detection needs; Angular's row is #798);
- the framework's files (templates, `.vue` and other component files) in the ratchet config
  (`ratchetEslintConfig`, `SOURCE_FILES`) and in the filter of the ratchet row's edit command
  (`ratchetEdit`), both in `packages/core/src/init-gate.ts`;
- its generated folders in `IGNORED` (`packages/core/src/init-gate.ts`; Angular's `.angular`,
  #798) and the build config its CLI reads in `INITIAL_PROTECTED_PATHS`
  (`packages/core/src/init-policy.ts`; Angular's `angular.json`, #798);
- a preset whose rule names the fix for derived state held in an effect or watcher;
- a reference fixture in the shape of [reference-fixtures.md](reference-fixtures.md).

Order: Angular first (#689; #274 already decided its verifier), then Vue/Nuxt (#688) and SolidJS
(#690).

## Fixtures outside JavaScript

[reference-fixtures.md](reference-fixtures.md) assumes a pnpm workspace per fixture. A fixture in
another language grows a second shape, decided in the first stack-pack ticket that adds one.
