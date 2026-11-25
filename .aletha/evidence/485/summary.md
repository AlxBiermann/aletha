## Summary

The ticket asked for the five signals that stand for the level criteria no metric measures, as pure functions in `@aletha/core` that read the files of one commit. They are there: `repoSignals` takes the list of a tree's files and the text of those it reads, and returns per signal a number and one line that names what was found or the first thing that is missing. Nothing changes for a user of the repo yet: no command prints the signals and the level table does not read them; that is the next slice (#486). Measured on this repository at `e3e8f14` the five signals are 0, 0, 0, 0 and 5, so by these signals this repository reaches no level today. No signal was loosened to change that.

## Changes

- `repoSignals(files, sha256)` returns `verified-features`, `ratchet-baseline`, `stop-hooks`, `gate-workflows` and `enforced-classes`, each with `value` and a `detail` of one line and at most 600 characters; a file that is missing, was not read, is no JSON or breaks its schema gives 0 with the reason and never throws.
- Each signal counts only the form the product writes: a verified feature map backed by its run record (the check of `aletha verify lint`), the three files of baseline mode with a gate row that runs `ratchet check`, a hook file with the stop command of `planStopHook`, a workflow with a `pull_request` trigger and the lines `gate run … --results` and `gate publish … --results`, and a correction class with a `gate:`, `ci:` or `hook:` rule.
- `signalPaths(paths)` names the files whose text the signals need, so the reader of a commit loads only those.
- `SIGNAL_LIMITS` holds one line per signal that says what a value above 0 does not show, in the ticket's wording; #486 prints them.
- `init-hooks.ts` gets `stopHookPath` and `stopHookWired`, so the hook-file layouts of the four harnesses stay in one file; the signal uses both.
- One group of tests pins planners and signals together: what `planStopHook` writes for each of the four harnesses is wired, what `renderGateWorkflow` prints counts as one gate workflow, and the config name `initialGateConfig` passes to ESLint is one the signal looks for. No planner output and no matcher had to be changed for that: they agreed.
- New `docs/architecture/level-signals.md` with its index line: per signal the files it reads, what it shows, what it does not, what is not counted, and this repository's measured values.

## After merge

none

## Risks and deviations

- This repository, measured at `e3e8f14` with a real sha256 (2735 regular files, 76 read): `verified-features` 0 (all 32 maps of `verify-aletha` say `status: verified`, none has a run record), `ratchet-baseline` 0 (the `ratchet` row of `.aletha/gate.json` runs `tools/gate/run.mjs --row ratchet`), `stop-hooks` 0 (`.claude/settings.json` and `.omp/hooks/pre/aletha.ts` run the wrapper `tools/hooks/stop.mjs`), `gate-workflows` 0 (no workflow holds `gate run` or `gate publish`), `enforced-classes` 5 (of 19 classes; 11 name only a test file, a tool, a config file or a skill as their rule, 3 have none). Once #486 puts the signals into the table, this repository reaches no level until its features are driven with `--record`.
- Stricter than the ticket's sentence, on the planner's side: a Cursor hook file without `version` is not wired. `planStopHook` treats such a file as not done and adds the key, and its layout comment says Cursor requires it.
- Stricter than the ticket's sentence: a rule word must go on after the prefix (`gate:lint`), so a bare `gate:` names nothing and is not counted.
- `ratchet check`, `gate run`, `gate publish` and `--results` are matched as words with blanks around them, not as substrings (`ratchet checker` and `myratchet check` are not counted).
- A comment after an inline trigger is cut off before the match, so `on: push # pull_request` is no trigger. The ticket only names whole comment lines.
- A handler's `timeout` is not judged: a stop hook with a timeout below the gate's budget counts. The ticket defines wired by the command alone; the doc says so.
- The run record's hashes were taken over bytes; the signal hashes the text the caller read. A skill file that is not valid UTF-8 is therefore not counted. #486 has to hash UTF-8 text the same way `aletha verify lint` hashes bytes.
- With no gate workflow, `detail` names the file that lacks the fewest of the three parts; among equals the first by path, which can be an unrelated workflow (for this repository `audit.yml`).
- The code is three files (`repo-signals.ts`, `repo-signals-files.ts`, `repo-signals-verify.ts`, 470 lines together): the ticket allows the split above 400 lines.
- A `detail` longer than 600 characters is cut and ends with `…` (for example the list of classes of a queue with dozens of enforced classes); the `value` is whole. Not in the ticket; it came from the review, so that a file's content cannot make the line arbitrarily long.
- The omp module is matched by its first `STOP_COMMAND` line; no TypeScript is parsed, so such a line inside a block comment counts. The doc says so.
- Two constants are repeated instead of shared (review nit, left): the path `.aletha/baseline.json` also stands in `packages/cli/src/ratchet/index.ts`, and the pattern of a feature map's path also stands, unexported, in `packages/core/src/verify-skill.ts`. Sharing them means changing files outside this ticket's Scope.
- The export line in `packages/core/src/index.ts` sits directly after the `evidence.ts` exports, not in alphabetical position, as the orchestrator asked.
- Scope lost one line before `start`: `.agents/skills/verify-aletha/features/init.md`. #468 has not merged, that map does not exist, and no feature map covers `init-hooks.ts`.
- Not changed, outside Scope: `docs/architecture/maturity-levels.md` still calls the signals "an open owner question on #23". The new doc states the decision; #486 changes the table and that page.
- P3 reads three files of commit `f35f907` with `git show`: it needs that commit in the checkout, so a shallow clone fails it. The CI job `gate-exec` checks out with `fetch-depth: 0`.

## Untested until merge

- The tests and proofs ran on macOS only, the two test files once with `CI=true` and without `GH_TOKEN` and `GITHUB_TOKEN`; no Linux runner has run them, and none will before 2026-12-01.
- No file is read from a disk or from git by the signals: the reader of a commit comes with #486, and with it the first run over a real tree inside the product. The measurement above used a throwaway script, not product code.
