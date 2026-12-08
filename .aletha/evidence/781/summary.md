## Summary

The ticket asked for a way to let a change to the ratchet's lint config admit what that change adds, per file and rule, and nothing else. Until now a count could only rise through `--admit-new-rules`, which admits rules the base has never seen, so a known rule whose scope or threshold changes (`max-lines` for test files, #613) could never enter the baseline. `aletha ratchet update` and `aletha ratchet check --base <ref>` now take `--admit-from <eslint json>`: the ESLint report of the same tree linted with the previous config. The gate does not pass the option yet; #782 adds that second ESLint run.

## Changes

- `ratchet update --admit-from <file>` writes a count above the baseline when it rises by at most `max(0, now − before)` for its file and rule (`now` from `--eslint-json`, `before` from `--admit-from`), naming each as `admitted by the config change: <file>: <rule> <old> → <new>`; the summary gains `<j> count(s) admitted by the config change`. Any other rise refuses the whole run and writes nothing.
- For `complexity`, `max-depth`, `max-params`, `max-lines-per-function` and `max-lines`, the measured values the previous config's run lacks pass (named `… <rule> value <v>`); the rest of the list is compared with the baseline's as before.
- `ratchet check --base <ref> --admit-from <file>` accepts a branch baseline raised on the same terms, naming each admission with the prefix `ratchet base: ` before `ratchet base ok: …`, and fails one raised beyond it.
- Refused with exit 1 before anything is judged: `check --admit-from` without `--base`; `--admit-from` next to `--admit-new-rules`, `--files`, `--init`, `--measure` or `--sarif`; an `--admit-from` file that is not valid ESLint JSON or names a file outside the working directory.
- `--admit-new-rules` is unchanged.

## After merge

none

## Risks and deviations

- An admitted measured value is named only when its list would not fit the reference list without the admission; a value appended below the recorded ones shows up only through the count line of the same file and rule.
- A rule the previous config reported more often than the new one adds nothing (a loosened threshold), so a rise of that rule in the same run is refused as the code's.

## Untested until merge

none
