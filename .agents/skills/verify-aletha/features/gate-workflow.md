---
covers:
  - "packages/core/src/gate-workflow*"
  - "packages/cli/src/gate/workflow*"
last_verified: 2026-11-25
status: verified
---

# gate workflow

## Sub-features

- Prints the pull-request workflow a repository installs as `.github/workflows/aletha.yml` to get the check runs `aletha/guardrails`, `aletha/evidence` and `aletha/feature-map` (H-2): the text on stdout, exit 0. The same options give the same bytes; the command reads no file and no environment.
- `--cli "<command line>"` is required and has no default: it is how the default branch's checkout starts the aletha CLI (`node tools/vendor/aletha.mjs` in this repo). The file uses it twice, in the gate step (`gate run --phase static --root ../pr --results "$RUNNER_TEMP/aletha-gate.json"`) and in the publishing step (`gate publish --results "$RUNNER_TEMP/aletha-gate.json" --sha "$HEAD_SHA"`), both with `working-directory: base`.
- `--install "<command>"` is optional: with it the file has two more steps before the gate, the command with `working-directory: base` and then with `working-directory: pr`; without it the file has no install step.
- The fixed part of the file: `name: aletha`, trigger `pull_request` only, top-level `permissions: contents: read`, one job `aletha-gate` named `aletha/gate` with `contents: read` and `checks: write`, the pull request checked out into `pr/` and the default branch into `base/` (both `persist-credentials: false`), Node 24, both actions pinned by commit SHA with the tag in a trailing comment. Only the publishing step has an `env` (`GITHUB_TOKEN`, `HEAD_SHA`) and an `if` (`${{ !cancelled() }}`). The header comment says what a pull request from a fork gets: a read-only token, so no check runs.
- A command that YAML would not read back as written (it holds `: ` or `#` after a space, starts with a quote or another indicator, ends with a space or a colon, or is a YAML word such as `true`) is printed single-quoted, so the step runs exactly the given text.
- Refusals, each as `gate workflow: <key>: <message>` on stderr with exit 1 and nothing on stdout, one line per problem, `cli` before `install`: `must not be blank`; `must hold printable ASCII only, found \uXXXX` (so no line break and no tab); `must not contain ${{ (Actions would evaluate it inside the script)`.
- A missing `--cli` and an unknown option are refused by the option parser (`error: required option '--cli <command line>' not specified`, `error: unknown option '--x'`), exit 1.

## How to get to it (user POV)

From any directory, run `aletha gate workflow --cli "node tools/vendor/aletha.mjs" --install "corepack enable && pnpm install --frozen-lockfile --ignore-scripts" > .github/workflows/aletha.yml` with the two commands of your repository, commit the file on the default branch, and make the check runs required in the branch rules once `aletha gate publish` (#467) exists. During development the command is `node packages/cli/src/bin.ts gate workflow`. A user sees the YAML text, or one line per refused input.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs gate-workflow`. It needs no fixture and runs the CLI in an empty `aletha-verify-*` temp directory. It asserts: with this repo's `--cli` and a pnpm `--install`, exit 0 and the output holds the trigger and both permission blocks, the install command under `working-directory: base` and under `working-directory: pr`, the gate line, the token `env` and the publishing line; with `--cli` alone, exit 0 and the gate step directly follows its name and `working-directory: base`; an Actions expression in `--cli`, a blank `--install` and a line break in `--cli` each exit 1 with exactly their one refusal line; and `--install` without `--cli` exits 1 naming the required option.

## Gotchas

- The file as data (shape, permissions, the token in one step, pins, the `actions-pinned` grammar, the publishing step's condition) is asserted in `packages/cli/src/gate/workflow.test.ts` with Stage 0's readers (`tools/ci/workflow-yaml.mjs`, `tools/ci/workflow-expr.mjs`, `tools/gate/checks/actions-pinned.mjs`), loaded by URL; the driver only shows the text a user gets. Nothing here runs on GitHub Actions.
- The two pins are constants in `packages/core/src/gate-workflow.ts`; the test requires them to be lines of this repo's `.github/workflows/gate.yml`. A pin update there makes the test red until the constants follow.
- `gate run --results` comes with #465 and `gate publish` with #467: this command prints both command lines and runs neither, so the file works in a repository only with a CLI that has both.
- An option value is one shell word: quote the command line (`--cli "node tools/vendor/aletha.mjs"`), or the option parser takes the second word as an unexpected argument.
- `--cli` must be a command prefix its arguments can follow: the file appends ` gate run …` and ` gate publish …` to it as text. A value ending in a shell comment or operator (`node x.mjs #`, a trailing `;` or `||`) renders a valid file whose steps start the CLI without those arguments; no check runs are published then.
- `$` is not refused: `"$RUNNER_TEMP"`-style shell variables in a command are the user's own. Only `${{` is, because Actions replaces it before the shell starts.
