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
  `golangci-lint`, `go run -mod=readonly github.com/golangci/golangci-lint/v2/cmd/golangci-lint run --config .aletha/ratchet/.golangci.yml --output.text.path stderr --output.sarif.path {reports}golangci-lint.sarif --issues-exit-code 0 ./...`,
  phase `static`, admission `go.mod` and `go.sum`. The baseline next step and the `ratchet`
  row's fix name the `go get -tool` install.
- The config holds the thresholds: `cyclop` (complexity 10), `funlen` (60 lines), and revive's
  `argument-limit` (4), `max-control-nesting` (3) and `file-length-limit` (400). It also drops
  golangci-lint's caps on findings (50 per linter, 3 per message, one per line).
- golangci-lint obeys `//nolint` comments, and revive obeys `//revive:disable` and skips files
  with a generated-code header. Neither can be told to ignore them. So the config counts each such
  comment as a finding (`godox`, plus `nolintlint` for a bare `//nolint`), and adding one is red.
- `fixtures/sarif/golangci-lint/` holds logs that golangci-lint v2.15.0 wrote for a probe file.
  A test reads them through `aletha ratchet` and gets one count per linter. One more `//nolint`
  in the second log is red.
- `docs/architecture/init-gate.md` and `stack-packs.md` describe the Go row, what was checked
  against the real binary, and its limits. The `init` feature map and driver cover a Go root.

## After merge

none

## Risks and deviations

- The command differs from the ticket's `go tool golangci-lint`. In a module that keeps a
  `vendor/` folder, `go tool` builds golangci-lint from `vendor/`, which no policy protects. Checked
  locally: a line added to the vendored copy ran with `go tool`, even with `GOFLAGS=-mod=mod`.
  `go run -mod=readonly` builds the version `go.mod` pins from the module cache. The ticket's Goal
  was edited to match.
- The config has more than the ticket listed: `godox` and `nolintlint` (the suppression
  comments above), `run.relative-path-mode: wd`, `issues.uniq-by-line: false`,
  `linters.exclusions.generated: disable`, and exclusion paths for the folders the ESLint ratchet
  ignores. Without `relative-path-mode: wd`, golangci-lint writes paths like `../../probe.go`,
  relative to the config's folder. Without `uniq-by-line: false`, `cyclop` and `funlen` on the
  same function count once. The Goal was edited.
- Some suppressions still go uncounted: a `//nolint` that names `godox` itself
  (`//nolint:funlen,godox`), a `///nolint` written with three slashes, and a generated-code header
  inside a raw string. Each shows in the diff. `docs/architecture/init-gate.md` lists them.
- The log names the linter, not the rule. revive's three thresholds share one count per file, so
  fixing an `argument-limit` finding makes room for a new `file-length-limit` one.
- A `go.work` root without its own `go.mod` gets the row, but `./...` matches no package there
  (exit 7), so the row stays red until the root is a module of the workspace. Modules nested
  below the root are not analysed.
- Scope: `packages/cli/src/init/setup/steps.ts` was dropped from the issue. The baseline step
  already names each preset's install, so it needed no change.

## Untested until merge

- Whether the pull-request workflow's static judge has Go and reaches the module proxy to build
  golangci-lint was not run here. Without them the `ratchet` row is red with its fix, never
  green.
