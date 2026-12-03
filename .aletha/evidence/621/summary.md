## Summary

`aletha gate run --edited <path…>` is new: it runs, over the files an agent just edited, the rows of `.aletha/gate.json` that carry the new field `edit`. It is the first piece of per-edit format and lint feedback (#26, PRD J2 step 3); the hook that calls it after each edit is #623. Nothing changes for a repo whose rows have no `edit`: `run`, `changed` and `--changed` work as before. This repo's rows get their `edit` commands in #624.

## Changes

- A row may carry `edit`, a shell command with `{files}`. The parser refuses it without `{files}`, blank, with a NUL byte, and on a built-in row (`use`).
- `gate run --edited <path…>` runs only the selected rows with `edit`; the others, built-ins included, are not listed. A row with `files` gets the edited files its globs match, one without `files` gets all of them. `{files}` is filled as for `changed`: sorted, single-quoted, with `./` before a leading `-`.
- An edited path counts when it is a regular file inside the judged tree. A path outside it, a missing file, a directory and a symlink are dropped, so a hook cannot point a check at a file elsewhere.
- A row left without files is skipped (`no edited files`), as is one whose command would pass 64 KiB (`edited files too long`). An edit run never falls back to the whole tree.
- `--edited` is refused without a path, together with `--changed`, `--fix` or `--phase`, and when no selected row has `edit`. A run over the edited files that checks nothing must not report GREEN, just as a `--phase` that selects nothing is refused.
- The `gate-run` driver covers the run with the new fixture `fixtures/gate/edited/`. `docs/architecture/gate-runner.md` and the `gate-run` map describe it.

## After merge

none

## Risks and deviations

- **`edit` is a field of its own, not `files` plus `changed`.** `files` also narrows `--changed`: a lint row with `files` would make the stop hook lint only the changed files, and lint rules that look across files would miss problems. So the per-edit command does not reuse that mechanism.
- **P1 covers the CLI tests too.** The ticket's P1 named only the core test file, but the path filter (outside, missing, directory, symlink, a path through a directory link out of the tree) lives in the CLI. The issue's P1 now also runs `packages/cli/src/gate/run.test.ts`; `ship --criteria-changed` records the change.
- **A repo without `edit` rows gets a refusal, not a silent GREEN.** The per-edit hook (#623) has to treat that refusal as "nothing to run here" and stay silent.

## Untested until merge

none
