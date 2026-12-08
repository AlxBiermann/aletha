## Summary

A proof `aletha evidence run P1 "<claim>" -- aletha verify drive <feature>` could not have its
screenshots, videos and traces registered: `aletha evidence artifacts P1` refused with
`names no artifact`, because the runner prints everything a drive's commands print behind `| `.
Now `aletha verify drive` prints, right before its verdict, one `artifact: <kind> <path>` line
for each file its own `drive web screenshot`, `video stop` and `trace stop` calls wrote, so
`aletha evidence artifacts P1` registers them with no filter in the proof command.

## Changes

- `aletha verify drive` prints one `artifact: screenshot|video|trace <path>` line per file (each
  path once, in call order) after the session-close block and before the `✖` lines and the
  verdict, on a pass and on a failure.
- Only lines from `drive web screenshot`, `drive web video stop` and `drive web trace stop` calls
  the runner ran itself and that exited 0 count; an `artifact:` line the driver prints, a
  `ctx.run` command prints or a page shows in a `snapshot` stays behind `| ` and is never
  registered. A media call counts only when its output holds exactly one such line, of the kind
  its action writes.
- `aletha drive web` now refuses an `--out` holding a control character (a line break among
  them) with `drive web: --out takes a path without control characters, got "<value>"`, before
  Playwright runs: such a path could print a second `artifact:` line of its own.
- The generator skill (`create-verification-skill`, its `SKILL.md` and `references/web.md`) and
  the skeleton of `aletha verify new` now name the pair
  `aletha evidence run P1 "<claim>" -- aletha verify drive <feature>`, then
  `aletha evidence artifacts P1`, with a fixed `--name` per file.
- `docs/architecture/verify-skill.md` and `docs/architecture/repo-contracts.md` describe the new
  lines and where they come from.

## After merge

none

## Risks and deviations

- The action is read from the arguments right after `drive web` (`args[2]`, `args[3]`), as the
  runner's existing `drive web` check does: a driver that puts an option before the action
  (`drive web --session s screenshot`) gets its files printed behind `| ` only, never wrongly
  registered.
- The committed fixtures generated from the old template (`fixtures/verify-generated/*`,
  `fixtures/verify-skill/verify-ok/SKILL.md`) still name only `aletha evidence run`; follow-up
  #770 regenerates their Evidence sections.
- Added to Scope after the review: `packages/cli/src/verify/web.ts` and its test
  `drive-web.test.ts` (the `--out` refusal), the feature map `drive-web.md` that covers them, and
  the `verify-drive` driver, which now checks the re-printed line before the verdict. Two
  rejecting proofs were added for the review's findings: P10 (the `--out` refusal) and P11 (a
  media call printing two lines or another kind re-emits nothing).

## Untested until merge

none
