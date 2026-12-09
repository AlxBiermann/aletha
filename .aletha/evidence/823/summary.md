## Summary

Asked: `aletha init` on a Go repository should hold Go code to the ratchet's five thresholds with
golangci-lint, as #802 did for Python with ruff. Now `init` on a root with `go.mod` or `go.work`
writes `.aletha/ratchet/.golangci.yml` and a `ratchet` row that runs golangci-lint, pinned by the
module's `tool` directive, into SARIF and judges it in baseline mode. golangci-lint's standard
linters (`errcheck`, `govet`, `ineffassign`, `staticcheck`, `unused`) land in the same log, and
the next steps say to run `go get -tool github.com/golangci/golangci-lint/v2/cmd/golangci-lint@<version>`
before the baseline command.

## Changes

- New row `go` in `LINT_PRESET_ROWS` (`packages/core/src/lint-preset-rows.ts`): step
  `golangci-lint`, phase `static`, admission `go.mod` and `go.sum`. It first lists the folder of
  every package of the module that `./...` reaches through its imports
  (`go list -mod=readonly -deps`), then runs
  `go run -mod=readonly github.com/golangci/golangci-lint/v2/cmd/golangci-lint run --config .aletha/ratchet/.golangci.yml … --issues-exit-code 0 $packages`.
  The baseline next step and the `ratchet` row's fix name the `go get -tool` install.
- The config holds the thresholds: `cyclop` (complexity 10), `funlen` (60 lines), and revive's
  `argument-limit` (4), `max-control-nesting` (3) and `file-length-limit` (400). It also drops
  golangci-lint's caps on findings (50 per linter, 3 per message, one per line).
- golangci-lint obeys `//nolint` comments, and revive obeys `//revive:disable` and skips files
  with a generated-code header. Neither can be told to ignore them. So the config counts each such
  comment as a finding (`godox`, also for `///nolint` and a header inside a block comment, plus
  `nolintlint` for a bare `//nolint`), and adding one is red.
- `fixtures/sarif/golangci-lint/` holds logs that golangci-lint v2.15.0 wrote for a probe file.
  A test reads them through `aletha ratchet` and gets one count per linter. One more `//nolint`
  in the second log is red.
- `docs/architecture/init-gate.md` and `stack-packs.md` describe the Go row, what was checked
  against the real binary, and its limits. The `init` feature map and driver cover a root with
  `go.mod` and one with `go.work`.

## After merge

none

## Risks and deviations

- The command differs from the ticket's `go tool golangci-lint … ./...`, in two ways:
  - In a module that keeps a `vendor/` folder, `go tool` builds golangci-lint from `vendor/`,
    which no policy protects. Checked locally: a line added to the vendored copy ran with
    `go tool`, even with `GOFLAGS=-mod=mod`. `go run -mod=readonly` builds the version `go.mod`
    pins from the module cache.
  - Go's `./...` skips folders named `testdata` or starting with `_`, yet a package there that the
    module imports is built into it. Checked: such packages were never linted with `./...`. The
    step now lints every package of the module that `go list -deps ./...` reaches, and both
    appeared. The ticket's Goal was edited to match.
- The config has more than the ticket listed: `godox` and `nolintlint` (the suppression
  comments above), `run.relative-path-mode: wd`, `issues.uniq-by-line: false`,
  `linters.exclusions.generated: disable`, and exclusion paths. Without `relative-path-mode: wd`,
  golangci-lint writes paths like `../../probe.go`, relative to the config's folder. Without
  `uniq-by-line: false`, `cyclop` and `funlen` on the same function count once. The exclusions
  drop `node_modules` at any depth, but `build`, `out`, `dist` and the other build-output folders
  only at the root, so a Go package such as `internal/build` still counts. The Goal was edited.
- Some suppressions still go uncounted. A `//nolint` that names `godox` itself
  (`//nolint:funlen,godox`) or is written with four slashes hides itself. A generated-code header
  inside a raw string hides a file from revive. An existing `//nolint:<linter>` can be edited to
  name more linters, or moved onto a function's declaration to cover the whole body; both hide
  more findings with the godox count unchanged. Each shows in the diff.
  `docs/architecture/init-gate.md` lists them.
- The log names the linter, not the rule. revive's three thresholds share one count per file, so
  fixing an `argument-limit` finding makes room for a new `file-length-limit` one.
- These end the row red, never wrongly green:
  - A `go.work` root without its own `go.mod` (`go list ./...` matches no package there) stays red
    until the root is a module of the workspace.
  - Every package folder is one argument, so tens of thousands of packages can exceed the
    system's argument length, and a checkout path with a space splits them.
  - From a symlinked working directory, golangci-lint writes `../../..` paths, which the ratchet
    refuses.
- Not analysed: modules nested below the root, files built only under other build constraints,
  and packages in skipped folders that only tests import.
- Scope: `packages/cli/src/init/setup/steps.ts` was dropped from the issue. The baseline step
  already names each preset's install, so it needed no change.

## Untested until merge

- Whether the pull-request workflow's static judge has Go and reaches the module proxy to build
  golangci-lint was not run here. Without them the `ratchet` row is red with its fix, never
  green.
- The judge sets up Go with `cache: false`, so it would build golangci-lint from source on every
  run (about 50 s, 3 CPU-minutes cold, as measured by the reviewer).
