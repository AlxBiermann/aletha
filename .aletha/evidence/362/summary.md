## Summary

This PR ends the Actions-minutes override (2026-11-23 to 2026-12-01), now that `main` has green CI again. The override entry leaves `.aletha/policy.json`, and `docs/architecture/actions-out-of-minutes.md` becomes a dated record in past tense: what happened, how PRs were verified and merged meanwhile, what that did not cover, which commits went in under it, and what the first real CI runs showed. Nothing changes for an agent's work: merges go through the required checks again, as before 2026-11-23.

## Changes

- `.aletha/policy.json`: the `overrides` entry granted on 2026-11-23 is removed, and with it the `overrides` key (both policy readers treat it as optional; P1, P2, P3).
- `docs/architecture/actions-out-of-minutes.md`: past tense; adds the batch verification (emulated squash merges, the full gate on the merged tree, a tree-hash check after the merge), the six workflow files that changed without running, the commit range, and the first green runs with their URLs (P4).
- `docs/architecture/security-checks.md`: "Required checks" no longer points at the override (P5).
- `docs/architecture/this-repo.md`, `docs/architecture/evidence.md`, `docs/architecture/drive.md` and the `drive-electron` feature map: the sentences that described the override as current are in past tense.
- Commits merged under the override: 111 on `main` (first parent), from `1c86dee1` (2026-11-24, #355) to `30c50cbc` (2026-11-29, #573), listed in full in `.aletha/evidence/362/P6.txt` (`git log --first-parent --format='%h %ad %s' --date=short --abbrev=8 1c86dee^..30c50cb`; count in P7). No CI run tested any of them alone; the first run that covered their combined tree is the dispatched `gate` run at `30c50cb` (https://github.com/AlxBiermann/aletha/actions/runs/46715283497): `gate`, `gate-exec`, `workflow-lint` green on the first try.
- First real runs: `fixtures` and `ruleset-drift` green on `30c50cb`; `audit` red there for an advisory published meanwhile (#574, fixed by #575, `audit` green on `2f58bc2`); `metrics` red for a GitHub 502 (#576). PR #575 ran `gate`, `gate-exec`, `workflow-lint` and `evidence-link` green (https://github.com/AlxBiermann/aletha/actions/runs/46719417041) and `audit` green (https://github.com/AlxBiermann/aletha/actions/runs/46719416948); the push run on `2f58bc2` ran `gate` green (https://github.com/AlxBiermann/aletha/actions/runs/46725874871).

## After merge

- Question, no change made here: the admin bypass in the `main` ruleset (`bypass_actors` in `.github/ruleset-main.json`, repository role 5, pull requests only) was there before the override and stays as it is. Do you want to keep it now that CI runs again? To review it: GitHub, repository `AlxBiermann/aletha`, Settings, Rules, Rulesets, `main`, "Bypass list"; any change goes through a ticket that changes `.github/ruleset-main.json` and then `node tools/setup/github.mjs --apply`.

## Risks and deviations

- The ticket's start condition said "one green `gate` and one green `gate-exec` run, event `push`". `gate.yml` runs `gate-exec` and `workflow-lint` only when the event is not `push`, so that cannot happen. The ticket was reworded before `start` to what the workflow produces: the dispatched run on `30c50cb` (all three required jobs), PR #575's run (all three on the commit's own PR) and the push run on `2f58bc2` (`gate`).
- The ticket named `docs/architecture.md` "This repo vs. the product"; since #291 that text lives in `docs/architecture/actions-out-of-minutes.md` and `docs/architecture/this-repo.md`. Scope was extended before `start` with `this-repo.md`, `evidence.md`, `drive.md` and the `drive-electron` feature map, which still described the override as current.
- The ticket asked to name for each commit the first CI run that covered its tree. No run covered any of them alone; the summary names the one run that covered their combined tree instead.
- The full commit list lives in the P6 transcript, because a bundle folder may hold only `evidence.json`, `review.json`, `criteria.json`, `summary.md` and the `P<n>.txt` transcripts.

## Untested until merge

none
