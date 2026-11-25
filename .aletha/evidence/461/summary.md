## Summary

Ticket #461 asked for the first part of `aletha init`: recognising a repository's stack, package manager, TypeScript, harnesses and CI. There is now a command `aletha init detect [--root <dir>]` that prints these five facts, each with the file or key it rests on, and writes nothing. What it cannot decide it refuses with one line that names the fix (for example lockfiles of two package managers). The deciding is a pure function in `@aletha/core`, so the later `init` tickets (#462, #463, #464, #466, #468) can use it without reading files themselves.

## Changes

- New command `aletha init detect [--root <dir>]`: five lines (`stack`, `package manager`, `typescript`, `harness`, `ci`), exit 0; with a problem one line `init detect: …` per problem and exit 1.
- New module `packages/core/src/init-detect.ts`: `detectRepo(facts)` decides from the names of the root's entries, the workflow file names and the parsed `package.json`; `detectionLines` renders the five lines; `PACKAGE_MANAGERS` holds per manager the lockfiles, the script prefix, the binary prefix and the install command with lifecycle scripts off.
- Refused, each naming its fix: no `package.json`; a `package.json` that is a symlink, a folder, not JSON or no JSON object; `dependencies` or `devDependencies` that are no object; a `packageManager` with spaces, control characters or characters outside ASCII; a `packageManager` of a manager other than pnpm, npm, yarn, bun; lockfiles of two or more managers without the field; a workflow file whose name holds a control character, a format character (such as a bidi override) or a line break; a folder or file the file system does not let it read; a `--root` that is no folder.
- Decided with the reason shown: several harnesses are all listed by name; no harness gives `harness: none`; GitHub Actions wins over GitLab CI when both are there; without field and lockfile the manager is `npm (no packageManager field, no lockfile)`; without a known framework the stack is `node (no dependency electron, next, or vite with react)`.
- The reader `packages/cli/src/init/detect.ts` lists the root and `.github/workflows` and reads `package.json`, nothing else; it follows no symlink below the root and needs no install, so the three reference fixtures are read as plain folders. No control or format character from the repository reaches the terminal, and nothing in the repository adds a line to the output.
- Two fixture folders under `fixtures/init/detect/` (`harnesses`, `two-lockfiles`), 86 tests in two files, the driver and feature map `init-detect` of the `verify-aletha` skill.
- New section file `docs/architecture/init.md` (what `init` is made of, the detection rules, the refusals) with its line in `docs/architecture.md`.
- One registration line each in `packages/cli/src/program.ts` (import and `.addCommand(initCommand())`, between `hook` and `map`) and `packages/core/src/index.ts` (`export * from "./init-detect.ts";`, between `github-snapshot-api` and `metrics`).

## After merge

none

## Risks and deviations

- A monorepo root is not refused and not looked into: only the root's own `package.json` counts, a `workspaces` key and the workspace packages are not read. A repository whose framework is a dependency of a workspace package prints `stack: node (no dependency electron, next, or vite with react)`. The ticket names no rule for monorepos; the three reference fixtures each carry a `pnpm-workspace.yaml` without packages, so that file alone cannot mean a monorepo. Whether `init` should refuse or descend is undecided and not ticketed.
- The `yarn` row of `PACKAGE_MANAGERS` is Yarn 2 and later (`yarn install --immutable --mode=skip-build`). I read the option list of Yarn 4.13.0's `install` command by hand; no proof shows it and no Yarn ran here. Yarn 1 uses `--frozen-lockfile --ignore-scripts` instead. The detection keeps the version of the `packageManager` field (`packageManager.version`), so the ticket that writes the install command (#466) can tell Yarn 1 when the field is there; with only a `yarn.lock` the two cannot be told apart and Yarn 2's words are used. Nothing uses the row yet.
- The ticket describes the facts as "the parsed `package.json` or `null`". The field is `packageJson: { json } | null`, so a file that holds the JSON value `null` is refused as "no JSON object" and not mistaken for a missing file.
- More is refused than the ticket's four problems (see Changes). The review asked for the refusals of unprintable text and of unreadable folders; the others keep the reader from guessing or crashing. A bare `packageManager` name without a version (`pnpm`) is accepted.
- The root named with `--root` may itself be a symlink to a folder (as with `/tmp` on macOS); nothing below the root is followed. The ticket says "follows no symlink" without saying which reading it means.
- Root entries count by their name whatever their kind, as the ticket says ("the names of the root's entries"): a folder named `yarn.lock` or a dangling link named `.claude` counts. Nothing is read through them.
- The fallback values print a reason in brackets (`node (…)`, `npm (no packageManager field, no lockfile)`); the ticket's example shows brackets only for found values. `typescript: no`, `harness: none` and `ci: none` are bare, as the ticket shows.
- The harness names (`claude`, `codex`, `cursor`, `omp`) are written a second time in core; the first list is `HARNESSES` in `packages/cli/src/hook/codecs.ts`, which core cannot import. A test in `packages/cli/src/init/detect.test.ts` fails when the two differ.
- No machine-readable output (`--json`): the ticket asks for none.
- The index line for `init.md` in `docs/architecture.md` is placed after the `verify-skill.md` line; that list is not alphabetical.

## Untested until merge

- The Linux runner: the two test files and all proofs ran on macOS only. I ran the two test files once by hand with `CI=true` and without `GH_TOKEN` and `GITHUB_TOKEN` (86 passed); proof P7 runs the same files without that scrubbing. The symlink cases, the three `chmod` cases (skipped for uid 0) and the order in which Linux lists a folder are the parts a Linux run would add; core sorts the workflow files, and no output depends on the listing order.
- The CI jobs `gate`, `gate-exec` and `workflow-lint`: no Actions job runs before 2026-12-01.
