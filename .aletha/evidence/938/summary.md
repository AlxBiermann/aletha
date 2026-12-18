## Summary

Get a second agent to review code before marking a local task Done. New local gates check that the review is for the same change as the proofs and that every blocker and major finding has an answer. The commands also work in repositories with tracked Aletha files.

## Changes

- Run `aletha review hash` to get the change key and `aletha review check` to check the record beside the proofs. Off a task branch or for Markdown alone, no record is needed.
- `aletha init --local` installs `review-task` with a checklist. The new `work-task` instructions put review before `aletha task done`.
- New local gates run `aletha/review` after evidence. A missing, invalid or stale required review keeps a task In progress.
- `aletha task pr` checks a supplied review before pushing and shows the verdict, findings and resolutions after the evidence.

## After merge

none

## Risks and deviations

- Existing local files are kept. To opt in, rerun `aletha init --local` for the new skill, add `{ "id": "review", "use": "aletha/review" }` after evidence in the local folder's `.aletha/gate.json` and follow `review-task` before completion.
- The record cannot prove the reviewer was independent. Keep secrets out of findings and proof output; both are published.
- Scope added the shared change-key and branch readers, the evidence check, the installer type and its feature map, the gate driver's known-check list and the protected built-in pin in `tools/lib/bundle-callers.test.mjs`. This repository keeps its own review gate.
- An in-tree local tracker excludes its numbered task JSON records from the proof and review key so that recording Done and the pull request URL does not invalidate them. Task bodies still count. A same-named tag no longer hides a task branch.

## Untested until merge

none
