## Summary

The ticket asked for a command that runs Aletha's own rules for languages other than JavaScript
(ast-grep, Python so far) over a repository and writes a SARIF log that `aletha ratchet --sarif`
judges. `aletha rules --out <file>` now does that: it runs the pinned `@ast-grep/cli@0.51.3`
through `npx` (or the executable `--ast-grep` names) and writes the log only once the ratchet's
reader accepts it. The rules come only from Aletha's package, and the scanned repository cannot
narrow what is scanned: no ignore file is read, and every `ast-grep-ignore` comment is counted as a
finding.

## Changes

- New command `aletha rules --out <file> [--root <dir>] [--ast-grep <path>]`: prints
  `rules: <n> finding(s) in <m> file(s): <file>` and exits 0; the log's paths are relative to the
  root.
- Files a `.gitignore`, `.ignore` or `.git/info/exclude` line lists, and hidden folders, are
  scanned; environments, caches and `node_modules` (any depth) and build output and `.aletha` (at
  the root) are not, the folders the ruff preset skips (now exported from `@aletha/core`).
- Each `ast-grep-ignore` comment is a finding `ast-grep/suppression`, so a finding hidden by one
  still raises a count.
- Without `--ast-grep` it runs `npx` from `PATH`:
  `npx --yes --prefix <rules dir> --package=@ast-grep/cli@0.51.3 ast-grep scan …`, without
  `npm_config_*` variables; a test holds `0.51.3` equal to the workspace's `@ast-grep/cli`.
- Exit 1 and no file when ast-grep exits non-zero (its stderr is shown), cannot start, or writes
  no SARIF the ratchet reads; when `--root` is no folder; and when the build carries no rules (the
  bundle in `tools/vendor/`).
- New feature map `rules` with its driver; `docs/architecture/stack-packs.md` describes the
  command, the files scanned, the suppression count and the pin.

## After merge

none

## Risks and deviations

- Criteria P1 and P4 and the Goal changed openly (issue edited): the `npx` line gains
  `--prefix <rules dir>` and the ignore and glob options and runs without `npm_config_*`
  variables, and P1 also covers ignore files and suppressions. Without `--prefix`, `npx` runs a
  matching `@ast-grep/cli` from the scanned repository's `node_modules` (measured: a planted bin
  ran) and reads the repository's `.npmrc`.
- `npx` is looked up on `PATH`, and so is the `node` of its `#!/usr/bin/env node` and of
  ast-grep's launcher: under `npm run` (or any `PATH` with `<repo>/node_modules/.bin` first) a
  repository-planted `npx` or `node` runs, the exposure every other tool Aletha starts from `PATH`
  has. Running the `npx` next to `process.execPath` instead is refused by `pnpm promote`'s bundle
  guard (`tools/promote-code.mjs`, protected); follow-up #953 admits that use (owner merge).
- Two scope lines added openly: `packages/cli/src/rules/suppressions.ts` (new) and
  `packages/core/src/lint-preset-rows.ts` (exports the two folder lists the ruff preset already
  used; its config text is unchanged).
- What the download still depends on outside Aletha: the user's own npm config (`~/.npmrc`, the
  global one), which picks registry and proxy. A registry or proxy set only through `npm_config_*`
  environment variables, or only in the repository's `.npmrc`, is not used.
- The suppression count reads text: a string holding `ast-grep-ignore` counts too.
- A baseline taken with no suppression in the repository does not know `ast-grep/suppression`, so
  the first one is also reported as a new rule; `ratchet check` fails either way.
- The default `npx` line is not run in tests or the driver (it needs the network); a test puts a
  fake `npx` first on `PATH` and checks its exact arguments, working directory and that it gets no
  `npm_config_*` variable.
- The command spawns `npx` without a shell, which works on macOS and Linux; Windows (`npx.cmd`) is
  not handled.

## Untested until merge

The npm package does not ship `ast-grep/` next to `aletha.mjs` yet (the packaging ticket does), so
`aletha rules` from an installed package is untested.
