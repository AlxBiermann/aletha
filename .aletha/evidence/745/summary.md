## Summary

`aletha update` now writes: run without `--check`, it brings the files `aletha init` wrote up to
the installed Aletha. It replaces a file nobody changed, creates a new one, and for a file
somebody changed it writes nothing and prints the difference instead, so a person decides. A
repository that upgrades Aletha runs `aletha update`, reviews the printed diff, and commits with
the `git add … && git commit` line it prints; `aletha update --check` keeps working as before.

## Changes

- `aletha update` without `--check` replaces untouched files that are behind (`replaced: <path>`)
  and creates new ones (`created: <path>`). Right before each write it checks the path again from
  the root and stops when a folder on the way became a symlink or the file changed since it was
  read, so nothing lands outside the repository or overwrites an edit made meanwhile.
- A file changed locally is not written; its line is followed by a diff headed
  `--- <path> (this repository)` and `+++ <path> (aletha <version>)`.
- A file deleted locally stays deleted: `deleted locally: <path>: aletha init creates it again`.
- `.aletha/installed.json` is rewritten last: it records what was written, adopts the current
  files of a repository set up before the manifest, and records the rendering a changed file was
  shown (also for a changed file the manifest did not know), so `--check` is green on it after one
  `update` until the template changes again.
- Written files the repository's policy protects (hook files, workflow, gate config, ratchet
  config, policy) are named on a `protected:` line: their pull request waits for a human merge.
- A failed write stops the run with what was written so far and leaves the manifest untouched; the
  next run takes up where it stopped. A second run writes nothing.
- `update` and `update --check` now also refuse a policy file `init` refuses when the repository is
  known (before, only when it was not), as `init` does.

## After merge

none

## Risks and deviations

- The ticket names no rule for a deleted file inside the generator skill's folder that is still
  there: `init` keeps the folder as a whole and would not create the file again, so that line says
  `aletha init creates it again with the whole skill, once .agents/skills/create-verification-skill is moved away`.
- The `--check` tests moved from `packages/cli/src/init/update/run.test.ts` to `check.test.ts`, so
  `run.test.ts` holds the writing mode's tests the proof criteria name and both stay under 400
  lines. The `--check` planning moved from `update/run.ts` to `update/plan.ts`; the writes are in
  `update/write.ts`. All three are inside the Scope `packages/cli/src/init/update/**`.
- A `current` file whose manifest entry records an older hash gets its entry updated to the
  current hash, so a later template change replaces it instead of showing it as changed.
- Scope gained `.agents/skills/verify-aletha/features/init-detect.md`: its `covers` names
  `packages/cli/src/init/index.ts`, so its note on the `update` command changed with it.
- Proof criterion P3 changed after review: a changed file without a manifest entry now gets one
  recording the rendering shown (the frozen text said "none"), since otherwise `--check` stayed
  red on it forever; the PR is shipped with `--criteria-changed`.
- The diff of a changed file is shown on every run, not only the first after a template change.

## Untested until merge

none
