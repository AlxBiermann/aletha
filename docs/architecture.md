# Architecture

How Aletha is built, and how this repo builds it. Requirement IDs (V-1, G-2, …) refer to the table
in `docs/prd.md`.

Each area lives in its own file under `docs/architecture/`, so two tickets that document different
areas change different files. A ticket's `## Scope` names the section file it changes
(`docs/architecture/<area>.md`), never this index; the index changes only when a section file is
added or renamed. A branch opened before the split (#291) that changed `docs/architecture.md`:
take `main`'s index when you merge `main`, and move your paragraph to the section file named below.
A name cited as `docs/architecture.md, "<name>"` is listed with the file that holds it.

## Product and repo

- [principles.md](architecture/principles.md): Principles as architecture, the seven decisions.
- [module-map.md](architecture/module-map.md): Module map, PRD module to code; dependency-cruiser presets.
- [packages.md](architecture/packages.md): Packages and dependency rules.
- [repo-contracts.md](architecture/repo-contracts.md): Repo contracts (the table of contract files and schemas), Review records, Evidence artifacts, Merging the correction queue.
- [verify-skill.md](architecture/verify-skill.md): Verify skill (V-1): the contract of a generated `verify-<app>` skill, `aletha verify lint`, what the later V-1 tickets build on.
- [drive.md](architecture/drive.md): Drivers (V-2, V-7): the shape every driver keeps; web sessions and `aletha drive web attach` to Electron over CDP, who owns the app's process, the loopback rule, why no Chrome DevTools MCP, measured facts; `drive http`, `drive db` and `drive tty`.
- [init.md](architecture/init.md): `aletha init` (J1): what it is made of (detection, planners in core, the wiring), the detection rules and refusals, `aletha init detect`.
- [correction-loop.md](architecture/correction-loop.md): Correction loop: signal, `unclassified` entry, class, proposal; Occurrences, Proposal file, Proving the check.
- [correction-github.md](architecture/correction-github.md): GitHub review signals (`aletha correct fetch`), Collecting the snapshot (`collect --github`).
- [ticket-tracker.md](architecture/ticket-tracker.md): Ticket tracker: adapters, labels, Ticket `## Scope`, Migration, API cost.
- [release.md](architecture/release.md): Release: the npm package `aletha` (`tools/package.mjs`), what it holds, how the packed tarball is tested, what publishing leaves to #653.

## Gate architecture

- [gate.md](architecture/gate.md): Stage 0, Phases, Explicit config paths, Rule-table enforcers (`gate:agents-md`).
- [gate-runner.md](architecture/gate-runner.md): The product runner judging another tree (`aletha gate run --root`).
- [local-mode.md](architecture/local-mode.md): Local mode (H-4, H-5, J5, #918): the local folder, the state root, policy `tracker.adapter: "local"` and `base`, gate, user-level hooks, skills, tasks (`aletha task`), review, what it does not enforce.
- [check-runs.md](architecture/check-runs.md): Check runs (H-2): groups `guardrails`, `evidence`, `feature-map` as data, the results file (`aletha gate run --results`), the conclusion rule.
- [self-hosting.md](architecture/self-hosting.md): Self-hosting (#25): `.aletha/gate.json`, the stop hook (`aletha hook stop`), the steps to the product runner, the edit hook of this repo (#624).
- [init-hooks.md](architecture/init-hooks.md): Stop-hook files of the harnesses (`planStopHook`, J1): file and entry per harness, merge rules, refusals, what no test shows.
- [hook-edit.md](architecture/hook-edit.md): The edit hook (`aletha hook edit`, J2 step 3): the `edit` rows over the edited files, a codec per harness, findings as context, never a block.
- [session-start.md](architecture/session-start.md): The session-start record (`aletha hook start`, H-1): why not the edit hook, first record wins, what the fingerprint covers and leaves out, trust.
- [security-checks.md](architecture/security-checks.md): Security checks: gate check or CI job (`gate:secrets`, `gate:actions-pinned`, `workflow-lint`, the root `audit` of `audit.yml`), Required checks, Which event runs which job.
- [promote.md](architecture/promote.md): Stage 1 (the vendored bundle, `feature-map`, `map-drift`), Promote, Reproducible bundle, A promote branch behind main (`--check --lagging`).
- [ratchet.md](architecture/ratchet.md): `ratchet` (G-2): thresholds, Limits, The `node` preset, Admitting a config change.
- [stack-packs.md](architecture/stack-packs.md): Stack packs (G-4, G-6) and framework presets (G-7): the six parts of a stack pack, ast-grep as the engine for Aletha's own rules outside JS, Packaging, Framework presets, Fixtures outside JavaScript.
- [eslint-plugin.md](architecture/eslint-plugin.md): Plugin bundle (#170) of `@aletha/eslint-plugin` and its presets' fixtures.
- [init-gate.md](architecture/init-gate.md): The first gate of a repository (`aletha init`, J1 step 5): the rows of the planned `.aletha/gate.json`, Red rows right after `init`, Baseline mode step by step, The ESLint config.
- [one-command.md](architecture/one-command.md): One command (pre-push, stop hook), the CI jobs `gate` and `gate-exec`, Red main line (`main-red`).
- [gate-exec-time.md](architecture/gate-exec-time.md): `gate-exec` time (#204): measurements, the test suite once (#226, #229), compile cache (#303).
- [base-judges-pr.md](architecture/base-judges-pr.md): Base judges PR (Bootstrap), Still exposed.
- [gate-workflow.md](architecture/gate-workflow.md): the pull-request workflow a repository installs (H-2, #466): What the file does, Why two jobs to judge and publish, The head branch's name, The evidence jobs, The hand-over, Where the token is, Install without lifecycle scripts, Fork pull requests, What the split of jobs closes, Still exposed.
- [protected-paths.md](architecture/protected-paths.md): Protected paths: Code-owner model, This repo's lists, Driver files, Where the rule runs.
- [init-policy.md](architecture/init-policy.md): The first policy of a repository (`initialPolicy`, J1): what it holds, `INITIAL_PROTECTED_PATHS`, what a repository adds later, when `autoMerge.override` is required.
- [init-installed.md](architecture/init-installed.md): What Aletha installed (`.aletha/installed.json`, #739, J1): the format, version 1; `readInstalled`, `parseInstalled`, `renderInstalled`; untouched or changed (`fileState`).
- [code-owner-enforcement.md](architecture/code-owner-enforcement.md): Code-owner enforcement (#129): What gets approved, Withdrawal, Who can forge it, Presets, Facts, Transition, Post-merge probes, `ship`, Cancelling auto-merge says so.
- [merge-queue.md](architecture/merge-queue.md): the owner's merge queue: Catch-up (#157), Keep-current (#326).
- [ruleset.md](architecture/ruleset.md): Ruleset drift: What a token sees, Drift job, Ship precondition, Changing and applying the ruleset.
- [evidence.md](architecture/evidence.md): CI fails closed, Evidence re-runs in CI (when a proof is current), Frozen proof criteria.
- [delos-receipt.md](architecture/delos-receipt.md): Delos receipt check (`aletha receipt check`, #585): what it reads and from where, the rule order, trust anchors on the base ref, honest limits.
- [owner-summary.md](architecture/owner-summary.md): Summary for the owner.
- [review.md](architecture/review.md): Independent review (`review.json`).
- [harness-guard.md](architecture/harness-guard.md): Harness guard (`tools/hooks/command-guard.mjs`).
- [agent-identity.md](architecture/agent-identity.md): Agent identity (the App), Ticket tools' identity, Rollback.
- [agent-sessions.md](architecture/agent-sessions.md): Agent sessions (the launcher), Tier isolated, Tier doctor, Tiers and the levels.
- [worktrees.md](architecture/worktrees.md): Worktrees (#163): shared and not shared, `ship` in a linked worktree.
- [parallel-work.md](architecture/parallel-work.md): Parallel work: Overlapping Scope, the overlap rule, Cost, picking parallel tickets, Gates side by side, Not yet controlled.

## Factory

- [factory.md](architecture/factory.md): Factory (F-1 to F-4, K-4, V-6, G-3): GitHub Actions as the backend, what `GITHUB_TOKEN` does not start, `.aletha/automations.json`, the audit log on `aletha/audit`, token budgets, the agent runner, auto-merge with what never merges by itself, the switch-off after a demotion, auto-revert with the post-merge run, and their workflows (`aletha factory`).

## Fixtures, metrics, levels

- [reference-fixtures.md](architecture/reference-fixtures.md): Reference fixtures: the shape every fixture keeps, Smoke contract, CI job `fixtures`, CI job `audit` (the fixtures' `audit (<name>)` jobs), Electron.
- [metrics.md](architecture/metrics.md): Metrics (K-2): merged changes, the CSV contracts, Daily summary.
- [metrics-github-snapshot.md](architecture/metrics-github-snapshot.md): GitHub snapshot (`aletha metrics fetch`).
- [metrics-flake-rate.md](architecture/metrics-flake-rate.md): Flake rate.
- [metrics-lead-time.md](architecture/metrics-lead-time.md): Lead time.
- [usage.md](architecture/usage.md): Token usage per session (K-2, cost per PR): reading Claude Code and omp session files, the usage file, the owner's decisions.
- [break-rate.md](architecture/break-rate.md): Break rate (K-2, H-1): the rounds file `rounds.jsonl` of gated stops and red pre-push runs, the owner's decisions.
- [metrics-ci-minutes.md](architecture/metrics-ci-minutes.md): CI minutes.
- [metrics-hotspots.md](architecture/metrics-hotspots.md): Hotspots (`aletha metrics hotspots`): the files most merged changes touch, with size and baseline violations.
- [metrics-daily-run.md](architecture/metrics-daily-run.md): Daily metrics run (workflow `metrics`).
- [metrics-mutation.md](architecture/metrics-mutation.md): Mutation score of `packages/core` (workflow `mutation`, weekly, no floor).
- [maturity-levels.md](architecture/maturity-levels.md): Maturity levels: promotion, demotion, override.
- [cockpit.md](architecture/cockpit.md): Cockpit (K-1, K-3): `aletha cockpit serve` on loopback, the reviewer's own token, what is never stored, threats and answers, approving on evidence, WCAG 2.1 AA with the list for a person, a hosted form later.
- [cockpit-pages.md](architecture/cockpit-pages.md): Cockpit data and pages (K-1, K-3): `aletha cockpit fetch`, `queue`, `sample`, `page`, `review`; the queue's rule, the draw, the pages' safety, what the local server adds.
- [level-signals.md](architecture/level-signals.md): Level signals (K-1): the five signals read from the repository's files (`repoSignals`), what each shows and does not show, this repository measured.
- [this-repo.md](architecture/this-repo.md): This repo vs. the product: Auto-merge override, Solo preset with an admin bypass, Stage 0 tools, Protected instruction surface, Required checks bound to GitHub Actions.
- [actions-out-of-minutes.md](architecture/actions-out-of-minutes.md): Actions out of minutes (2026-11-23 to 2026-12-01), part of This repo vs. the product.
