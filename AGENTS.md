# Aletha

Trust layer between coding harness and merge button: verification and deterministic gates first,
autonomy second. Product spec: `docs/prd.md`. Architecture: `docs/architecture.md`.
This repo is built by agents under the process it ships.

Aletha's former name is Trellis; it is not used any more. Where an old ticket, commit or record
says `trellis`, `.trellis/`, `@trellis/…`, `TRELLIS_…`, `tools/vendor/trellis.mjs` or `verify-trellis`, read the new name.

## Working a ticket

Work arrives as GitHub issues, tracked by the adapter in `.aletha/policy.json` (`tracker`). One
ticket per session; at most `wip.maxInProgress` (`.aletha/policy.json`) tickets in progress
repo-wide. A ticket worked next to others gets its own worktree:
`node tools/ticket.mjs start <N> --worktree` in the main checkout, then a session in the directory
it prints (`docs/architecture/worktrees.md`). `next` and `start` keep a ticket whose `## Scope`
overlaps one In progress or In review from starting (`docs/architecture/parallel-work.md`).

1. `node tools/ticket.mjs start <N>` (no number: `node tools/ticket.mjs next`).
2. Follow the `work-ticket` skill.
3. `node tools/ticket.mjs ship` opens the PR with evidence and merges it when checks are green.

Done means `ship` printed `merged` or `awaiting human merge`. Never report done on your own judgment.
Nothing Ready on the board: run the `groom-ticket` skill on the ticket `next` names, then start.
Agents act as the GitHub App `trellis-ai-workflow-agent` (`identity.agent: "app"` in
`.aletha/policy.json`): sessions start through the launcher,
`node tools/identity/agent-session.mjs -- omp` (or `-- claude`; tier convention), or into a
standalone clone with `--container --clone <dir>` (tier isolated);
`node tools/identity/agent-session.mjs doctor` says which tier a session really has. See
`docs/architecture/agent-sessions.md`; rollback in `docs/architecture/agent-identity.md`.

## Ask only for the irreversible

Proceed without asking. Stop with `node tools/ticket.mjs block <N> "<question>"` only for: deleting
data or history, publishing packages, changing repo settings or secrets, or a conflict between ticket
and PRD that changes scope; and when the stop hook's third red round tells you to hand over.

## Commands

| Command                                                          | Purpose                                                                                                     |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `pnpm install`                                                   | once per checkout; also installs the git hooks                                                              |
| `pnpm exec playwright install --only-shell --no-remove chromium` | once per machine: the headless browser for proofs and `aletha drive web`                                    |
| `pnpm gate`                                                      | every check; the same command in pre-push and `gate-exec`, the same checks in the stop hook and CI's `gate` |
| `pnpm gate --fix`                                                | autoformat and autofix, then all checks                                                                     |
| `pnpm gate --only lint,test`                                     | selected checks                                                                                             |
| `node tools/evidence.mjs run P1 "<claim>" -- <cmd>`              | capture a proof run for criterion P1                                                                        |
| `node tools/ticket.mjs new <file.md>`                            | file follow-up work as a Backlog ticket                                                                     |

## Rules and what enforces them

A rule without an enforcer is a defect: add the enforcer or delete the rule. Judgment calls live in
skills, not here.

