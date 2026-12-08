## Summary

The ticket asked that `aletha init` set up a repository root that has no `package.json` but a
build tool the detection knows (for example `Cargo.toml`). It now does when you pass the CLI's
command line with `--cli`, for example `aletha init --cli "npx --yes aletha@0.0.0"`. Without
`--cli` it prints the detection and refuses, because no manifest there pins a version of `aletha`.
How such a repository gets the CLI by default is still the owner's decision in #679.

## Changes

- On a root without `package.json`, `init` without `--cli` prints the six detection lines, then
  `init: --cli: no package.json here pins aletha: pass the command line that runs it, such as --cli "npx --yes aletha@<version>"`
  and `init: nothing was written`, exit 1.
- With `--cli` it writes the same files as on a JavaScript root, except: `.aletha/gate.json` holds
  the build tools' rows and the built-ins (no script rows, no `ratchet`), no
  `eslint.config.ratchet.mjs` is written, `.github/workflows/aletha.yml` has no install step, and
  Claude Code and omp get the stop hook without the edit hook, since no gate row takes edited
  files (`hooks: claude: stop hook in .claude/settings.json; no edit hook: …`); omp's
  `.omp/hooks/pre/aletha.ts` is written without its edit handler (`planStopHook` in `@aletha/core`
  takes `withEdit: false`; the module of a JavaScript root is unchanged byte for byte).
- On such a root the next steps and the `AGENTS.md` text name no ESLint, plugin or ratchet
  baseline, and the `gate workflow` next step has no `--install`. A second run keeps every file.
- Every refusal of an option (`--harness`, `--cli`, `--repo`) now ends with
  `init: nothing was written`, like the refusals of a planned path. The example in the refusal of
  a blank `--cli` is now `"npx --yes aletha@<version>"`.
- An empty folder is refused with the detection's line, which names every manifest `init` now
  sets up (`package.json`, `pom.xml`, `Cargo.toml`, …), instead of naming only `package.json`.
- `initialGateConfig` in `@aletha/core` takes the scripts as one optional input
  `scripts: { names, run }`: without it the gate has no script rows.
- `aletha init --help` says that `--cli` is required on a root without `package.json`.
- `docs/architecture/init.md`, `docs/architecture/init-gate.md`, the feature maps `init`,
  `init-detect` and `level`, and the `init` driver describe and drive it.

## After merge

none

## Risks and deviations

- Files added to the ticket's Scope: `packages/cli/src/init/index.ts` (the `--cli` help);
  `packages/core/src/init-gate.ts`, `docs/architecture/init-gate.md` and the tests that call
  `initialGateConfig` (`packages/core/src/init-gate.test.ts`,
  `packages/core/src/repo-signals.test.ts`, `packages/cli/src/level/level.test.ts`,
  `packages/cli/src/init/gate-plan.test.ts`), because its scripts input became
  `scripts: { names, run }`; `packages/core/src/init-detect.ts` (a comment on the no-manifest
  line, which `init` now prints as it is); `packages/core/src/init-hooks.ts`, its test and
  `docs/architecture/init-hooks.md` (the omp module without the edit handler); and the maps
  `init-detect` and `level`, which cover changed files.
- The line `init: nothing was written` now also follows the refusal of a `--harness`, `--cli` or
  `--repo` value; before, only the refusals of a planned path ended with it.
- The written workflow does not set up the build tool's toolchain (Rust, Java, …) yet; its judge
  runs the static phase on the checkout as it is. That is #680.

## Untested until merge

none
