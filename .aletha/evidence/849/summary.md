## Summary

This adds Go discovery, smoke and dependency auditing to `fixtures` before #844 adds the Go app. A new Go fixture must have both module files and pass a checksum check before its smoke runs. The audit checks packages imported by the app and its Go tools, even when the app itself uses only the standard library. [This branch’s fixture CI](https://github.com/AlxBiermann/aletha/actions/workflows/fixtures.yml?query=branch%3Aagent%2F849-fixtures-workflow-the-go-web-fixture-bui+event%3Apull_request) covers the existing fixtures, not `go-web`.

## Changes

- Discovery checks the sparse checkout against Git’s index. It refuses missing, mixed or linked projects, a missing Go version and nested Go modules that the audit would skip. JavaScript, Python and Cargo keep their existing routes.
- Both Go jobs use the gate workflow’s `actions/setup-go` pin, the fixture’s `go.mod`, no token and no shared cache. They disable ambient Go configuration, workspaces and automatic toolchain switching.
- `go mod download -json` must leave both files unchanged and report archive and manifest hashes already in `go.sum`. Only then can `node smoke.mjs` run. It must exit zero with `smoke ok: ` and the fixture name on the last line.
- The audit installs [govulncheck v1.11.0](https://proxy.golang.org/golang.org/x/vuln/@v/v1.11.0.mod) outside the checkout. The `./... tool` scan includes transitive imports of the [tools declared in go.mod](https://go.dev/doc/go1.24#tools). It reports findings separately from a missing scanner, failed package load or unavailable database. Both outcomes fail.
- The Go and Cargo tests share the same scratch Git, matrix and shell harness. All Cargo assertions remain. After dropping an unnecessary reference to the real Node binary from the harness, the three complete workflow test files and `tools/lib/bundle-callers.test.mjs` passed all 139 tests, including 14 Go discovery cases and 24 Go job cases. The bundle caller safeguard is unchanged.

## After merge

none

## Risks and deviations

- Scope was expanded before editing to extract `tools/ci/fixtures-workflow.mjs` from `tools/ci/fixtures-cargo.test.mjs` and register that exact helper as `support` in protected `tools/gate/checks/dead-code.json`. Its exports are checked as test code. No fixture, policy or baseline changed.
- The scanner requires Go 1.26 or later. Package-level findings do not require proof that a vulnerable function is called. The job rejects `replace` and `ignore` directives and uses read-only module mode rather than PR-supplied vendored code.
- On a temporary local module with Go 1.27.5, download succeeded with a missing archive checksum and did not update `go.sum`. The new check rejected it; restoring the line let the real smoke step pass. The real audit step was green for a standard-library app and reported GO-2026-5970 and GO-2022-1059 after adding `golang.org/x/text/cmd/gotext@v0.3.7` solely as a tool.

## Untested until merge

No Go job runs on this PR. After this support merges, #844 must link the real `fixtures (go-web)` and `audit (go-web)` runs before owner approval. The linked CI run here tests discovery and both jobs for each existing fixture.