| Rule                                                                                                                                                                                        | Enforced by                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Code is formatted, lint-clean, type-safe, tested                                                                                                                                            | `gate:format` `gate:lint` `gate:typecheck` `gate:test`                                                     |
| No inline lint suppressions; exceptions are config changes                                                                                                                                  | `eslint.config.js`                                                                                         |
| `core` is pure; packages import each other only through their entry                                                                                                                         | `gate:boundaries`                                                                                          |
| No unused file or export in `packages/` or `tools/`; what runs on its own is an entry in `tools/gate/checks/dead-code.json`                                                                 | `gate:dead-code`                                                                                           |
| Every proof criterion has a captured, current, re-runnable proof                                                                                                                            | `gate:evidence` `ci:gate-exec`                                                                             |
| Proofs do not run the test suite; the exec gate runs it once (a whole-gate proof becomes `pnpm gate --phase static`)                                                                        | `gate:proof-rules` `tools/evidence.mjs`                                                                    |
| Code changes are reviewed by a second agent before ship                                                                                                                                     | `gate:review`                                                                                              |
| Code PRs open with the agent's linted `summary.md`; the owner's to-dos are generated, never written                                                                                         | `gate:proof-rules` `tools/ticket.mjs`                                                                      |
| Skills follow the Agent Skills spec                                                                                                                                                         | `gate:skills`                                                                                              |
| Feature maps follow their format and change with the files they cover                                                                                                                       | `gate:feature-map` `gate:map-drift`                                                                        |
| No new size, complexity or `node` preset violation per file, no new `test` preset violation per test file; baseline only shrinks                                                            | `gate:ratchet`                                                                                             |
| Rules here name a real enforcer; this file stays under 120 lines                                                                                                                            | `gate:agents-md`                                                                                           |
| Corrections are recorded with a source                                                                                                                                                      | `gate:corrections`                                                                                         |
| No `CLAUDE.md`; no paths that differ only by case; no tracked `node_modules`                                                                                                                | `gate:repo-files`                                                                                          |
| No secrets in files git would commit, evidence transcripts included                                                                                                                         | `gate:secrets`                                                                                             |
| Workflows pin actions by commit SHA and pass zizmor                                                                                                                                         | `gate:actions-pinned` `ci:workflow-lint`                                                                   |
| No high or critical advisory in the dependencies                                                                                                                                            | `ci:audit`                                                                                                 |
| Reference fixtures build and start on a clean runner                                                                                                                                        | `ci:fixtures`                                                                                              |
| Code in `tools/`, `packages/` and `.agents/skills/` scripts and drivers reads the branch prefix from `.aletha/policy.json`, never a literal                                                 | `gate:lint`                                                                                                |
| A session that changed the work tree on a ticket branch (`branchPrefix` + `<N>-…`) cannot end on a red `static` row until the stop hook's round 3 says to hand over with `ticket.mjs block` | `hook:start` `hook:stop` `.aletha/gate.json` `tools/vendor/aletha.mjs`                                     |
| The stop hook leaves `test` out (`stop.skip`); the suite runs before every push that publishes commits and in CI, and nothing merges on a red one                                           | `.aletha/gate.json` `tools/gate/gate-json.test.mjs` `.githooks/pre-push` `ci:gate-exec`                    |
| After each edit the agent sees the format, lint and ratchet findings of the edited files                                                                                                    | `hook:edit` `.aletha/gate.json` `tools/gate/gate-json.test.mjs`                                            |
| No push on a red gate; no direct push to main                                                                                                                                               | `.githooks/pre-push` `ci:gate`                                                                             |
| No force-push, `--no-verify`, or manual `gh pr merge`                                                                                                                                       | `hook:command-guard`                                                                                       |
| No `gh auth` login, logout, switch, setup-git, token, refresh; no setting `GH_CONFIG_DIR` or tokens                                                                                         | `hook:command-guard` `tools/identity/bin/gh`                                                               |
| PRs touching protected paths or anything outside `agentPaths` wait for the code owner or a human merge                                                                                      | `ci:protected-paths` `gate:codeowners` `.github/CODEOWNERS` `.github/ruleset-main.json` `tools/ticket.mjs` |
| `ship` arms auto-merge only on the ruleset in `.github/ruleset-main.json`                                                                                                                   | `ci:ruleset-drift` `tools/ticket.mjs`                                                                      |
| Repository settings and the `main` ruleset change only through `tools/setup/github.mjs` run by the owner                                                                                    | `hook:command-guard` `.github/repo-settings.json`                                                          |
| Agents read issue and PR comments only through `node tools/ticket.mjs answers`                                                                                                              | `hook:command-guard`                                                                                       |
| Only Ready tickets with closed blockers and no Scope overlap with work in flight start (`--allow-overlap` records why); at most `wip.maxInProgress` (`.aletha/policy.json`)                 | `tools/ticket.mjs`                                                                                         |

## Protected paths

Listed in `.aletha/policy.json`: gates, hooks, workflows, lint and TS config, `tools/`; agent
instructions (`AGENTS.md`, at any depth); skill entry files and scripts (`.agents/skills/*/SKILL.md`,
`**/scripts/**`) and the reviewer's checklist (`.agents/skills/review-pr/references/**`: a change to
it waits for the owner); every pnpm lockfile, workspace file, pnpmfile and `.npmrc` at any depth (so
every dependency change) and each reference fixture's manifest (`fixtures/reference/*/package.json`);
`docs/prd.md`, the public website (`docs/site/`) and any `CODEOWNERS`. Everything outside
`agentPaths` (same file) needs a human
too: the allowlist (`packages/`, `fixtures/`, `docs/`, skill `features/` and `references/`, the
`verify-aletha` driver files `drivers/*.mjs`, evidence, `.aletha/corrections.jsonl`,
`.aletha/baseline.json`, `README.md`) matches case-sensitively, and protected names inside it stay
protected, `review-pr`'s `references/` among them.
`.github/CODEOWNERS` is generated from the policy. Change these paths only when the ticket is about
them; such tickets end with `awaiting human merge`. If a gate is wrong, file a ticket; do not work
around it.

## Improving this file and the skills

Put knowledge in the lowest layer that can hold it: architecture, then types, lint, test, skill, and
this file last. When a human corrects you or the same failure hits you twice, use the `correct` skill.
