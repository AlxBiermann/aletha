## Summary

The ticket asked the generated pull-request workflow to set up the toolchain of a repository's build tools, starting with Go, and `aletha gate workflow` to read them from a root. With `--root <dir>`, a Go repository's judging job now gets a pinned `actions/setup-go` step right after Node 24, with its cache off, and runs `go mod download` in `pr/` before the gate. The publishing job, which holds `checks: write`, stays byte for byte the same.

## Changes

- `renderGateWorkflow` takes `buildTools` and `rootEntries`. A new table `TOOLCHAINS` in `packages/core/src/gate-workflow.ts` has one row per build tool. So far only `go` has steps: `actions/setup-go@d8cbb80… # v7.1.0`, `go-version-file: pr/go.mod` (`pr/go.work` when the root has only `go.work`), `cache: false`, and `go mod download`.
- In `judge` only: one setup step per distinct action after Node 24, and one `Install pr/ (<tool>)` step after the `--install` steps, before the gate. `publish` has no toolchain step.
- A build tool id the table does not know is refused, and so is an id named twice. The refusal names the id, and for an unknown one it lists the known ids.
- `aletha gate workflow --root <dir>` takes the build tools that `aletha init detect` finds from the names in `<dir>`. It refuses a `<dir>` that is not a directory (`gate workflow: --root: <dir> is not a directory`). It also refuses rival Python lockfiles, with the detection's own message. A root with no build tool, or only tools that have no row yet, gets the same file as without `--root`.
- Updated `docs/architecture/gate-workflow.md`: build tools, token, pins, and the version files a repository must protect. Also updated the `gate-workflow` feature map and its driver, which now drives a new fixture `fixtures/gate-workflow/go`.

## After merge

none

## Risks and deviations

- `buildTools` is typed as `string[]` and checked at runtime against the build tool table. A build tool the detection knows but that has no toolchain row yet (Maven, Gradle, Cargo, Python, Composer) adds no step and is not refused. That way `--root` works on those roots now, and their rows follow in their own tickets.
- `--root` runs the detection on the root's names only. A root with `package.json` and both `uv.lock` and `poetry.lock` is refused here, while `aletha init detect` only lists both tools for such a root.

## Untested until merge

- Nothing ran on GitHub Actions. The file is checked as data, and what `actions/setup-go` does with `go-version-file` and `cache: false` comes from its documentation at the pinned tag.
