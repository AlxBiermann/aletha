---
covers:
  - "packages/core/src/gate-workflow*"
  - "packages/cli/src/gate/workflow*"
last_verified: 2026-12-06
status: verified
---

# gate workflow

## Sub-features

- Prints the pull-request workflow a repository installs as `.github/workflows/aletha.yml` to get the check runs `aletha/guardrails`, `aletha/evidence` and `aletha/feature-map` (H-2): the text on stdout, exit 0. The same options give the same bytes; the command reads no file and no environment.
- `--cli "<command line>"` is required and has no default: it is how the default branch's checkout starts the aletha CLI (`node tools/vendor/aletha.mjs` in this repo). The file uses it twice, in the gate step of the job `judge` (`gate run --phase static --root ../pr --results "$RUNNER_TEMP/aletha-gate.json"`) and in the publishing step of the job `publish` (`gate publish --results "$RUNNER_TEMP/aletha-gate-results/aletha-gate.json" --sha "$HEAD_SHA"`), both with `working-directory: base`.
- `--install "<command>"` is optional: with it `judge` runs the command with `working-directory: base` and then with `working-directory: pr` before the gate, and `publish` runs it with `working-directory: base` only; without it the file has no install step.
- The fixed part of the file: `name: aletha`, trigger `pull_request` only, top-level `permissions: contents: read`, and two jobs. `judge` (`aletha/judge`, `contents: read` only) checks out the pull request into `pr/` and the default branch into `base/` (both `persist-credentials: false`), sets up Node 24, runs the gate and uploads the results file as the artifact `aletha-gate-results-${{ github.run_attempt }}`, also after a red gate. `publish` (`aletha/publish`, `needs: judge`, `if: ${{ !cancelled() }}`, `contents: read` and `checks: write`) checks out the default branch only, downloads the artifact of the same attempt into the directory `$RUNNER_TEMP/aletha-gate-results` and publishes; it has no step that checks out, installs or names `pr/`. The four actions are pinned by commit SHA with the tag in a trailing comment. Only the publishing step has an `env` (`GITHUB_TOKEN`, `HEAD_SHA`). The header comment says what a pull request from a fork gets: a read-only token, so no check runs.
- A command that YAML would not read back as written (it holds `: ` or `#` after a space, starts with a quote or another indicator, or ends with a space or a colon) is printed single-quoted, so the step runs exactly the given text.
- Refusals, each as `gate workflow: <key>: <message>` on stderr with exit 1 and nothing on stdout, one line per problem, `cli` before `install`: `must not be blank`; `must hold printable ASCII only, found \uXXXX` (so no line break and no tab); `must not contain ${{ (Actions would evaluate it inside the script)`; and for `install` only, when it holds neither `--ignore-scripts` nor `--mode=skip-build` as a word of its own, `must switch lifecycle scripts off (--ignore-scripts, or --mode=skip-build for Yarn 2+): the judging job runs it in the pull request's tree`.
- A missing `--cli` and an unknown option are refused by the option parser (`error: required option '--cli <command line>' not specified`, `error: unknown option '--x'`), exit 1.

## How to get to it (user POV)

From any directory, run `aletha gate workflow --cli "node tools/vendor/aletha.mjs" --install "corepack enable && pnpm install --frozen-lockfile --ignore-scripts" > .github/workflows/aletha.yml` with the two commands of your repository, commit the file on the default branch, and make the check runs required in the branch rules once `aletha gate publish` (#467) exists. During development the command is `node packages/cli/src/bin.ts gate workflow`. A user sees the YAML text, or one line per refused input.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs gate-workflow`. It needs no fixture and runs the CLI in an empty `aletha-verify-*` temp directory. It asserts: with this repo's `--cli` and a pnpm `--install`, exit 0 and the output holds the trigger, the two jobs with their permission blocks, the install command under `working-directory: base` and under `working-directory: pr`, the gate line, the artifact's name in the upload and in the download, the token `env` and the publishing line; that the text before the `publish` job has no write permission and no token, and the text of the `publish` job has `checks: write` and no checkout, working directory or path of `pr/` (for both renderings); with `--cli` alone, exit 0 and the gate step directly follows its name and `working-directory: base`; an Actions expression in `--cli`, a blank `--install`, an `--install` without `--ignore-scripts` and a line break in `--cli` each exit 1 with exactly their one refusal line; and `--install` without `--cli` exits 1 naming the required option.

## Gotchas

- The file as data (the two jobs, permissions, no job with both a write permission and the pull request's tree, the token in one step, pins, the `actions-pinned` grammar, the conditions) is asserted in `packages/cli/src/gate/workflow.test.ts` with Stage 0's readers (`tools/ci/workflow-yaml.mjs`, `tools/ci/workflow-expr.mjs`, `tools/gate/checks/actions-pinned.mjs`), loaded by URL; the driver only shows the text a user gets. Nothing here runs on GitHub Actions.
- The four pins are constants in `packages/core/src/gate-workflow.ts`; the test requires three of them to be lines of this repo's `.github/workflows/`. A pin update there makes the test red until the constants follow. `actions/download-artifact` has no user in this repo: its pin is checked by form only and is updated by hand, together with `upload-artifact`.
- The two jobs keep pull-request code away from the token; they do not make the three verdicts unforgeable. Code that gets to run in `judge` can write the results file. What a repository must protect for that is in `docs/architecture/gate-workflow.md`, "Still exposed".
- The `--ignore-scripts` refusal reads the command's text only: `npm ci --ignore-scripts=false` is refused, but `npm ci --ignore-scripts && npm rebuild`, `npm ci # --ignore-scripts` and a wrapper script that installs with scripts are not.
- The artifact's name ends in the run attempt: re-running only `publish` finds no artifact of the new attempt and publishes nothing; re-run all jobs.
- The file hands the token to one `run:` step. `actions/checkout` and `actions/setup-node` take the job's token by the default of their `token` input, in both jobs.
- `gate run --results` comes with #465 and `gate publish` with #467: this command prints both command lines and runs neither, so the file works in a repository only with a CLI that has both.
- An option value is one shell word: quote the command line (`--cli "node tools/vendor/aletha.mjs"`), or the option parser takes the second word as an unexpected argument.
- `--cli` must be a command prefix its arguments can follow: the file appends ` gate run …` and ` gate publish …` to it as text. A value ending in a shell comment or operator (`node x.mjs #`, a trailing `;` or `||`) renders a valid file whose steps start the CLI without those arguments; no check runs are published then.
- `$` is not refused: `"$RUNNER_TEMP"`-style shell variables in a command are the user's own. Only `${{` is, because Actions replaces it before the shell starts.
