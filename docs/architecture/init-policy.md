# The first policy of a repository

- **The first policy of a repository (`initialPolicy`, J1).** `aletha init` writes a `.aletha/policy.json` into a repository that has none. `initialPolicy({ repo })` in `packages/core/src/init-policy.ts` plans it: it returns the policy object and reads and writes nothing. The wiring slice of `aletha init` (#24) finds `repo`, calls the planner and writes the result as JSON. The planner passes its result through `parsePolicy`, so it returns only what the product's reader accepts; Stage 0's reader (`validatePolicy` in `tools/lib/policy.mjs`) accepts the same object (`packages/cli/src/policy/policy-cases.test.ts`).

## What it holds

| Key                 | Value                                                        | Why                                                                                                                                                          |
| ------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `schema`            | `1`                                                          | the only schema version                                                                                                                                      |
| `board.repo`        | the given `<owner>/<repo>`                                   | the one answer the planner cannot know; `board.owner` and `board.number` name a GitHub Project and are needed only with `tracker.adapter` `"github-project"` |
| `branchPrefix`      | `agent/`                                                     | the default every other place then reads from the policy                                                                                                     |
| `wip.maxInProgress` | `1`                                                          | one ticket at a time until the repository has shown it can run more                                                                                          |
| `protectedPaths`    | a copy of `INITIAL_PROTECTED_PATHS`                          | see below                                                                                                                                                    |
| `autoMerge`         | `{ "enabled": false, "mode": "native", "method": "squash" }` | the PRD unlocks auto-merge at level 3; a new repository is at level 0, so a human merges every PR                                                            |

- **Refusal.** A `repo` that is not `<owner>/<repo>` (no slash, a second slash, a blank, empty, missing, not a string) throws the `PolicyError` of `parsePolicy` with one issue that starts with `board.repo: `. Nothing is planned; the caller prints the issue and writes nothing.
- **The default prefix in code.** ESLint's branch-prefix rule (`eslint.config.js`, "Hard-coded branch prefix: read policy.branchPrefix") forbids the literal `agent/` in `packages/`, because code that names the prefix drifts from the policy. `init-policy.ts` is the one file in its `ignores`: it writes the policy the others read. No other file is exempt.

## `INITIAL_PROTECTED_PATHS`

The files that steer the gate and the agent, generalised from this repository's own list. A PR that touches one waits for a human.

| Patterns                                                                                                                                                                                        | What they are                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `.github/**`, `.githooks/**`                                                                                                                                                                    | workflows and git hooks                                                        |
| `.claude/**`, `.cursor/**`, `.codex/**`, `.omp/**`                                                                                                                                              | the harnesses' settings and hook files ([init-hooks.md](init-hooks.md))        |
| `.aletha/policy.json`, `.aletha/gate.json`                                                                                                                                                      | the policy and the gate's check list themselves ([init-gate.md](init-gate.md)) |
| `**/eslint.config.*`, `**/tsconfig*.json`, `**/package.json`                                                                                                                                    | lint and compiler config; the manifests name the scripts the gate runs         |
| `**/pnpm-lock.yaml`, `**/pnpm-workspace.yaml`, `**/.pnpmfile.*`, `**/package-lock.json`, `**/npm-shrinkwrap.json`, `**/yarn.lock`, `**/.yarnrc.yml`, `**/bun.lock`, `**/bun.lockb`, `**/.npmrc` | lockfiles and package-manager config of pnpm, npm, Yarn and Bun                |
| `**/AGENTS.md`, `**/CLAUDE.md`, `.agents/skills/*/SKILL.md`, `**/CODEOWNERS`                                                                                                                    | what an agent is told, and who owns what                                       |

- **Not from detection.** The list names every harness and every package manager, whatever `detectRepo` ([init.md](init.md)) found: adding a harness or switching the manager later needs no policy change, and a pattern that matches no file costs nothing.
- **A leading double star matches the root too.** The pattern `**/package.json` matches `package.json` and `apps/web/package.json`, so a workspace's packages are covered without naming them.
- **Not on the list.** This repository also protects `tools/**`, its Prettier, vitest and dependency-cruiser config, `**/scripts/**` and `docs/prd.md`: those are this repository's own gate (Stage 0) and layout. A new repository's gate is the checks in `.aletha/gate.json`, which is on the list; a config file one of those checks reads (a test runner's config, a formatter's) is not, and the repository adds it.

## What a repository adds later

Left out because each is a decision, not a default: `codeOwner` and `agentPaths` (the code-owner model, [protected-paths.md](protected-paths.md)), `identity` (the agent's own GitHub App, [agent-identity.md](agent-identity.md)), `tracker` with `board.owner` and `board.number` ([ticket-tracker.md](ticket-tracker.md)), `overrides`, more `protectedPaths`, a larger `wip.maxInProgress`, and auto-merge.

## When `autoMerge.override` is required

- **The rule (#463).** `autoMerge.override` (`grantedBy`, `grantedAt`, `reason`) records an owner who switched auto-merge on before the level that unlocks it, as this repository did. It is required while `autoMerge.enabled` is `true` and optional while it is `false`. Before, every policy needed one, so a policy that truthfully said "auto-merge is off" was refused and fixtures invented an override to pass.

  | `autoMerge.enabled` | `override` | Verdict of both readers                                                                           |
  | ------------------- | ---------- | ------------------------------------------------------------------------------------------------- |
  | `false`             | absent     | valid                                                                                             |
  | `false`             | present    | valid when the override itself is: an owner may switch auto-merge off and keep the record         |
  | `true`              | present    | valid when the override itself is                                                                 |
  | `true`              | absent     | invalid, naming `autoMerge.override`, with the line a missing key had before the rule was changed |

- **Both readers, one set of cases.** The rule is in `parsePolicy` and in Stage 0's `validatePolicy`; the shared cases under `fixtures/policy/cases/` pin them together (`valid/auto-merge-off-without-override.json`, `valid/disabled-merge-leap-day.json`, `invalid/autoMerge.override--missing-when-enabled.json`, `invalid/autoMerge.override.reason--empty-when-disabled.json`).
- **The vendored bundle** (`tools/vendor/aletha.mjs`) keeps the stricter rule until the next promote: until then it refuses a policy with auto-merge off and no override. This repository's policy has an override, so its own gate is not affected.
- **Switching auto-merge on** in a repository that started from `initialPolicy` therefore takes two edits to `.aletha/policy.json`, a protected file: `"enabled": true` and the override that says who decided it, when and why.
