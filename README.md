# Aletha

Aletha is the trust layer between a coding harness and the merge button. It turns a repository into
a place where coding agents prove their work: deterministic gates decide what merges, a change is
done only when a re-runnable proof says so, and more autonomy is unlocked by measured numbers, not
by a setting.

Aletha has no model and no agent of its own. It works with the harness a team already uses (Claude
Code, Cursor, Codex, omp). Its files live in the repository for a team, or in a
[local folder](#local-mode-one-developer-no-github) for one developer.

> **Status: pre-release.** From `v0.1.0` on, Aletha installs from npm: `npx aletha init` in your
> repository (see [Install](#install)). A version tag publishes the packages `aletha` and
> `eslint-plugin-aletha`; until `v0.1.0` is on npm, the CLI runs from a checkout, see
> [Local usage](#local-usage). This repository is built by agents under the process it ships.

## Why

Agents write code faster than a team can check it. Without verification, more agents mean more to
review, not more that is merged:

- **Review is the bottleneck.** People read diffs instead of seeing the result.
- **Agents copy what they find.** One workaround in the codebase becomes the template for the next
  ten.
- **Corrections land as prose.** Rules written into `AGENTS.md` are followed unreliably, and
  nothing enforces them.
- **Parallelism comes before trust.** Many agents on a loop that produces slop produce more slop.

Aletha fixes the order: verification and guardrails first, parallelism and auto-merge second. The
order follows Lauren Tan's talk
[All Code Is Slop (Except Mine)](https://ai.engineer/talks/O_zcc6Xl12g-all-code-is-slop-except-mine);
the [product spec](docs/prd.md) (in German) has the reasoning and the sources.

## How it works

A change moves from a ticket to the main branch through the same steps, whoever writes it:

```mermaid
flowchart LR
  T[Ticket with proof criteria] --> W[Agent works on a branch]
  W --> S{Stop gate}
  S -- red --> W
  S -- green --> E[Proofs captured]
  E --> R[Second agent reviews]
  R --> C{CI judges with main's gate}
  C -- red --> W
  C -- "green, allowed paths" --> M[Merged by itself]
  C -- "green, protected paths" --> H[Code owner merges]
  M -. "reverts, review findings" .-> L[Corrections become checks]
```

| Step        | What happens                                                                                                                                                                                                                                                                                                       | Why                                                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| Ticket      | A ticket states its goal, the files it may change and its proof criteria, each one a command whose exit code proves it. The criteria are frozen when work starts.                                                                                                                                                  | "Done" is defined before the code exists, and the agent cannot move it.    |
| Stop gate   | The harness's stop hook runs the static checks. A session on a ticket branch cannot end on a red gate; after three red rounds the agent stops repairing and hands over to a human.                                                                                                                                 | An agent that reports success on a broken tree is the most common failure. |
| Evidence    | `aletha evidence run P1 "<claim>" -- <command>` records the command, its exit code and its transcript under `.aletha/evidence/<ticket>/`. CI runs every proof again on a clean checkout.                                                                                                                           | A proof nobody can re-run is a claim.                                      |
| Review      | A second agent reviews the diff against a checklist. Every blocker and major finding is fixed, ticketed or refused with a reason, on record.                                                                                                                                                                       | The author does not grade its own work.                                    |
| CI          | Two required jobs judge the pull request: `gate` runs the default branch's gate tools and policy over the PR's tree, `gate-exec` runs the PR's tests and proofs without a token.                                                                                                                                   | A pull request cannot loosen the gate that judges it.                      |
| Merge       | A PR that stays inside the paths agents may change (`agentPaths` in `.aletha/policy.json`) merges by itself when the checks are green. Gates, hooks, workflows, lint config, policy and agent instructions are protected paths and wait for the code owner.                                                        | Agents do not change their own gates.                                      |
| Corrections | Review findings, reverts and workaround comments are collected in `.aletha/corrections.jsonl`. A mistake seen twice becomes a class and gets a check in the lowest layer that can hold it: architecture, then types, lint, test, and prose last. The check must fail on the earlier mistake before it is accepted. | A rule without an enforcer is a defect.                                    |

In this repository `tools/ticket.mjs` drives the ticket steps, and some checks still run as scripts
under `tools/` while they move into the CLI
([This repo vs. the product](docs/architecture/this-repo.md)).

## Maturity levels

Autonomy is earned per repository. `aletha level` prints every criterion with its measured value
and the level the repository reaches.

| Level | Name     | Criteria                                                                          | Unlocks                                         |
| ----- | -------- | --------------------------------------------------------------------------------- | ----------------------------------------------- |
| 0     | Verified | the verify skill ran end to end; first PR with evidence merged                    | –                                               |
| 1     | Guarded  | presets in baseline mode; stop gate and required checks active                    | –                                               |
| 2     | Proven   | evidence share ≥ 90 %; ≥ 1 correction class enforced as a check; flake rate < 2 % | –                                               |
| 3     | Parallel | revert rate ≤ 2 % over 30 days                                                    | auto-merge on a path allowlist, parallel agents |
| 4     | Factory  | –                                                                                 | signal automations, release fuzzing             |

The demotion rule: back to level 2 when the revert rate over 30 days exceeds 2 % or the flake rate
rises above 2 %. `aletha level` reports when it holds; `aletha factory watch` switches auto-merge off
and says why in an issue. Protected paths stay with humans at every level. Details:
[maturity levels](docs/architecture/maturity-levels.md).

## What runs today

The MVP covers levels 0 to 2. Everything below runs from the sources in this repository.

| Module     | What it does                                                                                                                                                                                      | Commands and packages                                                             |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Verify     | A generated `verify-<app>` skill launches the app, drives real user paths in a browser and collects evidence. A feature map says what each path covers and goes red when code changes without it. | `aletha verify`, `aletha drive`, `aletha map`, `aletha evidence`, `aletha skills` |
| Guardrails | Lint presets for React, Electron, Node and tests whose messages name the fix; a baseline of existing violations that may only shrink.                                                             | `eslint-plugin-aletha`, `aletha ratchet`                                          |
| Loop       | The correction queue: record mistakes, collect them from history and GitHub reviews, find classes, prove a proposed check.                                                                        | `aletha correct`                                                                  |
| Gates      | Sets a repository up, runs the checks of `.aletha/gate.json`, stop hooks for Claude Code, Cursor, Codex and omp, the pull-request workflow, protected paths.                                      | `aletha init`, `aletha gate`, `aletha hook`, `aletha policy`                      |
| Cockpit    | Levels and metrics on the command line and as a page, the review queue with its evidence, a post-merge sample: revert rate, evidence share, flake rate, lead time, CI minutes.                    | `aletha level`, `aletha metrics`, `aletha cockpit`                                |
| Factory    | Built, off by default and not yet run on GitHub: auto-merge, its switch-off and auto-revert. Not built: signal automations and release fuzzing.                                                   | `aletha factory`                                                                  |

## Install

From `v0.1.0` on, one command in the repository Aletha should set up installs it (Node 24 or
newer):

```sh
npx aletha init
```

The files `init` writes call the CLI the package manager's way (`pnpm exec aletha`) and its ratchet
config imports `eslint-plugin-aletha`, so add the dev dependencies `init` prints in its next steps:
`aletha`, `eslint` and `eslint-plugin-aletha`, and `typescript-eslint` in a TypeScript repository,
for example `pnpm add -D aletha eslint eslint-plugin-aletha typescript-eslint`. A repository
without `package.json` (Cargo, Maven, Gradle, Python, Composer, Go) gets the pinned
`npx --yes aletha@<version>` of the `init` that ran instead, which needs Node 24 locally and in CI.
A tag `v<version>` on `main` publishes both
packages from GitHub Actions with npm provenance
([docs/architecture/release.md](docs/architecture/release.md)). Until `npm view aletha version`
prints `0.1.0` or newer, the names hold placeholder packages: use Local usage below.

## Local mode: one developer, no GitHub

Use local mode in a Git repository when you want verified branches without asking your team to
adopt Aletha. You need neither a remote nor CI. Start on the branch you want to work from.

1. Install the CLI with `npm install -g aletha` (from `v0.1.0`, see [Install](#install)).
2. Run `aletha init --local` in the repository. It installs hooks and the `aletha-local` pointer
   skill for harnesses whose user folders already exist. On a fresh machine, name the harness
   explicitly, for example `aletha init --local --harness claude`. Follow the printed steps:
   install the linter in the local folder and create the baseline when prompted, then use
   `create-verification-skill` to set up the app's verification skill and run the gate. If your
   harness uses a sandbox, allow it to write the local folder.
3. Write a Markdown file outside the work tree, starting with a `# Title` line followed by the
   requirement. Run `aletha task new <file>` with its path.
4. Ask your harness to use `aletha-local` to find `groom-task` and `work-task`. The first slices
   the requirement into Ready tasks with proof criteria. The second starts a task, implements it
   on its own branch and records the proofs. For changes beyond Markdown, `review-task` brings
   in a second agent to review the diff.

`aletha local path` prints the repository's folder under `~/.aletha/` (or `ALETHA_HOME`). It holds
the tasks, policy, gate, skills, proofs and reviews. Setup adds no files to the repository.

`aletha task done` requires a clean branch, checks the frozen criteria, re-runs every proof and
runs the full gate, including the current review when required. Finishing the last slice closes
the requirement. The branch stays local and unmerged. To share it, push as usual or use
`aletha task pr` to push and open a draft GitHub pull request with the proofs. Only that optional
step needs GitHub. Check the proof output for secrets before publishing it.

Three limits matter:

- Proofs run again in your work tree, not on a clean CI checkout.
- The agent can write the local folder, including the gate and records that judge its work.
- There are no maturity levels, metrics or automatic merges in local mode.

## Local usage

Before `v0.1.0` is on npm, and to run the CLI of a branch, a checkout of this repository gives you
an `aletha` command in every directory (`node tools/package.mjs --out <dir>` writes the packages
themselves). It needs `pnpm install` run once in the checkout and Node 24 or newer (`.nvmrc`,
`engines`): it runs the TypeScript sources.

Save this file as `aletha` in a directory on your `PATH` (here `~/.local/bin`), with
`/path/to/aletha` replaced by the path of your checkout:

```sh
#!/bin/sh
# Keep the checkout separate from ALETHA_HOME, which stores local-mode data.
ALETHA_CHECKOUT="${ALETHA_CHECKOUT:-/path/to/aletha}"
BIN="$ALETHA_CHECKOUT/packages/cli/src/bin.ts"
if [ ! -f "$BIN" ]; then
  echo "aletha: no CLI at $BIN (set ALETHA_CHECKOUT to an Aletha checkout)" >&2
  exit 127
fi
exec node "$BIN" "$@"
```

Make it executable and check that your shell finds it (no output: add `~/.local/bin` to `PATH`):

```sh
chmod +x ~/.local/bin/aletha
command -v aletha
```

In another repository, `aletha --version` prints `0.1.0` today, and `aletha init detect` prints
six lines and writes nothing: `stack:`, `package manager:`, `typescript:`, `build tools:`,
`harness:` and `ci:`,
each with its value and the fact it rests on, such as
`package manager: pnpm (packageManager pnpm@11.25.0)`.

Why not the bundle `tools/vendor/aletha.mjs`: it has no `template/` beside it, so its `init` in
another repository stops with `no template at …/tools/vendor/template/create-verification-skill`
and writes nothing; from the sources `init` finds the template. Limits of a checkout, which the
npm packages do not have:

- `aletha` is whatever the checkout's current branch is; switch or pull, and it changes.
- `aletha init` writes into hooks and `.aletha/gate.json` how the repository calls the CLI, by
  default the package manager's form (`pnpm exec aletha`), which needs a package; on a root
  without `package.json` the default is `npx --yes aletha@<version>` with the version of
  `packages/cli/package.json`, which runs that published release from npm, not the checkout. `--cli aletha`
  writes `aletha` instead (stop hook `aletha hook stop --harness claude`); those hooks and checks
  then work only on machines with this launcher, not in CI.
- The ESLint plugin is the npm package `eslint-plugin-aletha` (the workspace package
  `@aletha/eslint-plugin`), and `aletha init` writes a ratchet config that imports it by that name.
  Without the published package, the guardrail presets, and the `ratchet` check `init` sets up with
  them, do not run elsewhere.

## Repository layout

| Path                     | Holds                                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------------------ |
| `packages/core`          | pure logic and schemas (`@aletha/core`)                                                                |
| `packages/cli`           | the `aletha` command (`@aletha/cli`), one folder per module                                            |
| `packages/eslint-plugin` | guardrail rules and presets (`@aletha/eslint-plugin`)                                                  |
| `tools/`                 | this repo's own gate, ticket and evidence scripts and the vendored CLI bundle the gate runs; protected |
| `fixtures/`              | reference apps (`fixtures/reference/`: Vite/React, Next.js, Electron) and test data                    |
| `.aletha/`               | the contracts: `policy.json`, `gate.json`, `baseline.json`, `corrections.jsonl`, `evidence/`           |
| `.agents/skills/`        | the skills agents follow here: `work-ticket`, `review-pr`, `correct`, `groom-ticket`, `verify-aletha`  |
| `docs/`                  | product spec and architecture                                                                          |

## Develop

Node 24 or newer and pnpm.

```sh
pnpm install     # once per checkout; also installs the git hooks
pnpm exec playwright install --only-shell --no-remove chromium   # once per machine
pnpm gate        # every check; the same command runs before each push
pnpm gate --fix  # autoformat and autofix, then all checks
```

Work arrives as GitHub issues and is done by agents: [AGENTS.md](AGENTS.md) says how.

## Where to look next

- [Product spec](docs/prd.md) (German): what Aletha is for and what it must do.
- [Architecture](docs/architecture.md): the index of packages, contracts and gates; start with the
  [principles](docs/architecture/principles.md).
- [Agent workflow](AGENTS.md): how work moves from ticket to merged PR in this repo.
- [Issues](https://github.com/AlxBiermann/aletha/issues): the tickets in flight.

## License

Aletha is licensed under the [Apache License, Version 2.0](LICENSE) (`Apache-2.0`). A
redistribution or derivative work must carry the [NOTICE](NOTICE) file with it. The license
covers the code, not the name: "Aletha" and its logo are not licensed (Apache-2.0, section 6),
so a fork uses a name of its own.
