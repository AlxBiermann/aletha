## Summary

The ticket asked that a Go repository's pull-request workflow judges exactly the tree the pull request holds. Until now `aletha gate workflow --root <dir>` gave a Go root a `go mod download` step in `pr/`, and that command writes missing `go.sum` lines, so the gate could judge files the pull request does not have. A Go root now gets the pinned `actions/setup-go` step and no install step: the gate step follows directly. The publishing job is unchanged.

## Changes

- The `go` row of `TOOLCHAINS` in `packages/core/src/gate-workflow.ts` returns no install command; the `setup-go` step (`go-version-file`, `cache: false`) stays as it is.
- `docs/architecture/gate-workflow.md` says why the Go row has no install step, next to the Cargo row without `Cargo.lock`, and that the gate's own `go` commands fetch modules.
- Tests, the `gate-workflow` driver and its feature map now expect no `Install pr/ (go)` step. The CLI test with every toolchain row still has `Install pr/ (cargo)`, since `Cargo.lock` is among the names it renders with.

## After merge

none

## Risks and deviations

- Without the download step, the gate's static checks fetch Go modules the first time a `go` command needs them, inside that check's own run. Under the default `-mod=readonly`, a `go.mod` with no matching `go.sum` line now fails that check instead of being fixed in the background. That is the intended behaviour: the pull request must hold its own `go.sum`.

## Untested until merge

- Nothing ran on GitHub Actions. The file is checked as data only. The `go mod download` behaviour comes from a local try with Go 1.24.4 (#709's review), not from a runner.
