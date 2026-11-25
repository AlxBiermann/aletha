## Summary

`aletha init` (J1) needs to write a first `.aletha/gate.json` and an ESLint config that starts the guardrail presets in baseline mode. This PR adds the part that decides what those two files contain: pure functions in `@aletha/core` that read and write nothing. No command changes yet; the wiring ticket (#468) calls these functions with the detection result of #461 and writes the files. A test runs the planned files with the real gate runner, ESLint, plugin and ratchet.

## Changes

- `initialGateConfig` plans the gate rows: one per script among `lint`, `typecheck`, `test` the repository has, then `ratchet`, then the built-ins `skills`, `corrections`, `feature-map`, `map-drift`.
- The rows `ratchet`, `corrections`, `feature-map` and `map-drift` carry their own `fix` text for an adopter; the built-ins' default texts name this repository's skills.
- `ratchetCommands` returns three shell commands: the `ratchet` row, the one that creates the first baseline (for `init` to print), and the one that lowers it.
- `ratchetEslintConfig` returns the text of `eslint.config.ratchet.mjs`: the `node` preset plus `react` or `electron` on source files, only the `test` preset on test files, inline `eslint-disable` comments refused. `aletha/no-comments` stays on, as decided today: existing comments go into the baseline.
- `presetsForStack` maps a detected stack to its presets (`vite-react` and `next` to `react`, `electron` to `electron`, anything else to none).
- A blank or multi-line command line or plugin name and a preset other than `react` and `electron` are refused with an `InitGateError` that names the key.
- New section `docs/architecture/init-gate.md` with its line in the index.

## After merge

none

## Risks and deviations

- How #468 joins this with #461: the planners take plain values, not the `RepoDetection` type, because `init-detect.ts` is not on `main` yet. The wiring passes `run: PACKAGE_MANAGERS[packageManager.value].run`, `cli` and `eslint` as that manager's `exec` followed by `aletha` and `eslint`, `presets: presetsForStack(stack.value)`, `typescript: typescript.value`, and the script names of the root `package.json`. The table is in `docs/architecture/init-gate.md`.
- An existing `.aletha/gate.json` or `eslint.config.ratchet.mjs` is not refused here: the planners see no file. The refusal that names the file belongs to the wiring (#468).
- The wiring (#468) must also write an empty `.aletha/corrections.jsonl` and an ignore line for `.aletha/.cache/` in `.gitignore`. Without the first the `corrections` row is red; without the second the ESLint report can be committed. The test sets both up itself.
- A stack without a preset (`node`, or a name the detection adds later) gets the `node` preset alone and is not refused, as the ticket says. Only a preset name other than `react` and `electron` is refused.
- Test files are matched as `*.test.*` and `*.spec.*` with a JS or TS extension, not with every extension as the ticket's globs read, so the config hands ESLint only files of the extensions it lists.
- The row compares with `refs/remotes/origin/main`, as the ticket says. A repository whose default branch has another name, or that has no remote yet, is not planned for; I did not run that case.
- A count below the baseline is not red in the planned row (in this repository's own Stage 0 check it is), and a green row shows only `✔ ratchet`. So after a violation was removed, the same file has room for one new violation of that rule until someone runs the `update` command. Making this red is a change to the row's command; say so if you want it.
- The ESLint report has one path per repository (`.aletha/.cache/ratchet-eslint.json`). Two gate runs at the same time in one checkout can delete each other's report, and one is then red.
- In a repository without TypeScript, a CommonJS `.js` file with a top-level `return` is a parse error for ESLint, and the baseline cannot be created until the config gets an entry for such files. The way out is in the section file.
- `packages/core/src/index.ts` gets `export * from "./init-gate.ts";` directly after the `./codeowners.ts` line, not in alphabetical position: the orchestrator gave each PR of this batch its own place in that file, so they merge in any order.
- The cli test also runs the planned gate in a copy of each reference fixture (`vite-react`, `next`, `electron`). The ticket did not ask for it; the orchestrator did.

## Untested until merge

- The `ratchet` row under `aletha gate run --phase static --root ../pr`, the CI job of #466 that judges a PR from the base branch. There every row runs in the judged tree, so the row's ESLint and CLI are the ones installed for the PR, and `ALETHA_GATE_JUDGE` names the base checkout. Whether the row should call the judge's CLI instead is decided on the first real run after 2026-12-01.
- The planned commands with a plugin and ESLint installed from npm (`pnpm exec eslint`, `pnpm exec aletha`): the test uses this checkout's sources by path. Installing from npm waits for the publishable build (#30).
- The tests on the Linux runner: they ran on macOS only, once with `CI=true` and without a GitHub token.
