## Summary

The ticket asked for the last slice of K-1: `aletha level` printed `reached: none` for every repository, because five criteria had no measurement. Now the level table reads the five repository signals of #485 for them, a rate counts only when it rests on at least 20 changes (or CI attempts), and the command reads the signals from the files of the commit `--ref` names, never from the working directory. A repository that has the files Aletha writes reaches level 1; this repository reaches no level, measured at `f35f907`: four of its five signals are 0. No signal and no threshold was loosened to change that.

## Changes

- The level table has a second kind of measure, `{ signal, op, threshold }`, and the five criteria that were `measure: null` read `verified-features`, `ratchet-baseline`, `stop-hooks`, `gate-workflows` and `enforced-classes`, each `>= 1`. The schema refuses an unknown signal, a measure with both `reads` and `signal`, a measure with neither, and a signal in a demotion trigger.
- New table field `minSample: 20`. A criterion on a rate whose sample is below it prints `[open] …: sample too small: changes 3 (needs >= 20)` and is never met, also when the rate is perfect or empty; a demotion trigger below the sample does not hold. Counts such as `evidence_changes` have no sample.
- `aletha level` lists the files of the judged commit with `git ls-tree` and reads their text with `git cat-file blob`: an uncommitted edit, deletion or new file changes nothing. Symlinks and submodule entries are not listed, and a file above 1 MiB is not read.
- A signal line prints the value and what was found: `[met] stop gate active: stop-hooks 1 (needs >= 1): the stop command is wired for claude (.claude/settings.json)`.
- Under the levels the command prints one line per signal that says what it does not show (for example that no ruleset is read, so "required checks" means only that the workflow file is there).
- `--min-sample` now defaults to 20. A higher value raises the table's rule; a lower value does not lower it.
- Level 4 still has no criteria and is never reached.
- The `level` driver, its feature map, `docs/architecture/maturity-levels.md` and `docs/architecture/level-signals.md` describe the signals, their limits and the minimum sample.

## After merge

none

## Risks and deviations

- This repository reaches no level. `node packages/cli/src/bin.ts level --ref f35f907fb25d8a9804aacee368a2c472a38758b9 --until 2026-11-25` prints `verified-features 0`, `ratchet-baseline 0`, `stop-hooks 0`, `gate-workflows 0`, `enforced-classes 5`, evidence share 0.9939 and revert rate 0.0000 (both met), flake rate not measured, `reached: none (level 0 is open)`. It changes when the features of `verify-aletha` are driven with `--record` and the gate row, stop hooks and workflow use the product's commands instead of the Stage 0 tools.
- A repository that has all the files reaches level 1 and is then held back by the sample: with fewer than 20 changes in the 30-day window the evidence share and the revert rate read `sample too small`, and the flake rate needs a snapshot with at least 20 CI attempts. The tests show this on a repository built from the output of the `init` planners, a computed run record and one correction with a rule.
- A `[met]` on a signal means the files are in the commit. Whether GitHub requires the checks, a harness loads the hook, or the named check exists is not read; the command says so on every run.
- The signals are always those of the commit `--ref` names. `--until` with an earlier day moves the window of the metrics, not the tree.
- Changed output for existing users: a window with fewer than 20 changes used to print its rates as met or open and could trigger the demotion rule (one revert among three changes). It now prints `sample too small` and does not trigger.
- A window without any change used to print `[not measured] …: revert_rate is empty`; it now prints `[open] …: sample too small: changes 0 (needs >= 20)`, as the ticket defines for an empty rate.
- `--min-sample` raises the rule by judging with the larger of the option and the table's 20. The ticket only says a lower value does not lower it; the raising direction is from the assignment.
- The bounds of the tree read are not in the ticket: no file above 1 MiB, at most 2000 read attempts (one git process each, a failed read counts) and 32 MiB in all, in the order git lists the files. A file left out is not read and its signal is 0 with `its text was not read`. The count and total bounds came from the review, so that a judged repository can make the command start at most 2000 processes for file texts and hold at most 32 MiB of them.
- The text of each needed file is read with one `git cat-file` call per file (74 at `f35f907`). The whole command took 21 s on this repository while the machine's load was about 40; how much of that is the tree read was not measured separately.
- `aletha verify drive --record` hashes the files in the working directory; `aletha level` hashes the blobs of the commit. In a checkout that rewrites files (`core.autocrlf`, an `eol=crlf` attribute, a clean filter) `aletha verify lint` passes and `verified-features` is 0 for the commit. Not changed here: the record's side is outside this ticket's Scope.
- The schema also refuses a measure with neither `reads` nor `signal` (message at `…measure`); before, a missing `reads` was reported as `…measure.reads: required`.
- Scope gained one file before `start`: `docs/architecture/level-signals.md`, which said that no command reads the signals yet. Criterion P8 was worded more precisely before `start` (same command).
- The driver keeps its repository files under `fixtures/level/repo/`; the ESLint config and the run record are written at run time. The stop-hook fixture is a copy of what `planStopHook` plans for Claude Code; the unit test, not the driver, uses the planner itself.
- P1 and P2 read commit `f35f907` of this repository: they need that commit in the checkout, so a shallow clone fails them. The CI job `gate-exec` checks out with `fetch-depth: 0`.

## Untested until merge

- The tests and proofs ran on macOS only, the four test files once with `CI=true` and without `GH_TOKEN` and `GITHUB_TOKEN`. No Linux runner has run them, and none will before 2026-12-01. The tree readers' test creates symlinks and a submodule entry with git plumbing; both exist on Linux.
- One test cuts the end off a loose git object and expects `git ls-tree -l` to still list the file and `git cat-file blob` to fail. That is how git 2.54.0 on this machine behaves; the git of the Ubuntu runner was not tried.
- No repository that `aletha init` itself set up and `aletha verify drive --record` itself recorded was read by `aletha level` in one run: the tests join the planners' output with a record they compute.
