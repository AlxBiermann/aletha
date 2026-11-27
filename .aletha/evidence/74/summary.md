## Summary

`node .agents/skills/verify-aletha/scripts/drive.mjs cleanup` deleted the temp folders of killed `aletha verify drive` runs, and with them the record that `aletha verify cleanup` needs to stop the run's leftover processes and close its browser. It now leaves those folders alone and tells you to run `aletha verify cleanup`. Its deletion rule is now two small tested functions, the skill's own script tests now run in the gate, and `cleanup --dry-run` shows what would go without deleting anything.

## Changes

- `drive.mjs cleanup` keeps every `aletha-verify-*` folder that holds the process record `.aletha-verify-processes.json` (or its `.next`), whatever its owner and age, and also the folder holding the skill or session folder such a record names (the fixture copy of a killed drive, which `aletha verify cleanup --skill … --root …` needs); its last line counts them and ends with `run aletha verify cleanup`. A run whose owner still runs counts as in use. Either cleanup may run first; a second `drive.mjs cleanup` removes the copy once the run is cleaned.
- Only real folders named `aletha-verify-*` directly in the system temp folder and owned by you are candidates: symlinks are never followed or removed, files and other users' folders are never touched, and the output folders under `.aletha/.cache/drive/` (both the old session names and the new ones with the hex suffix of #514) are never touched.
- A folder whose owner marker names a running process stays, so a `with-copy.mjs` copy in use (marked with the PID of the `with-copy.mjs` process) is never removed; an unmarked or invalidly marked folder is removed only once it is older than one hour. A marker counts only as `^[1-9][0-9]*$`, as in `aletha verify cleanup`.
- `cleanup --dry-run` prints `would remove <name>` and the count line and removes nothing; `cleanup` now prints each removed folder's name; any other argument exits 1 with the usage.
- The rule is the exported pure functions `isLeftover` and `cleanupPlan` in `drive.mjs`, with table tests in the new `scripts/drive.test.mjs`.
- `vitest.config.ts` includes `.agents/skills/verify-aletha/scripts/*.test.mjs`, so `drive.test.mjs` and the existing `doctor.test.mjs` run in the gate's `test` check.
- New feature `drive-cleanup` (driver and feature map): a real `aletha verify drive` run killed with SIGKILL next to this script's own leftovers, in a scratch temp folder.
- The skill's Cleanup section names both cleanup commands; its Helpers note on the script tests names the gated command.

## After merge

none

## Risks and deviations

- Reproduced on `main` before the change: a killed `aletha verify drive` run in a scratch `TMPDIR`, then `drive.mjs cleanup` printed `cleanup: removed 1 temp dir(s), kept 0 in use`, then `aletha verify cleanup` printed `verify cleanup: stopped 0 process group(s), removed 0 temp dir(s)` while the run's server (`node serve.mjs`) still ran; it had to be stopped by its group id. The new driver fails against `main`'s `drive.mjs` (exit 1 at its first assertion).
- The prefix `aletha-verify-` has three writers: this script (drivers, `doctor.test.mjs`, `with-copy.mjs` copies), the product's runner (marker plus record, record written first) and scratch folders of the CLI's own tests (`aletha-verify-run-test-*`, `aletha-verify-record-test-*`, `aletha-verify-new-*`, unmarked). An unmarked folder cannot be told apart; the one-hour rule still removes it, and since it holds no record no process is stranded and `aletha verify cleanup` would never remove it either.
- A record folder without a valid marker (an `aletha verify` run killed between writing its record and its marker, so it recorded no process) is kept by `drive.mjs cleanup`, and `aletha verify cleanup` never removes it either: it stays until removed by hand, and `drive.mjs cleanup` keeps naming `aletha verify cleanup` for it. Kept on purpose: `drive.mjs cleanup` never removes a record of the product's runner.
- Old `.aletha/.cache/drive/<session>` folders of the naming before #514 are not removed by `cleanup` (by the rule that only `aletha-verify-*` folders directly in the temp folder are candidates); remove one by hand with `rm -r .aletha/.cache/drive/<name>`.
- `eslint.config.ratchet.js` says its test globs are "exactly the files vitest runs"; it judges only `packages/` and `tools/`, so the new `.agents` test glob is not added there (protected, outside this ticket's Scope).
- The Helpers paragraph of `.agents/skills/verify-aletha/SKILL.md` (outside the Cleanup section the Scope names) was updated: it told readers to run the script tests with `--root`, which the gated config replaces.

## Untested until merge

- `doctor.test.mjs` and `drive.test.mjs` in the Linux `gate-exec` job (they pass on macOS with a scrubbed environment).
- The `drive-cleanup` driver on Linux, where `/tmp` is shared between users: the owner check (`mine`) is exercised there only by the table test.
