## Summary

The ticket asked the npm package `aletha` to carry Aletha's own ast-grep rules, so that
`npx --yes aletha@<version> rules` works in any repository instead of refusing with
`rules: no rules at <dir>: this build of aletha does not carry them`. `node tools/package.mjs --out <dir>`
now copies `packages/cli/src/rules/ast-grep/` into the CLI package as `ast-grep/`, next to
`aletha.mjs`, where `aletha rules` looks (`join(import.meta.dirname, "ast-grep")`). It changes
`tools/`, so the PR waits for your merge; nothing is published until your next release.

## Changes

- The `aletha` package holds `ast-grep/` (`sgconfig.yml`, `rules/<language>/` for Python, Java,
  Rust, PHP and Go, `utils/`), dotfiles left out as for `template/`; `files` is
  `["aletha.mjs", "template", "ast-grep", "README.md", "LICENSE", "NOTICE"]`.
  `packages/cli/src/rules/rule-tests/` stays out. The plugin package is unchanged.
- `tools/package.mjs` lists each package's data folders (`{ from, to }`) and copies them in one
  loop, instead of a single `template` field.
- `tools/package.test.mjs`: the contents test expects every rules file under `ast-grep/`; a new
  test installs the packed tarball offline and runs
  `aletha rules --out rules.sarif --ast-grep <workspace ast-grep>` in a copy of
  `fixtures/rules/python/`, and holds its SARIF log equal to the one the sources' bin writes.
- `docs/architecture/release.md` names `ast-grep/`, what reads it, and the new test.

## After merge

none

## Risks and deviations

- ast-grep scans files in parallel, so the order of results in its SARIF log varies between
  runs. The new test compares the two logs with each run's results sorted, not byte for byte.
- Without `--ast-grep`, `aletha rules` runs `npx --yes --prefix <package>/ast-grep …`. In a global
  install that folder may be read-only. npx only looks there for an installed bin and installs
  `@ast-grep/cli` into its own cache (`<npm cache>/_npx/<hash>/`), so this works. I checked by hand:
  a tarball installed with `npm install -g --prefix <tmp>`, made read-only with `chmod -R a-w`,
  ran `aletha rules --out rules.sarif` without `--ast-grep` on a copy of
  `fixtures/rules/python/` and printed `rules: 18 finding(s) in 4 file(s)`. A fresh npm cache got
  `_npx/<hash>/node_modules/.bin/ast-grep`, and the read-only folder stayed unchanged.

## Untested until merge

- `npx --yes aletha@<version> rules` from the npm registry can only run after a release that
  carries this change (#653). The tests install the locally packed tarball.
