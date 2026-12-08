# The first gate of a repository (`aletha init`)

PRD J1 step 5: the guardrail presets start in baseline mode. New code must satisfy the rules; what exists sits on a list that may only shrink. `packages/core/src/init-gate.ts` plans the two files that connect the gate runner (H-1), the presets of `eslint-plugin-aletha` (G-1) and the ratchet (G-2) in a repository that has none of them yet. The planners are pure: they read and write no file. The wiring of `aletha init` (#468) reads the repository, calls them and writes the results. The planners see no file and never merge into one: what happens when `.aletha/gate.json` or `eslint.config.ratchet.mjs` already exists is the wiring's to refuse.

## What the planners take

The planners take plain values, not the detection result, so they do not depend on the detection module. The wiring joins the two:

| Planner input | From the detection (`init-detect.ts`)                                                                                                                                                                            |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts`     | `{ names, run }`: the keys of `scripts` in the root `package.json` and `PACKAGE_MANAGERS[packageManager.value].run`, for example `pnpm run`; optional: without it (a root without `package.json`) no script rows |
| `cli`         | `<exec> aletha` with `PACKAGE_MANAGERS[…].exec`, for example `pnpm exec aletha`; without `package.json` the running CLI's npm release, `npx --yes aletha@<version>`; `--cli` wins on every root                  |
| `eslint`      | `<exec> eslint`; optional: without it the plan has no `ratchet` row                                                                                                                                              |
| `buildChecks` | the `check` of each detected build tool not marked `rival`, by name                                                                                                                                              |
| `presets`     | `presetsForStack(stack.value)`                                                                                                                                                                                   |
| `typescript`  | `typescript.value`; `false` without `package.json`                                                                                                                                                               |
| `plugin`      | `eslint-plugin-aletha`                                                                                                                                                                                           |

`scripts.run`, `cli`, `eslint` and `plugin` are each one line and not blank; anything else is refused with an `InitGateError` that names the key. Each of `buildChecks` is `{ id, run }`: an `id` or `run` that is blank or more than one line is refused as `buildChecks.<index>.id` or `.run`, an `id` that is not kebab-case (the rule `parseGateConfig` holds every id to, `CHECK_ID`) as `buildChecks.<index>.id: expected a kebab-case id (a-z, 0-9, -)`, and an `id` that repeats a script row's, a built-in's, `ratchet` or an earlier build row's as `buildChecks.<index>.id: "<id>" repeats the id of another row`. `presetsForStack` maps `vite-react` and `next` to `react`, `electron` to `electron`, and every other stack to no preset on top of `node`. `ratchetEslintConfig` refuses a preset other than `react` and `electron` by name.

Two more things the plan relies on are the wiring's to write, since they are not content of the two planned files: an empty `.aletha/corrections.jsonl` (without it the `corrections` row is red, and its `fix` says to create the file empty), and an ignore line for `.aletha/.cache/` in `.gitignore` (the ESLint report lies there and must not be committed).

## The rows of `.aletha/gate.json`

`initialGateConfig` returns the object; `parseGateConfig` accepts it. The rows, in this order:

| Row                         | What it runs                                                                                                                                                                      | Why it is there                                                                                       |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `lint`, `typecheck`, `test` | `<run> <script>`, one row per script the repository has; phase `exec`                                                                                                             | the repository's own checks stay the first thing the gate asks; a script it does not have gets no row |
| a build tool's row          | `buildChecks` in the given order, `id` and `run` as given; phase `exec`                                                                                                           | the build tool's own tests (`maven-verify`, `cargo-test`, `pytest`, …; table in [init.md](init.md))   |
| `ratchet`                   | the repository's ESLint with `eslint.config.ratchet.mjs`, then `<cli> ratchet check --base refs/remotes/origin/main --admit-new-rules-if-changed <paths>` (below); phase `static` | the presets in baseline mode (below); only when `eslint` is given                                     |
| `skills`                    | built-in `aletha/skills`                                                                                                                                                          | the skills `init` writes stay loadable by the harness                                                 |
| `corrections`               | built-in `aletha/corrections`                                                                                                                                                     | the correction queue stays readable (L-1)                                                             |
| `feature-map`               | built-in `aletha/map-lint`                                                                                                                                                        | the feature map of the `verify-<app>` skill stays well-formed (V-3)                                   |
| `map-drift`                 | built-in `aletha/map-drift`                                                                                                                                                       | a change to covered code comes with its map (V-4)                                                     |

There is no `budgetSeconds` and no `stop`: the product's defaults apply.

Only the `ratchet` row has an `edit` command, the one `gate run --edited` and the edit hook run (#632): it keeps the edited files `eslint.config.ratchet.mjs` judges, lints them alone into a report of the run's own (`mktemp` under `.aletha/.cache/`, removed on exit), then runs `<cli> ratchet check --files` over them. The script rows and the build tools' rows take no file list and the built-ins have no edit command. The filter, the per-run report and what a run over no judged file shows are in [the init-hooks section](init-hooks.md#the-edit-hook-planedithook-j2-step-3), "Which rows get an edit command".

A build tool gets no ratchet row of its own: none of the stacks has a linter named yet. A SARIF ratchet row per stack is the stack packs' (#683 to #687).

The built-ins' default `fix` texts are written for this repository (they name the `verify-aletha` skill and the `correct` skill). An adopter has neither, so `corrections`, `feature-map` and `map-drift` carry their own `fix`: `corrections` names the missing file and `<cli> correct add`, `feature-map` and `map-drift` say that a repository without a `verify-<app>` skill runs the `create-verification-skill` skill in its harness, and `map-drift` names `<cli> verify drive <feature> --record`. The default of `skills` fits any repository and stays.

## Red rows right after `init`

Three rows are red on purpose until the adopter has done what only they can do (PRD J1 step 4: Aletha shows what is missing). Each row's `fix` says what that is:

- `ratchet`: ESLint and the plugin are not installed, and there is no `.aletha/baseline.json` yet. The `fix` names the install and holds the command that creates the baseline.
- `feature-map` and `map-drift`: there is no `verify-<app>` skill, so no map file. Both built-ins are green only with at least one map.

## Baseline mode, step by step

`ratchetCommands({ cli, eslint })` returns the four commands; all four start with the same ESLint call, which writes its JSON report to `.aletha/.cache/ratchet-eslint.json`.

1. `init` writes `eslint.config.ratchet.mjs` and the `ratchet` row. The adopter installs ESLint and `eslint-plugin-aletha` (and `typescript-eslint` for a TypeScript repository); `init` changes no manifest and no lockfile.
2. The adopter runs the command `init` prints (`ratchetCommands(…).init`): the ESLint call, then `<cli> ratchet update --init --eslint-json .aletha/.cache/ratchet-eslint.json`. It writes `.aletha/baseline.json` with the count of every rule in every file as it is now. The adopter commits it.
3. From then on the `ratchet` row is green while no count is above the baseline, and the baseline on a branch may not be above the one at `refs/remotes/origin/main`, except for a rule that baseline does not know (step 5). A new violation is red; the report shows the rule's message, which names the fix.
4. After a violation was removed, the adopter lowers the baseline with the second command (`ratchetCommands(…).update`): the same ESLint call, then `<cli> ratchet update --eslint-json .aletha/.cache/ratchet-eslint.json`.
5. After upgrading `eslint-plugin-aletha` to a version that adds a rule to a preset the config spreads, or turning a rule on in `eslint.config.ratchet.mjs`, the row is red on the rule's existing violations. The adopter admits them with the third command (`ratchetCommands(…).admit`): the same ESLint call, then `<cli> ratchet update --eslint-json .aletha/.cache/ratchet-eslint.json --admit-new-rules`, and commits `.aletha/baseline.json` in the same change. The row's `ratchet check --base` accepts counts of a rule the base's baseline does not know only on a branch where one of these paths differs from the merge base with `refs/remotes/origin/main` (`--admit-new-rules-if-changed`, working tree included): `eslint.config.ratchet.mjs`, `package.json`, and every lockfile of `PACKAGE_MANAGERS` in table order (`pnpm-lock.yaml`, `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock`, `bun.lock`, `bun.lockb`). The policy `init` writes protects each of them (`INITIAL_PROTECTED_PATHS`: `**/eslint.config.*`, `**/package.json` and the lockfile patterns), so the admission rides on a change a human merges; a branch that changes none of them admits nothing, and the report names the paths. A plugin upgrade changes the manifest or the lockfile anyway. A repository that already ran `init` gets the new row through `aletha update`, which renders `.aletha/gate.json` from the same planner.

The ESLint call in detail: the old report is deleted first, so a report an earlier run left is never read. ESLint's exit 1 (it found violations) passes on, because the ratchet judges the counts. Every other failure, such as exit 2 for a crash or a config that does not load, ends the row red. An exit 1 that left no report, as from an `eslint` that is not installed, is red in `ratchet check`, which finds no report. The report has one path per tree: two gate runs at the same time in one tree (a stop hook and a pre-push hook) can delete each other's report, and one of them is then red; this repository's own check uses a scratch directory per run instead.

## The ESLint config

`ratchetEslintConfig` returns the text of `eslint.config.ratchet.mjs`. ESLint never discovers a file of this name, so the repository's own lint setup is unaffected; only the `ratchet` row passes it with `--config`. A policy's `**/eslint.config.*` protects it.

- Source files (`js`, `mjs`, `cjs`, `jsx`; with `typescript` also `ts`, `mts`, `cts`, `tsx`, then all parsed with the parser of `typescript-eslint`) get the `node` preset plus the stack's presets. JSX parsing is on.
- Test files (`*.test.*` and `*.spec.*` with one of those extensions) get only the `test` preset.
- `noInlineConfig` is on: an `eslint-disable` comment becomes a message without a rule id, which the ratchet refuses.
- `node_modules`, `dist`, `build`, `out`, `.next`, `.angular` (Angular's build cache), `coverage` and `.aletha/` are ignored, here and in the ratchet row's edit filter.
- The text holds no comment, because the config lints itself and `aletha/no-comments` is on. It is laid out as Prettier with its defaults leaves it, so a repository's `prettier --check .` does not fail on a file `init` wrote.

`aletha/no-comments` stays on, as the `node` preset has it (owner's decision, 2026-11-25): the comments a repository has when it starts sit in the baseline, and a new file must do without. This repository's own `eslint.config.ratchet.js` still turns the rule off (#16).

## What the plan does not do

- It guesses no framework layer for `aletha/no-use-effect`. The existing effects sit in the baseline; a repository that has a layer where effects belong adds an entry for it to the config by hand.
- It adds no size or complexity thresholds, unlike this repository's own ratchet config.
- A count below the baseline is not red, unlike this repository's Stage 0 check. `ratchet check` prints a hint then, but a gate run shows only `✔ ratchet` for a green row, so nobody sees it: until the adopter runs the `update` command, the same file has room for one new violation of that rule. The comparison with `refs/remotes/origin/main` keeps a branch from raising the baseline.
- The base is fixed at `refs/remotes/origin/main`. A repository without that ref (another default branch, no remote yet) is not planned for: `ratchet check --base` refuses a ref it does not find.
- A rule turned on with no count in the baseline stays new until a count is written: when a change enables a rule that has no violation yet, a later change to one of the listed paths (any dependency update, say) admits that rule's first violations too, without the rule being named in it.
- The listed paths are at the repository root. A manifest or lockfile of a workspace package elsewhere admits nothing; a plugin upgrade in a workspace changes the root lockfile.
- Without `typescript`, ESLint's own parser reads a `.js` file as a module. A CommonJS `.js` file with a top-level `return` is then a parse error, which the ratchet refuses, also when creating the baseline. The way out is an entry for those files in the config (`languageOptions: { sourceType: "commonjs" }`); `.cjs` files are read as CommonJS already.
- It installs nothing. That ESLint and the plugin can be installed from npm is the publishable build's job (#30).

## Not yet run: the row under `--root`

Under `aletha gate run --phase static --root ../pr`, the CI job that judges a PR from the base branch (#466), every row runs in the judged tree. The `ratchet` row's ESLint and `<cli>` are then the ones installed for the PR, and `ALETHA_GATE_JUDGE` names the base checkout. Whether the row should call the judge's CLI instead is decided on the first real run of that workflow.

## Tests

`packages/core/src/init-gate.test.ts` covers the planners with inline data, and that `INITIAL_PROTECTED_PATHS` protects every path the row admits on and its lockfiles are those of `PACKAGE_MANAGERS` in table order (`init-gate.ts` lists them itself: `init-detect.ts` imports from it). `packages/cli/src/init/gate-plan.test.ts` proves the planned files with the real tools: the product's runner (`runGate`), this checkout's ESLint, the plugin's sources and the CLI, in a temp git repository with two React components, and in a copy of each reference fixture with its stack's preset. Two of its cases start from a `main` whose config turns `aletha/no-use-effect` off through a file it imports: a branch that turns the rule on in `eslint.config.ratchet.mjs` and runs `admit` is green, and a branch that turns it on in the imported file and runs `admit` is red until it adds a `package.json`.
