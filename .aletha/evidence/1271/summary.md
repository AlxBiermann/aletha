## Summary

The gate, the stop hook and the job `publish` of this repository run an older copy of our own CLI, last updated with #1177. This pull request brings that copy up to #1276 and uses what it adds. The daily metrics run now also keeps the maturity levels, judged with the checks GitHub really requires on `main`. The sample of merged changes for a second look can no longer be steered by an approval from an account without write access. The website says that 0.1.0 is on npm and lists every command of the CLI.

## Changes

- #1268: the CLI copy in `tools/vendor/` is built from this branch, which holds everything up to #1276. A group of checks without any check now fails instead of counting as passed, and the copy reads review records with `rounds`. A new test holds the copy to both.
- #1268: the daily run `metrics` adds `level.json` to its artifact and the levels to its job summary. "Required checks active" is judged by what GitHub says `main` requires. A missing or wrong `level.json` turns the run red.
- #1259: a merged change stays out of the sample only when somebody who may write approved exactly the commit that was merged. An older snapshot, which does not say this, makes the answer unknown.
- #1258: the CLI page has every command and subcommand of the CLI; 50 were missing, among them `cockpit`, `factory`, `task`, `update` and `rules`. The page on repository files names `samples.jsonl` and two more files.
- #1269: no page says "pre-release" any more. Install, first day, the count of the gate's checks (19), the state of cockpit and factory, and the launcher script are corrected.
- #1270: a comment in the code says that GitLab comes after GA.
- #1273: `aletha init` now tells you to install `aletha` itself. Without it the next command it prints failed. The review of this pull request found it.

## After merge

none

## Risks and deviations

- Two independent reviewers each judged the whole change in two passes. The second one was needed because the CLI copy in `tools/vendor/` was built again after the first. Between the two, that copy was built a third time, for a lint fix in #1273 without a change in behaviour. The second reviewer approved that last copy. The later text fixes in `docs/` went back to that reviewer as a change since.
- #1273 joined the batch after the first review, by the orchestrator's decision.
- `.aletha/gate.json` and `gate.yml` did not need a change: all three groups have checks. No check got a new group, because a re-run of an older pull request would then fail for a check its old workflow file does not name.
- Old pull requests: each of the 30 changes merged since the last update was judged again as its own pull request with the old and the new copy, for the six checks that are built into the CLI. All 30 gave the same green report. After the merge of #1272 the last three merged changes were judged again, with the same result.
- The new copy can remind a long session to reflect (`stop.reflect`). It is not switched on here, because the architecture text calls that your decision.
- #1237 adds its own commands to the CLI page. It and this pull request change the same website files, so whoever merges later has to resolve that. The copy of the CLI lags behind it until the next update.
- Until the next release, `aletha init` from a checkout needs `--cli aletha`: release 0.1.0 refuses the gate file that a newer `init` writes. The website says so.
- A help text of `aletha cockpit sample` still words the old rule: #1275.
- The website describes the sources on `main` and says what 0.1.0 lacks. The animated board on the start page still shows 18 of the 19 checks, since a nineteenth lamp would change its layout.
- Your own uncommitted edits under `docs/site/` in the main checkout touch five of the same pages and may conflict when you pull.

## Untested until merge

- The changed `metrics` workflow on GitHub: it runs only on `main`. Its compute, check and summary steps ran here with the real CLI on a small repository. The unchanged workflow ran green on `main` at acc7e245, before #1272 (run 51000974507).
- The three check runs made by the new copy: this pull request is still judged by the copy on `main`.
