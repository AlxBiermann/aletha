## Summary

Merge this PR: it closes four issues (#1209, #1210, #1211, #1212) and adds `aletha map stale`.
The tech lead can now confirm a maturity level in the policy, and `aletha level` says which level is
in force and proposes the next one. Other repositories get the daily metrics run as a file to
install. The daily summary has two new measures: the trust quota, the PRD's North Star, and the days
from a repeated correction to its check. `aletha map stale` lists feature maps whose code has moved
on.

## Changes

- #1209: `.aletha/policy.json` takes the key `level` (who confirmed which level, and when), and an
  override with the rule `level:<n>` raises it for at most 14 days. Both policy readers refuse the
  same mistakes.
- #1209: `aletha level` prints `in force: <n> (<why>)` and, when a higher level is reached than
  confirmed, the exact lines to add. `--format json` holds the same as `inForce`, with schema 2.
- #1210: `aletha metrics workflow --cli "<command>"` prints a daily GitHub Actions run; `aletha init`
  names it as a next step on repositories with GitHub Actions.
- #1210: `aletha metrics fetch --allow-rate-limit` turns GitHub's rate limit into a warning and exit
  0. Every other failure still fails.
- #1211: `metrics fetch` stores per pull request who merged it and which approvals it got, as kinds
  only, no login and no text. `metrics summary` gets `trust_changes`, `trust_sample`, `trust_rate`.
- #1212: `metrics summary` gets `classes_enforced` and `enforce_days_p50`; the text names the classes
  that have had no check for more than 7 days.
- V-6: `aletha map stale` compares every verified map with the commits after its last verification.
- This repository's daily run expects the five new columns and pins JSON schema 6.

## After merge

none

## Risks and deviations

- #1209: an override also holds while the demotion rule is triggered, as the issue describes it.
  Auto-merge (#1232) must therefore read `demotion.triggered` beside the level.
- #1209: a rule that starts with `level:` and names no level from 0 to 4 is refused, so a typo does
  not silently override nothing. An invalid policy puts no level in force; the command still exits 0.
- #1211: pull requests a person merged without any recorded approval count as not trusted, as the
  issue asks. An approval counts as given on the evidence only when its first line is the hidden
  marker `aletha:evidence-review`; the marker is the reviewer's word, not a proof. A direct push
  has no pull request and is in neither number.
- #1212: a class whose check existed before its second occurrence counts 0 days. Both cells are empty
  when no class got its check in the window.
- #1209: required checks that nobody read do not count for the level in force. Without a current
  GitHub snapshot at most level 0 is in force, although `reached` still goes by the workflow files.
- #1209: Delos's reader of the `aletha level` text refuses the new lines (`in force:`, `unread:`,
  `proposed:`). This is hidden today, because Delos already refuses the current summary schema; #1253 makes it read the JSON.
- #1210: a rate limit keeps a longer snapshot for at most two days, as this repository's wrapper does;
  after that a shorter one replaces it. A repository with more than 1000 workflow runs in 60 days can
  need several daily runs until its first complete snapshot.
- V-6: a map driven again on the day it already names, without a run record, stays listed, because
  nothing in git shows it. On `main` today the command lists 16 of 68 maps, five of them for a change on the day they already name.
- Files outside the ticket's first Scope were added to it: code moved to stay under the size limits,
  the maps that cover changed files, and the public pages `docs/site/levels.html` and
  `docs/site/cli.html`, which said that no promotion is recorded.

## Untested until merge

- The rendered workflow has not run on GitHub. Its scripts ran in a Linux container with a stand-in
  for the CLI, and its text is checked as data.
- The extended GitHub query ran once against this repository with a user's login (100 pull requests).
  That the Actions token may read reviews with `pull-requests: read` shows in the first daily run.
