## Summary

The ticket asked for the workflow file a user's repository installs to get the three Aletha check runs on a pull request (H-2). There is now a pure function `renderGateWorkflow` in `@aletha/core` and the command `aletha gate workflow --cli "<command line>" [--install "<command>"]` that prints the file. On the orchestrator's decision the file has two jobs instead of the ticket's one, so that code from a pull request never runs in a job whose token can write. Nothing in this repository's own CI changes, and nothing here runs on GitHub Actions: the file is tested as data. The file is usable in a repository once `gate publish` (#467) is merged, because it calls it.

## Changes

- `aletha gate workflow --cli "…"` prints a workflow named `aletha` that runs on `pull_request` and has the jobs `judge` and `publish`.
- `judge` has `contents: read` only: it checks out the pull request into `pr/` and the default branch into `base/`, runs the static gate from `base/` against `../pr`, and uploads the results file as an artifact named after the run attempt, also after a red gate.
- `publish` has `contents: read` and `checks: write`: it checks out the default branch only, downloads that attempt's artifact into a directory of its own and runs `gate publish`; it never checks out, installs or reads `pr/`, and its last step is the only `run:` step in the file that is handed the token.
- `--cli` is required and has no default; with `--install "…"` the file runs that command in `base/` and `pr/` in `judge` and in `base/` in `publish`, without it there is no install step.
- An `--install` that names neither `--ignore-scripts` nor `--mode=skip-build` is refused, so that the flag cannot be left out by mistake for the install in the pull request's tree.
- An input that is blank, holds a character outside printable ASCII, or holds `${{` is refused with `gate workflow: <key>: <message>` on stderr and exit 1; a command YAML would read differently is printed single-quoted.
- All four actions are pinned by commit SHA; the file's header comment and the new `docs/architecture/gate-workflow.md` say what a pull request from a fork gets: a read-only token, so no check runs.
- New feature map and driver `gate-workflow`; the maps `gate-codeowners` and `gate-protected-paths` got a note and a new date because they cover `packages/cli/src/gate/index.ts`, where the command is registered.

## After merge

none

## Risks and deviations

- Deviation from the ticket text, decided by the orchestrator after the first review: two jobs (`judge`, `publish`) with an artifact between them instead of one job `aletha-gate`.
- Proof criterion P1 changed: the publishing line now reads `--results "$RUNNER_TEMP/aletha-gate-results/aletha-gate.json"`, because `publish` unpacks the artifact into a directory of its own (review finding: unpacked into the temp directory itself, a forged artifact could write beside the runner's files of the job that holds the token).
- What the two jobs close: code from the pull request never runs in a job that holds a token with `checks: write`, so it cannot create or overwrite other check runs (for example a required check of another name) or use the token otherwise.
- What they do not close: code that gets to run in `judge` (a changed dependency's code that a static check loads, a tool configuration file, an install that runs scripts after all) can still forge the results file, and the forged verdicts are published. The three check runs are only as trustworthy as the repository's protection of what `judge` executes: `protectedPaths` for manifests, the lockfile, the package manager's configuration, the tool configuration and the workflow files. This is in `docs/architecture/gate-workflow.md` under "Still exposed".
- The pinned actions `actions/checkout` and `actions/setup-node` take the job's token by default, also in `publish`, where it can write check runs; the file itself hands the token to the publishing step only.
- The `--ignore-scripts` refusal reads the command's text only: it knows neither the package manager nor where the word stands (`npm ci --ignore-scripts && npm rebuild` passes), and a wrapper script or a setting in a file the install reads can still turn lifecycle scripts on.
- Re-running only the job `publish` publishes nothing, because the artifact is named after the run attempt; re-run all jobs. This keeps a re-run from publishing what an earlier attempt judged.
- Scope gained three files after `start`: `docs/architecture/check-runs.md`, a comment in `packages/core/src/gate-config.ts` and with it the feature map `gate-run`. All three came with #465 and said that judging and publishing are one job (review finding).
- New action: `actions/download-artifact`, pinned to the commit of its tag `v8.0.2` (read from GitHub's API on 2026-11-25). No workflow of this repository uses it, so the test checks that pin by form only, not against a pin of this repo.
- Not in the ticket text: a command that YAML would not read back as written (for example one holding `: ` or a `#` after a space) is printed as a single-quoted YAML scalar instead of a plain one.
- The file names `gate publish` (#467, not built). Ticket #467 was edited to the two-job shape and gained three checks the publisher makes on a results file it does not trust (size, schema, exactly the three names). #467 runs the printed lines against a stub and may correct the renderer.
- Scope gained two lines before `start`: the feature maps `gate-codeowners` and `gate-protected-paths`, whose `covers` include `packages/cli/src/gate/index.ts`.
- The export line in `packages/core/src/index.ts` sits after the `evidence-artifacts.ts` exports, not in alphabetical position, as the orchestrator asked, so that this wave's PRs do not conflict there.
- On a pull request from a fork `publish` cannot create check runs; whether that job then ends red is decided by `gate publish` in #467.

## Untested until merge

- The rendered workflow has never run on GitHub Actions. Only read from GitHub's documentation and from the two artifact actions' source at the pinned commits: that the runner accepts the file; that `publish` runs after a failed `judge` and finds the artifact of its attempt; that a download of a missing artifact fails the job; that `upload-artifact` v7.0.2 and `download-artifact` v8.0.2 work together with these inputs, a path under the runner's temp directory and an expression in the name; that the file lands at `aletha-gate-results/aletha-gate.json`; that `checks: write` is enough for `gate publish`; what a fork's pull request shows; and that a Dependabot pull request gets `checks: write` through the job's `permissions`.
- The tests ran on macOS only, once with `CI=true` and without `GH_TOKEN` and `GITHUB_TOKEN`; no Linux runner has run them.
