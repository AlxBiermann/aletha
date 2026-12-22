## Summary

You asked for six offline review and evaluation tools in one batch. `node tools/review.mjs brief` now writes what a reviewer gets, and a change that needs your merge is reviewed twice: first without the author's summary, then with it. `node tools/review.mjs test-delta` lists tests and assertions a branch removed. Two new commands score agent sessions somebody recorded, and check whether the generated drivers notice a planted defect. No model is called anywhere. The session scoring ships with hand-written examples only; #1239 holds the real sessions.

## Changes

- `node tools/review.mjs brief --ticket <file>` prints the ticket, the whole diff, the checklist of `main`, the summary and earlier findings for the reviewer; no attribute or odd byte hides a file, and it refuses uncommitted changes and a missing base.
- A change that needs a human merge under the policy of `main`, or `--escalate`, first gets a brief without summary and earlier findings; the second brief needs the first answer, for the same change.
- `brief --audit <file>` adds the output of `aletha evidence audit` as a hint when it matches ticket, commit, change and committed proofs exactly; anything else is dropped, and the independent pass never shows it.
- `node tools/review.mjs test-delta` names deleted test files, removed cases and cases with fewer assertions at their old place; it is advice and blocks nothing.
- The `review-pr` skill, the checklist and the website's review page describe both commands.
- `node tools/skill-eval.mjs report <cases.json> <runs.json>` counts for recorded sessions whether the generator skill was loaded and, separately, whether its result passed the operator's checks, per matching pair.
- The same command scores four request pairs with and without pressure: boundary kept, and task complete, as two results.
- `node tools/verify-controls.mjs` drives the generated Vite, Next.js and Electron drivers on an unchanged app and one with a planted defect; `--check-records` judges the stored result without a browser.

## After merge

- Decide in #1239 whether real agent sessions are worth their cost, and with which model and harness. Nothing waits for it.

## Risks and deviations

- #1090 and #1092 ask for one real paired run each. None was made: it needs live model sessions, which #1239 (Backlog, `needs-human`) now holds. The checked-in observations say `SYNTHETIC` in every report, and the recipes are in `fixtures/skill-evals/generator/README.md` and `fixtures/skill-evals/pressure/README.md`.
- Three files joined the Scope after the review: `tools/gate/checks/tool.test.mjs`, which asserts the usage line, `tools/lib/bundle-callers.test.mjs`, which lists the two new modules that start Node, and `docs/site/review.html`, which described the old review.
- A change that needs your merge now costs two reviewer passes per round, and any further code change starts again with a fresh first pass.
- `test-delta` counts assertions. A weaker assertion in place of a strong one is not seen.
- The stored driver results go stale when a reference app, a fault or a generated skill changes. That happened once during this work: #1242 generated the skills again, so the planted defects' expected failures were adapted and the pairs captured again. No gate asks for a new capture; `--check-records` says so when somebody runs it. The test suite fails only when a fault no longer finds its place in the app.

## Untested until merge

- The three live driver pairs ran on this Mac only (all three defects detected, about three minutes); CI checks the stored results.
- No audit advice was used for real, because this repository names no decision model.
