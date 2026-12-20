## Summary

Run `pnpm exec vitest run --config vitest.config.ts packages/cli/src/correct/screen-replay.test.ts --reporter=verbose` to replay correction screening offline on a frozen, hand-labelled corpus of this repository's comments before any screening cutoff is chosen (#230). The ticket asked for an evaluation through the production request builder (#1131), the `decide` answer matcher (#228) and `readNoul` with trial bands only. All recordings are synthetic, so the test prints `screening replay: reviews=0 lines=62 proxies=17 synthetic=8 groups dev=14 held-out=8`, pipeline counts per family, stratum, split and band, and `not measured` for the clear-no misses of every family, split and band. GitHub still has no review thread start on any merged pull request (0 of 486, counted on 2026-12-20). No command, policy, threshold, gate or production source changes.

## Changes

- Freeze `fixtures/corrections/screening/labels.json` at `7ec50fa8`: 62 untagged comment lines from 12 commits (1 correction, 55 not, 6 ambiguous), 17 findings of committed review records from 6 merged pull requests kept apart as proxies (14 correction, 2 not, 1 ambiguous), and 8 hand-written synthetic items in 4 groups. It also records revision, inventory, sampling, split and labelling rules, and a digest without labels next to a digest of the labels.
- Hold out whole groups: within each family and stratum, every third group in a hash order (4 of 12 commits, 2 of 6 pull requests). Commits and pull requests never span the two splits.
- Freeze `replay.json`: one synthetic recording per batch (16), bound to its group, its question names, the SHA-256 of the exact body `decide` sends and the answering model. A test checks that the file can be made again from the request text alone, whatever the labels say.
- Replay through `buildScreeningBatches` and the real `decide` on an injected transport, so no text leaves the process. These are refused before `decide` or `fetch` runs, with no score: a changed projection, a duplicate id, a commit or pull request split over groups or under another name, a missing, extra, swapped or stale recording, another model, a status the client retries, a missing question, a wrong answer type. A body that changes at send time ends the replay instead of counting as unavailable, and so does a skip of a batch whose recording answers it. Only the synthetic groups also go to a loopback stub through the real `local` adapter. That stub sees exactly their keyless requests and closes in cleanup.
- Count `yes`/`unsure`/`no`/`unavailable`, false positives and clear-no misses for each row, or `not measured` for misses in a row with no answered labelled correction. Lines also count positives not added (unsure and unavailable too) and reviews count retained/excluded. Misses count as measured only for an approved `recorded` file, per family and split, with an answered labelled correction in the true stratum. Hand-counted controls cover each outcome, both band boundaries and a failing trial. The counts live in `packages/cli/src/testing/screen-replay-score.ts`.
- Describe the method, denominators, results and limits in `docs/architecture/correction-loop.md`, and the recipe and re-recording command in the `correct` feature map. That map also covers the helper and the fixture now, and the `correct` drive ran again unchanged.

## After merge

none

## Risks and deviations

- The helper is `packages/cli/src/testing/screen-replay-fixture.ts` plus `screen-replay-score.ts`, each exported by one line in `packages/cli/src/testing/index.ts`, not `packages/cli/src/correct/screen-replay-fixture.ts`. `gate:dead-code` would judge a file under `correct/` that only tests reach as dead production code, and `gate:boundaries` lets a test reach `testing/` only through its entry. The scores sit in their own file to keep each file under its 400-line limit. I changed the ticket's Scope as the App each time before the change: the path before the first edit, then the entry line, then the score file. #1146 also lists that entry file, for its generator path list, a few lines below the new exports.
- One labeller, the implementing agent, labelled each item once, from its text alone. There is only one positive real line, and the held-out commits hold none. The 4 marker-enriched commits do not show the repository's rates. These counts cannot qualify a band.
- The proxy sample skips review records whose findings quote the repository's former name: `tools/former-name.test.mjs` refuses that name outside evidence records, and renaming it in the fixture would break the exact text projection. The first full-suite run before push failed on the record of #735 for this reason; the record of #519 took its place. Its sampling rule in `labels.json` says so.
- Proxies are agent reviewers' findings and have no attached hunk. The production review question needs one, so they are counted unavailable under `band=none` and are never asked. No hunk was invented, and no proxy was relabelled as a GitHub thread start.
- Proxy text, line text and paths are committed as they already stand in this public repository. Before freezing, each item was read: no credential, personal data or link outside `example.invalid`. The test refuses home paths, e-mail addresses and token shapes.
- The replay rebuilds each untagged line's identity and row in its local source form (`<sha>:<path>:<line>`). Only the text goes on the wire, and neither identity nor row is queued.
- No baseline entry changed; the new files are under their size limits.

## Untested until merge

No model or hosted provider was asked, and no approved recording exists. The measured path (`origin: "recorded"` with an `approval`) is exercised only with hand-written control answers.
