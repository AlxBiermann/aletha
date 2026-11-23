## Summary

A class proposal now has to prove its check, as the PRD asks for L-2: `trellis correct propose` runs the proposed check on a temporary copy of the commit the proposal cites, where it must fail, and on a temporary copy of the working tree, where it must pass. Only then does it print `valid`. Nothing runs inside the repository: both copies live in a temp directory that is removed on every way out, also on Ctrl-C. The worked example from this repository proves its check against real history, and the load flake #210, which was really a late signal handler, is refused because the check does not fire at the commit it cites.

## Changes

- `trellis correct propose <file>` runs `check.setup` (when set) and `check.command` in a copy of `failsAt.commit` with only the check's own files added, then in a copy of the working tree (uncommitted and untracked files included, ignored files and `node_modules` left out); it prints `fails at <commit>: exit <n>`, `passes on the working tree: exit 0` and `valid`.
- It refuses a check that passes at the cited commit, still fails on the working tree, cannot start (exit 126 or 127), crashes or is killed by a signal, times out, or whose setup fails, and shows the last 40 lines of that run with the temp path replaced by `<copy>`.
- Each command gets `--timeout` seconds (default 600); then it is killed together with everything it started.
- The check runs with a small environment: no GitHub tokens, no App or git variables, and no `PATH` entry inside the repository (so it cannot use this checkout's installed tools). It is still code with your rights; the owner's merge of the correction PR remains the review.
- A check file that git ignores, or that would land on a directory or behind a symlink at the cited commit, is refused before anything runs.
- New options: `--transcripts <dir>` keeps both runs' full output, `--no-run` only validates the file as before (the two together are refused).
- New skill reference `.agents/skills/correct/references/proposals.md`: how to write a proposal and turn a class into a `correction` ticket whose first proof is `correct propose`.

## After merge

none

## Risks and deviations

- Before starting I tightened the ticket: an allow-list environment instead of only removing two tokens, exit 126/127 and kills refused as "cannot start" or "killed", ignored or badly placed check files refused, and the `--transcripts` and `--no-run` options.
- A check that needs packages installs them in `setup` (in this repo `pnpm install --frozen-lockfile --offline --ignore-scripts`, about a second per copy here); without the packages in the local pnpm store that install fails offline.
- The copy of the cited commit comes from `git archive`, so files marked `export-ignore` at that commit are missing there, and submodules are empty.
- The commands run with `/bin/sh`; Windows is not supported.
- The runner repeats the gate runner's process handling instead of sharing it, because this ticket could not change the gate's files; #332 merges the two.

## Untested until merge

none
