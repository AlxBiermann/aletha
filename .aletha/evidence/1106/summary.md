## Summary

Run `pnpm exec vitest run --config vitest.config.ts packages/cli/src/correct/suggest-replay.test.ts --reporter=verbose` to replay `aletha correct suggest` offline on a frozen copy of this repository's correction queue. The ticket asked for a repeatable evaluation of #1105: every row whose class has at least two rows is taken out once, its note is the query, and the advice is compared with the row's recorded class. The replies come from a synthetic word-count baseline, not from a model, and the test prints `synthetic replay: eligible=12 exact=10 wrong=1 abstained=1 skipped=0 shortlist-misses=0`. That line measures the baseline on 12 rows; it says nothing about what a model would advise, and no accuracy is required. No command, queue, policy, ledger, gate or skill changes.

## Changes

- Freeze `fixtures/corrections/suggest/replay/queue.json`: the class and the note of the 29 rows of `.aletha/corrections.jsonl` at commit `3ddc9d1f`, in queue order, with the commit, a digest of the rows and the counts (29 rows, 12 eligible). Sources, dates and rules are left out.
- Freeze `fixtures/corrections/suggest/replay/answers.json`: one reply per held-out row, marked `"origin": "synthetic"` with the method in words, each bound to the SHA-256 of the exact request it answers.
- Run each fold through the real `correct suggest` action against a loopback stub in a scratch repository. The stub answers only the request a reply is bound to. A stale projection digest, another schema, answers of another projection, a missing, an extra or a wrongly bound reply ends the replay without a score, and nothing is asked in its place.
- Score afterwards: exact, wrong, abstained and skipped add up to the eligible rows. A row whose class was pruned at the 255 limit stays in the count and is shown apart as a shortlist miss. The recorded class is read only by the scorer.
- Check on every run that the committed answers are exactly what the baseline gives again from the request text, and that the projection holds only classes, notes and provenance.
- Describe the method, how to read the line, its limits and the commands that regenerate both files in the `correct-suggest` feature map; drive `correct` and `correct-suggest` again.

## After merge

none

## Risks and deviations

- The helper is `packages/cli/src/testing/suggest-replay-fixture.ts`, exported through `packages/cli/src/testing/index.ts`, not `packages/cli/src/correct/suggest-replay-fixture.ts` as the ticket first listed: `gate:dead-code` judges a file under `correct/` that only tests reach as production code (as in #1059). The ticket's Scope was changed to these two paths before the first edit.
- The projection keeps the notes word for word. All 29 were read before freezing: no credential, personal name, e-mail address, link or home path; they name roles (owner, reviewer), files, and issue, pull request and run numbers of this repository, as the committed queue already does.
- The replay runs the action in the test process, like the in-process cases of `suggest.test.ts`, not the CLI as a child process: 36 folds per run stay under a second, and the test can see every address the process fetched from.
- The snapshot has 23 classes, so nothing is pruned there and its shortlist misses are 0 by construction; the limit is covered by a control with 256 classes.
- The request digests bind the model name of the scratch policy, the wording of the questions, the order of the options and every note. A change to the questions in `packages/core/src/correction-suggest.ts` makes this test fail until `answers.json` is regenerated with the commands in the feature map.
- No baseline entry changed: the ratchet counts 327 lines in the new test file against its limit of 600, and 373 in the helper against 400.
- The helper keeps its own list of the classes that are no real class (`unclassified`, `dismissed`, `revert`, `workaround-comment`) instead of sharing one with `packages/core/src/correction-shortlist.ts`, which is outside this ticket's Scope. If core ever drops another class, the replay test fails on the snapshot: first because the requests no longer match their recordings, and after `answers.json` is regenerated because of a shortlist miss.

## Untested until merge

No model and no hosted provider were asked, and no real recording exists: the path for consented recordings (`replay` and `score` with another `origin`) is exercised only with synthetic and hand-changed replies.
