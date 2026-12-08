## Summary

Since #702, `aletha init detect` prints six lines, with `build tools` after `typescript`, and
handles a root without `package.json`. The public site still showed five lines. Now
`docs/site/install.html` and `docs/site/first-day.html` show the six lines in their examples and
the line table, and describe what `init detect` and `aletha init` print for a root without
`package.json`. All sample output was copied from runs of `node packages/cli/src/bin.ts init detect`
and `init` in temp folders: a Vite app, a Next app, a Vite app with `go.mod`, a Cargo root and an
empty folder.

## Changes

- Install (pre-release): the `init detect` example has the `build tools: none` line. The text says
  six lines, with a bare value where no fact backs it, or one line naming the fix where the facts
  decide nothing.
- First day: the example and the intro say six lines, and the line table has a `build tools` row
  naming each tool with the files it is detected from.
- First day: the `stack`, `package manager` and `typescript` rows say `none` or `no` when there is
  no `package.json`. A second example shows a Cargo root, and the text covers a JavaScript root with
  a `go.mod`.
- CLI reference: the `init detect` entry names build tools, and its example shows the six lines this
  repository prints today.
- First day: the refusal list names "no manifest init knows" in place of "no `package.json`", and
  adds `uv.lock` next to `poetry.lock` without `package.json`.
- First day: `aletha init`'s detect step prints the six lines and stops on a root without
  `package.json`, with the line it prints. The note under the `init` example says six detect lines.

## After merge

none

## Risks and deviations

`docs/site/cli.html` was not in the ticket's Scope; the review found the same five-line example
there, so it was added to Scope and updated here.

## Untested until merge

none
