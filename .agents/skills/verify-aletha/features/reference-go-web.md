---
covers:
  - "fixtures/reference/go-web/**"
last_verified: 2026-12-21
status: verified
---

# reference-go-web

## Sub-features

- Go's `net/http` serves the same `Aletha reference app` as the JavaScript fixtures, with a
  counter, todos, the empty-input alert and a `Dark mode` setting in `localStorage`. The page,
  script and styles are embedded in the binary; any other path answers `404`.
- `GET /api/health` answers `200`, `application/json`, `{"ok":true}` from the server.
- One Go module without a dependency of its own: `cmd/web` starts the server, `internal/web` holds
  the routes and static files, `internal/domain` the health rule and a tested mirror of the page's
  todo rule (`app.js` enforces it; the server keeps no todos). golangci-lint is a `tool` of the
  module and `.golangci.yml` holds the depguard rule that keeps `internal/domain` from `net/http`
  and from `internal/web`, so `aletha init` activates the Go preset. No JavaScript manifest or
  Aletha files.

## How to get to it (user POV)

In `fixtures/reference/go-web`, run `go mod download`, then `go run ./cmd/web -addr 127.0.0.1:0`. It
prints `reference-web listening on http://127.0.0.1:<port>` on a free port (`127.0.0.1:8080` without
`-addr`). Open that address, click `Count: 0`, submit `New todo` with Enter or `Add`, check
`Dark mode` and reload. Only the theme persists. `curl <address>/api/health` reads the Go route. Stop
with Ctrl+C. `node smoke.mjs` runs its own server through `go run`, checks both responses without a
browser and ends with `smoke ok: go-web`.

## Driving it with the CLI harness

After `go mod download` in the fixture and
`pnpm exec playwright install --only-shell --no-remove chromium`, run
`node .agents/skills/verify-aletha/scripts/drive.mjs reference-go-web` from the repo root. The
driver's doctor checks that `go` runs and that everything the module's tool imports is in the module
cache (with `GOPROXY=off`, so it downloads nothing) before starting anything, and names
`go mod download`. The smoke reads the address from the server's ready line. After the HTTP checks,
`aletha drive web` opens the page in its own session. The driver checks the heading, controls and
`reference app ready` console message without errors or warnings; one click raises `Count: 0` to
`Count: 1`; an empty Add shows `Enter a todo first` without adding an item; Enter adds `Buy milk` and
clears the alert; Add appends `Walk dog`. The page turns from white to charcoal, and the checked box
and background survive `reload`, unlike the counter and todos. A second session opens `/api/health`
and reads `{"ok":true}` as the browser shows it. The driver closes each session, checks the browser
list and waits until neither `go run` nor the server holds its output.

In a fresh git copy, the driver runs this checkout's `init`, runs the printed baseline command (0
violations) and commits it as the base ref. The generated `go-test`, `ratchet` and `depguard` rows
pass. A function with five parameters in `internal/domain` turns `ratchet` red with
`golangci-lint/revive` and `max 4 but got 5` while `depguard` stays green; an import of `net/http`
there turns `depguard` red with `import 'net/http' is not allowed from list 'domain'`.

## Gotchas

- `go run` starts the server as a child and does not pass SIGTERM on: a signal to `go` alone leaves
  the server running. The smoke starts both in a process group of their own and signals the group.
- The module's `go.sum` holds golangci-lint's whole tree (it is the `tool`), though the app imports
  only the standard library. The first `ratchet` run compiles golangci-lint into Go's build cache.
- The Go preset's rules count every comment (`go/no-comments`) but the toolchain's directives such as
  `//go:embed`: another comment in the sources makes the baseline non-zero.
- `drive.mjs doctor` checks the driver contract without needing Go. Clean proof replay checks `init`
  and the refusal without a toolchain, not the browser or golangci-lint.
