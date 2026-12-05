## Summary

The website still called the repository private, although it is public and licensed under
Apache-2.0. This change removes every "private" claim, names the license in the footer of every
page, and states on the install page that anyone can clone the repository while the npm packages
`aletha` and `eslint-plugin-aletha` are planned but not published yet.

## Changes

- Every page's footer links `Apache-2.0` to `LICENSE` on GitHub, right after the GitHub link.
- `index.html`: the status band says the repository is public and anyone can clone it.
- `install.html`: the status list says the repository is public under Apache-2.0 and cloneable,
  and that `aletha` (#651) and `eslint-plugin-aletha` (#652), released by a tag workflow (#653),
  are planned, so there is still no npm install command. It also warns that both names are held
  by placeholder packages with no CLI, which nobody should install before #653's first release.
- `what-is.html`: "All three are private today" now says none is published yet and maps the
  workspace packages to the npm names: the CLI with core bundled in becomes `aletha` (#651), the
  presets `eslint-plugin-aletha` (#652).
- `first-day.html` and `cli.html`: the guardrail presets are named `eslint-plugin-aletha` and
  linked to #652 instead of #30.

## After merge

- Open https://alxbiermann.github.io/aletha/install.html once the Pages deploy finishes and check
  that the footer shows `Apache-2.0` next to `GitHub`.

## Risks and deviations

- The install page no longer links issue #30; it links #651, #652 and #653, which split that work.

## Untested until merge

- The published GitHub Pages site; the pages were checked only from a local server.
