## Summary

A driver could not show that a setting survives a reload, and could not read a colour: two generated verify skills left their `dark-mode` feature as a draft for that reason. `aletha drive web` now has two more actions: `reload`, which loads the page again in the same session, and `style` with a target and a property name, which prints one computed CSS value of one element. The `drive-web` driver proves both in a real headless Chromium: a counter kept in memory goes back to `Count: 0`, the `Dark mode` checkbox kept in `localStorage` stays checked, and the background is `rgb(17, 17, 17)` before and after.

## Changes

- `aletha drive web reload` runs Playwright's own `reload` and prints `ok: reload`; without an open session it exits 1 with the existing not-open line.
- `aletha drive web style body background-color` prints the computed value on one line without quotes, for example `rgb(17, 17, 17)`; the target is a snapshot ref, a CSS selector or a locator, as for `click`.
- `style` cannot run script in the page: the function sent to Playwright is fixed, only the property name varies in it, and a name outside `^-{0,2}[a-z][a-z0-9-]*$` (`background color`, `color;fetch(1)`) exits 1 before Playwright is called.
- `style` refuses a target that is empty or starts with `-` before Playwright is called: Playwright would read `--filename=/some/path` as an option of its `eval` and write a file. The ticket did not ask for this refusal; the measurement did.
- `style` exits 1 with one line for a property without a value, for a target that matches nothing, and for an answer of Playwright that is no JSON string.
- The fixture page `fixtures/drive/web/index.html` has a `Count: 0` button and a `Dark mode` checkbox; the `drive-web` driver and feature map cover both actions, also once on a session started by `attach`.
- `docs/architecture/drive.md` and the Gotchas of the `reference-vite-react` and `reference-next` maps say that `reload` exists now; those two drivers do not use it yet.

## After merge

none

## Risks and deviations

- `packages/cli/src/verify/drive-web-harness.ts` is in the ticket's Scope and is not changed: the fake Playwright already answers any action, `eval` included, from `FAKE_PW_REPLIES`.
- The property check sits in the `style` handler (`packages/cli/src/verify/page.ts`), not in `validate` of `web.ts`, which is at complexity 10. It runs before any Playwright call, but after Playwright was looked up: in a repo without Playwright, `style` with a bad property reports the missing Playwright first.
- A property or target that starts with `-` (a custom property such as `--accent`) needs `--` before it, with the options in front: `aletha drive web style --session s -- body --accent`. Otherwise commander answers `error: unknown option '--accent'`. Only the unit tests cover this form.
- After a `reload` the refs of the snapshot change (`e4` becomes `f1e4`); a ref from before the reload is refused. The feature map says so.
- Measured by hand, not by a driver: both actions on the hidden Electron reference fixture through `attach`. `reload` printed `ok: reload`, the counter went from `Count: 1` to `Count: 0`, `Dark mode` stayed checked, `style html background-color` printed `rgb(26, 26, 26)` before and after. The `drive-electron` driver is unchanged.
- `docs/architecture/drive.md` also got `reload` and `style` in its list of actions above "Web sessions", besides the one paragraph the ticket names.
- The two generated skills under `fixtures/verify-generated/` are untouched, and the generator's own reference (`packages/cli/src/verify-skill/template/create-verification-skill/references/web.md`) still says that no action loads the page again and that a driver cannot assert a colour. Until #495 corrects it, a generator run writes a `dark-mode` feature as a draft again. That file is outside this ticket's Scope.
- `style` reads the value from the first line of Playwright's answer only, so a warning the child writes to stderr does not spoil it; a changed Playwright that printed more lines after a JSON string would pass.
- The refusal lines of `style` print the refused value as a JSON string (control characters escaped). The no-value line prints the target as given, as `ok: click` does.

## Untested until merge

- Both actions on Linux: `gate-exec` would run the `drive-web` driver there, and no Actions job runs before 2026-12-01.
