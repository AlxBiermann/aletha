## Summary

The ticket asked for the workflow file a user's repository installs to get the three Aletha check runs on a pull request (H-2). There is now a pure function `renderGateWorkflow` in `@aletha/core` and the command `aletha gate workflow --cli "<command line>" [--install "<command>"]` that prints the file. Nothing in this repository's own CI changes, and nothing here runs on GitHub Actions: the file is tested as data. The file is usable in a repository once `gate run --results` (#465) and `gate publish` (#467) are merged, because it calls both.

## Changes

- `aletha gate workflow --cli "…"` prints a workflow named `aletha` that runs on `pull_request`, checks out the pull request into `pr/` and the default branch into `base/`, runs the static gate from `base/` against `../pr`, and then publishes the check runs from `base/`.
- `--cli` is required and has no default; with `--install "…"` the file runs that command first in `base/` and then in `pr/`, without it there is no install step.
- The token is in the publishing step's `env` only; the job has `contents: read` and `checks: write` at job level and nothing else; both checkouts set `persist-credentials: false`; both actions are pinned by commit SHA (the pins of this repo's `gate.yml`).
- The publishing step runs after a red gate and not after a cancel (`if: ${{ !cancelled() }}`).
- An input that is blank, holds a character outside printable ASCII, or holds `${{` is refused with `gate workflow: <key>: <message>` on stderr and exit 1; a command YAML would read differently is printed single-quoted.
- The file's header comment and the new `docs/architecture/gate-workflow.md` say what a pull request from a fork gets: a read-only token, so no check runs.
- New feature map and driver `gate-workflow`; the maps `gate-codeowners` and `gate-protected-paths` got a note and a new date because they cover `packages/cli/src/gate/index.ts`, where the command is registered.

## After merge

none

## Risks and deviations

- Scope gained two lines before `start`: the feature maps `gate-codeowners` and `gate-protected-paths`. Their `covers` include `packages/cli/src/gate/index.ts`, so `map-drift` requires them to change with it.
- Not in the ticket text: a command that YAML would not read back as written (for example one holding `: ` or a `#` after a space) is printed as a single-quoted YAML scalar instead of a plain one. Without it such a command would be cut or would break the file.
- The file names `gate run --results` (#465, PR #473 open) and `gate publish` (#467, not built). Until both are merged the printed file does not work in a repository. #467 runs the two printed lines against a stub and may correct the renderer.
- The ticket's shape is one job, and the reviewer found its limit: the steps share one runner, so the step split keeps the token from what the gate reads, but not from pull-request code that gets to run in the `Install pr/` step or the gate step. Such code could forge the results file or run inside the publishing step with the token (`checks: write`). The file is therefore only as safe as the repository's `protectedPaths` (the install's inputs such as `.npmrc`, `.pnpmfile.cjs`, `package.json` and the lockfile, the static checks' configuration, the workflow files). This is written in `docs/architecture/gate-workflow.md` under "Still exposed". A two-job shape, where the publishing job never checks out the pull request, would close it; it is not built and no ticket was filed.
- On a pull request from a fork the publishing step cannot create check runs; whether the job then ends red is decided by `gate publish` in #467.
- The exported type `GateWorkflowOptions` was dropped after the review (no importer); `aletha init` can take the type from the function.

## Untested until merge

- The rendered workflow has never run on GitHub Actions: that the runner accepts the file, that `checks: write` is enough for `gate publish`, what a fork's pull request shows, and that a Dependabot pull request gets `checks: write` through the job's `permissions` are only read from GitHub's documentation.
- The tests ran on macOS only, once with `CI=true` and without `GH_TOKEN` and `GITHUB_TOKEN`; no Linux runner has run them.
