## Summary

The ticket asked for Aletha's own rules for Go, as ast-grep rules next to the Python ones. A Go
repository now gets three findings from `aletha rules`: comments that are not Go toolchain
directives, `time.Sleep`, and test skips outside an `if`. The findings land in the SARIF log that
`aletha ratchet check --sarif` judges, and an `// ast-grep-ignore` in a `.go` file is counted as a
suppression like in Python.

## Changes

- `go/no-comments` reports every comment, `//nolint` included; it allows `//go:<name>`, `//line `,
  cgo's `//export <name>` and the `// Code generated … DO NOT EDIT.` marker.
- `go/no-imperative-timers` reports `time.Sleep`, also through `import t "time"` and
  `import . "time"`; `select` with `time.After` and `context.WithTimeout` pass.
- `go/no-flake-workarounds` reports `Skip`, `Skipf` and `SkipNow` in a function with a
  `*testing.T`, `*testing.B`, `*testing.F` or `testing.TB` parameter unless inside an `if`.
- Each rule has ast-grep rule tests (`valid` and `invalid` cases) and the fixture
  `fixtures/rules/go/`, which `rules.test.ts` scans for SARIF and the message contract.
- `.go` files are scanned for `ast-grep-ignore`, so a hidden finding still raises the ratchet.
- The `rules` feature map, its driver and the "Rules per language" table in
  `docs/architecture/stack-packs.md` cover Go.

## After merge

none

## Risks and deviations

- Two files outside the original Scope, added to the issue openly: `packages/cli/src/rules/suppressions.ts`
  (Go's `.go` extension; a test holds every rules folder to an entry there) and
  `packages/cli/src/rules/ast-grep/utils/go/time-sleep.yml` (the `time.Sleep` check as a utility,
  as `utils/python/` holds the Python module checks).
- A skip inside a `switch` case is reported as unconditional, since the ticket allows only an
  `if`; a test that skips per `runtime.GOOS` in a `switch` must write it as an `if`.
- Not seen: a stored `time.Sleep` value, a bare `<-time.After(d)`, skips through a testify suite
  (`s.T().Skip()`); the table in `stack-packs.md` lists these.

## Untested until merge

none
