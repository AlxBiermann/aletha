## Summary

A Go repository that declares its import boundaries as depguard rules in its own golangci-lint
config (`.golangci.yml`, `.golangci.yaml`, `.golangci.toml` or `.golangci.json` at the root) now
gets a `depguard` row in the first `.aletha/gate.json` that `aletha init` writes (and `aletha
update` renders), right after `go-test`. The row runs depguard alone with the repository's rules
and is red while an import crosses a rule. Its `fix` names the pinned golangci-lint install and
what to do when the config declares no depguard rule.

## Changes

- `init` on a Go root (`go.mod` or `go.work`) with one of the four config names writes
  `{"id":"depguard","run":"packages=$(go list -mod=readonly -deps -f '{{if .Module}}{{if .Module.Main}}{{.Dir}}{{end}}{{end}}' ./...) && go run -mod=readonly github.com/golangci/golangci-lint/v2/cmd/golangci-lint run --enable-only depguard --issues-exit-code 1 $packages",…}`,
  phase `exec`. It runs golangci-lint the same way as the Go ratchet step from #823: the version
  the `tool` directive pins, built from the module cache, over every package of the module.
- The `fix` names the install
  `go get -tool github.com/golangci/golangci-lint/v2/cmd/golangci-lint@<version>` (pinned in
  `go.mod` and `go.sum`). It says to fix a crossing import at the import, and that a changed rule
  changes the protected golangci-lint config.
- A config without depguard rules is red: depguard then uses its default rule `Main`, which allows
  only the standard library. The `fix` and `docs/architecture/init-gate.md` say to declare the
  boundaries under `linters.settings.depguard.rules`.
- A Go root without one of the four files, and a non-Go root with one, get no row.
- The `init` drive checks a Go root with `.golangci.yml` and a uv root with `.golangci.yml`.

## After merge

none

## Risks and deviations

- The `run` differs from the ticket's first draft (`go tool golangci-lint run --enable-only
  depguard ./...`). `go tool` would build from an unprotected `vendor/` folder, and `./...` skips
  `_`, `.` and `testdata` folders. I checked by hand: with a rule on `_hidden/`, which `main`
  imports, `./...` reported `0 issues` and the row's run reported the import.
  `--issues-exit-code 1` keeps a finding red when the config sets `run.issues-exit-code: 0` (checked).
  The issue's Goal was edited to match; the proof criteria are unchanged.
- The row is pass or fail, with no baseline: an import the rules already deny is red from the
  start.
- These hide an import and stay green, checked with golangci-lint v2.15.0: `//nolint:depguard`
  or a bare `//nolint` on the import line, and a `// Code generated … DO NOT EDIT.` header (unless
  the config sets `linters.exclusions.generated: disable`). Source files are not protected. The
  comment stands in the diff, and the `ratchet` row's `godox` counts it as a new finding.
- These loosen the rules on purpose and stay green: a rule whose `files` match nothing, or a
  `linters.exclusions.rules` entry for depguard. Both live in the config, which is protected
  (`**/.golangci.*`).
- The row runs in phase `exec`, not `static` as the ticket proposed. It reads the repository's own
  config, and that config can name `goplugin` custom linters. golangci-lint opens each of them,
  which runs the plugin's code, even under `--enable-only depguard`, and the plugin's `.so` is not
  protected. The review reproduced this. So the PR workflow's static judge does not run the row:
  a PR that crosses a rule passes that check, and the stop hook and the pre-push gate catch it.
  `docs/architecture/init-gate.md` lists this among the row's limits.
- I added `packages/core/src/lint-preset-rows.ts` to the ticket's Scope. It now exports the
  golangci-lint command and install that the row and the ratchet step share.

## Untested until merge

- By hand with golangci-lint v2.15.0 and Go 1.27.5 on macOS: I ran `aletha init` on a module with
  a depguard rule, then `aletha gate run --only depguard`. It was red with the `fix` while
  `app/domain` imported `app/infra`, and green once the import was gone. The proofs check the
  written rows; they do not install Go.
