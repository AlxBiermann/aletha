## Summary

Eight follow-ups and half of a ninth from this run's reviews and CI. A pull request's own test code can no longer swap the results that our three check runs are made from. A big change that already had two full reviews now gets a third one only when a later fix touches a listed gate, token or merge path, or is larger than 200 lines. A red check no longer loses its output when several commands run at once. On Linux, screenshots of a hidden Electron window work, so the `fixtures` job drives that skill too. The PHP checks ignore files that Symfony writes itself.

## Changes

- #1249: the job `publish` takes the results by the ID of the upload, and only when there is one; the jobs that may write use no cache.
- #1257: `node tools/review.mjs brief` says after a fix whether the same reviewer looks at the change since, or a fresh one starts again; `review.json` and the PR text list the rounds. The list of paths and the size are in `.aletha/policy.json` under `review`, and only the version on `main` counts.
- #1246: `gate run` and `correct propose` take a command's output only after its pipes were read to the end. Before, 8 commands side by side on Linux lost it in 1484 of 1500 runs; now in none.
- #1250: `aletha drive web attach` keeps a one-pixel screencast running, which makes Chromium draw a hidden window on Linux; the `fixtures` job drives all four features of the Electron skill.
- #1234: in an app that requires `symfony/framework-bundle`, `aletha rules` and the PHPMD step skip the PHP below `var/` and `config/reference.php`; every other PHP repository is judged as before.
- #1259: each approval in the metrics snapshot says whether the reviewer may write and whether it is for the merged head. Nothing reads the two facts yet.
- #1243: the Solid fixture uses `parse5` 8.1.1, without the known denial-of-service hole.
- #1241, #1260: the review brief also spells out the two Unicode line separators; `verify-controls` never takes a driver's own step named `stop …`, or a missing step, for a caught fault.

## After merge

none

## Risks and deviations

- #1257 is your decision: the ticket proposed the bound, and merging this accepts it. To change it, edit `review.freshPassPaths` or `review.freshPassLines` in `.aletha/policy.json`.
- This pull request had one review with two passes; its fixes went back to the same reviewer as a change since, by the orchestrator's rule of 2026-12-22.
- That a two-pass review really took place rests on the author's record, as before. The tool checks that each named commit is in the branch and holds the recorded change.
- The bundle in `tools/vendor/` does not know `rounds` yet: until the next promote its `correct collect` and hotspots skip a review record that has them. This pull request's own record has none, because `main`'s check judges it.
- A check that leaves a process running outside its group, with the output still open, now holds the gate for one second more.
- A repository with a PHP gate from an older version keeps its PHPMD step until `aletha update` proposes the new one.
- `parse5` is overridden in the fixture because no release of `babel-plugin-jsx-dom-expressions` takes a patched one; the app builds and passes its smoke and its drive.
- #1259 stays open: the post-merge sample still counts every approval, because the file to change came with #1229, after this batch was built. The tested patch is a comment on #1259. The proof P9 was changed to the half that is here.
- The trust quota does not use the two new facts about approvals: it asks whether a person read the change, not whether the approval was good enough to merge.
- #1249 and #1250 rest on what the actions and Chromium do today; the Electron fix was driven in a Debian container and on macOS.

## Untested until merge

- #1246: P6 was recorded on macOS, where its new case also passes without the fix. A stress run in a Linux container showed the loss and the cure; in CI `gate-exec` runs P6 on Linux.
- A replaced artifact on GitHub: only the workflow's text and the pinned actions' sources show that the download fails then.
- The `fixtures (electron)`, `fixtures (solid)` and `audit (solid)` jobs and the three check runs show their result on this PR.
