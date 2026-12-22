---
covers:
  - "packages/core/src/correction*"
  - "packages/core/src/review*"
  - "packages/cli/src/correct/**"
  - "packages/cli/src/testing/screen-replay-fixture.ts"
  - "packages/cli/src/testing/screen-replay-score.ts"
  - "fixtures/corrections/screening/**"
last_verified: 2026-12-22
status: verified
---

# correct

## Sub-features

- The queue is `.aletha/corrections.jsonl` under the state root of the git repository (the
  repository root, or in local mode its local folder; below), or `--file <path>` (relative to the
  working directory). A missing queue counts as empty for `add`, `collect` and `report`; `add` and
  `collect` create it and its directory. One JSON object per line:
  `{"date":"YYYY-MM-DD","class":"kebab-case","source":"…","note":"…","rule":null}`.
- Local mode (#929): in a work tree without `.aletha/policy.json` whose local folder holds one,
  `add`, `check` and `report` without `--file` read and write the local folder's queue and name
  it by its absolute path in every message; the work tree stays untouched. `collect` and
  `propose` without `--file` are refused there with one line,
  `correct <collect|propose>: not part of local mode: it reads <committed history|a cited commit>, and this repository keeps its Aletha files in <folder>; pass --file <path> for a queue of your choice`,
  and write nothing. A relative `ALETHA_HOME` is `correct: ALETHA_HOME must be an absolute path, got "<value>"`
  (`correct collect: …`, `correct propose: …` for those two).
  A work tree that holds its own policy keeps its own queue, as before.
- `add`, `collect` and `report` first validate the whole queue with the same rules as Stage 0's
  former check `gate:corrections`: a real `YYYY-MM-DD` date, a kebab-case class, a non-blank source and
  note, and a `rule` key that is `null` or a string; no empty line; no line identical to an
  earlier one (`duplicate of line <n>; delete one of them`, what a union merge of two branches
  that added the same line leaves); CRLF and a missing final newline are fine; unknown keys are
  allowed. An invalid queue exits 1 with `correct: <file> is invalid; nothing written`, one
  `<file>:<line>: <key>: <message>` line per problem (no key for a problem of the whole line) and
  a `fix:` line, and writes nothing.
- `correct check` is that validation as a check, in Stage 0's words, and never writes: one
  `<file>:<line>: "<key>" <message>` line per problem (`<file>:<line>: <message>` for a problem of
  the whole line) on stderr, in file order, and exit 1; else `corrections ok: <n> line(s)` on
  stdout (`0 line(s)` for an empty file) and exit 0. Without `--file` its queue is the one at the
  git repository root and, where git finds no repository, the one in the working directory (a
  judged tree need not be a repository; Stage 0's check needed no git either); a git that cannot
  run is `correct: cannot run git: <reason>`, exit 1. Unlike the other commands it refuses a
  missing queue with Stage 0's `<file> is missing; create it empty`; a queue it cannot read as a
  file (a directory) is `correct check: cannot read <file>: <reason>`. Every refusal Stage 0's
  check had is a case of `fixtures/corrections/cases.json` (the absent queue is its `missing`
  case); `packages/cli/src/correct/check.test.ts` runs every case through the command and requires
  the keys and lines each case names, and every printed line in Stage 0's words (`REFUSALS`), each
  of them printed by some case. Since #593 the gate row `corrections` runs this command (built-in
  `aletha/corrections`) and Stage 0's check is gone.
- `correct add --class <c> --source <s> --note <n>` appends one entry with today's local date and
  `rule: null`, keys in the order the `correct` skill shows; a queue without a final newline gets
  one first. An invalid value exits 1 with `correct add: invalid entry; nothing written` and one
  `<key>: <message>` line per key. All three options are required. The reserved classes
  `unclassified` and `dismissed` are accepted like any other. An entry whose line the queue already
  holds (the same class, source and note added on the same day; CRLF line ends count as the same
  line, as for the validators) exits 1 with
  `correct add: line <n> of <file> is already this entry; nothing written` and leaves the queue
  byte for byte as it was: appended, it would be a duplicate line that every queue validator
  rejects (#110).
- `correct collect --since <YYYY-MM-DD>` reads the whole history of the local branch `main` (merge
  commits skipped, oldest first) and keeps the commits whose committer date, in the committer's
  own time zone (`%cs`), is on or after the date, whatever their order (clock skew) and however
  early the date. Per revert commit (subject starting `Revert "`, or a body line starting
  `This reverts commit <sha>`) it adds an entry whose note is `revert: ` and the subject (cut as
  the gotcha on tag words says, or `revert commit <sha>` when nothing remains). Per added line
  whose tag `HACK`, `WORKAROUND`, `XXX` or `FIXME` directly follows a comment marker (`//`, `#`,
  `/*`, `<!--`, `--`, `;`) at the line start or after whitespace, or a `*` and a space that start
  the line, it adds an entry whose note is `workaround comment: ` and then names tag, path, line
  and the remark after the tag, never the marker; the line number is the one in that commit.
  Every collected entry has the class `unclassified`: the note prefix, not the class, says the
  kind of signal. Renames are detected, so moving a file adds nothing; lines in
  `.aletha/corrections.jsonl`, in the `--file` queue and under `.aletha/evidence/` (proof
  transcripts and review summaries quote code) are never scanned for comments.
- Per review record `.aletha/evidence/<N>/review.json` (`N` a positive whole number) a commit in
  range added, it reads the record as it was at that commit with the product schema
  (`core/src/review.ts`, the structure rules of Stage 0's `validateReview`, which takes the change
  key as `current` since #557; the optional `rounds` of #1257 add nothing) and adds one entry per
  `blocker` or `major` finding, whatever its resolution: dated with the commit's committer date,
  note `review finding: <severity>, <fixed|ticket|wontfix> on #<N> at <file>:<line>: <summary>`
  (`:<line>` left out when it is null), whitespace folded to one line, clipped and cut like a
  comment remark. `minor` and `nit` findings add nothing. A record that does not parse adds
  nothing and prints `skipped <path> at <sha7>: <first problem>` (`<key.path>: <message>`, or
  `invalid JSON (…)`), on every run; `collect` still exits 0.
- `source` is the GitHub commit URL, or the blob URL at that commit with `#L<line>` (a review
  finding: `#finding-<i>`, 1-based), when the `origin` remote is on github.com (https, ssh or scp
  form); otherwise the SHA, `<sha>:<path>:<line>` or `<sha>:<path>#finding-<i>`. A candidate
  whose `source` is already in the queue is skipped, whatever that entry's class (also one
  collected before `unclassified`, with class `revert` or `workaround-comment`), so a second run
  over the same range adds nothing and a dismissed signal stays dismissed. The queue is written
  once per run (`add` too), through a temp file renamed over it; a symlinked queue is written at
  its target, which keeps its permission bits. It prints the `skipped …` lines, one
  `+ <class> <source>` line per added entry and the summary
  `correct collect: <n> entries added to <file> (<r> revert, <w> workaround comment, <f> review finding), <k> already queued; main since <date>`.
- `correct collect --since <date> --github <snapshot>` also reads a snapshot of `correct fetch`
  (path from the working directory), offline, before git history: a missing file, invalid JSON,
  a schema violation (`  <key.path>: <message>` lines), a snapshot of another repository than the
  `origin` remote (case-insensitive), a `--since` before the snapshot's `since` and a missing or
  invalid `.aletha/policy.json` each exit 1 with `nothing written` and a `fix:` line. Without a
  GitHub `origin` the snapshot is taken. Agent pull requests are those whose `headRefName` starts
  with the policy's `branchPrefix`. Per agent pull request, in number order, after the git
  entries: each human `CHANGES_REQUESTED` review (`source` the review URL, note
  `changes requested: on agent PR #<n>`), each review thread a human started (`source` its first
  comment's URL, note `review comment: on agent PR #<n> at <path>[:<line>]`), then a close
  without merge (`source` the pull request URL, note
  `closed agent PR: #<n> (<headRefName>) closed without merge`), each dated by the UTC date of
  its instant and kept from `--since` on. Bots, the pull request's author, deleted accounts,
  approvals, plain comments, dismissed reviews and other pull requests give nothing. Output
  starts with `github snapshot: <repo> from <since>, fetched <fetchedAt>` (`; not compared: no GitHub origin remote`
  without one), and the summary adds `, <c> closed agent PR, <q> changes requested, <m> review comment`
  inside the parentheses; without `--github` nothing in the output changes. A private capture
  of `correct fetch --with-review-context` (schema 2, #1135) gives the same entries: the strict
  envelope reader of #1130 under the policy's `branchPrefix` (so for such a file the policy is
  read first), then the same checks, entries and output as the schema-1 snapshot inside it; its
  texts are never queued or printed, and not sent while screening is not calibrated (below). Its
  refusals name key paths with unknown keys as `<key>`, and invalid JSON (of either version) is
  named `SyntaxError: not valid JSON` plus the position where the parser names one, never with the
  parser's excerpt of the file.
- `correct report` prints `<class> <count>` for every class with at least two distinct
  occurrences and no entry with a `rule`, most occurrences first, then by name. The count is of
  occurrences, not entries: sources of one issue or pull request (any comment or review on it),
  one review record's ticket, or one commit count once, with the function `correct propose`
  counts with (`features/correct-propose.md`); `unclassified` and `dismissed` are never
  listed, however many entries they have. While `unclassified` entries wait it ends with
  `triage: <n> entries are unclassified; give each a class or dismissed (.agents/skills/correct/references/triage.md)`
  (`1 entry is`). Nothing when there is neither. Exit 0.
- `correct fetch` is the one `correct` command that calls GitHub: it writes a git-ignored snapshot
  of pull requests with their reviews and review threads from the GitHub API and touches no
  queue; `--with-review-context` (#1135, `fetch-context.ts`, opt-in in `screen-access.ts`) is its
  explicit private capture of review text. Its own map: `correct-fetch.md`.
- `correct suggest --note "<one sentence>"` (#1105) and `correct transcript` (#1151, map
  `correct-transcript.md`) are the `correct` commands that ask the optional decision model, and
  only when someone runs them: `add`, `check`, `report`, `propose`, `fetch`, help and registration
  never do, whatever the policy configures, and `collect` does not while its screening is not
  calibrated (below). `suggest` prints
  advice (`<class> p=<p>`, `no class fits` or `skipped: <reason>`), reads the queue `report`
  reads and leaves the queue and evidence unchanged; `add` still takes the `--class` its caller
  chooses. A hosted provider receives the note and the shortlisted class names with their notes,
  nothing else; a local one keeps them on loopback. On a ticket branch the command privately
  stages one usage record per POST for `usage record` (#1138), even on disagreement or veto.
  Its own map: `correct-suggest.md`. The offline `correct` drive ran again unchanged.
- `correct propose` validates a class proposal and runs its check in temporary copies of the cited
  commit (an ancestor of `HEAD`, or a pull request commit read from the bundle the proposal
  carries into a temporary repository) and of the working tree; it never writes the queue or the
  repository, and a SIGINT, SIGTERM or SIGHUP during its run ends it by the signal with no copy
  left. Its refusals name the rules in `docs/architecture/correction-loop.md`. Its own map:
  `correct-propose.md`.

## How to get to it (user POV)

From anywhere in the repo, after a human corrected an agent:

    aletha correct add --class missing-evidence --source https://github.com/acme/widgets/pull/3 --note "Shipped without a proof run."

Once a week, to pull reverts, new workaround comments and the blocker and major findings of new
review records from `main`:
`aletha correct collect --since 2026-11-01`; then give each new `unclassified` line a class or
`dismissed` by editing the queue (`.agents/skills/correct/references/triage.md`). To see which
classes the `correct` skill must turn into an enforcing ticket, and how many lines still wait for
triage: `aletha correct report`. To check the queue as the gate does, after editing it by hand:
`aletha correct check`. During development the command is
`node packages/cli/src/bin.ts correct …`. A user sees one confirmation line per command, the
added entries, or the class lines and the triage line. To add the rejected agent pull requests,
human change requests and human review comments of GitHub, fetch a snapshot first
(`aletha correct fetch --since 2026-11-01`, needs a token) and pass it:
`aletha correct collect --since 2026-11-01 --github .aletha/.cache/corrections/github.json`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs correct`. It copies
`fixtures/corrections/queue/` (two unenforced `missing-evidence` entries, two enforced
`guard-parses-shell-loosely` entries, one `flaky-test`), `fixtures/corrections/invalid/` (line 2
has class `Missing Evidence`), `fixtures/corrections/repo/`, `fixtures/corrections/triage/`
(two `missing-evidence`, three `unclassified`, two `dismissed` entries, one `flaky-test`) and
`fixtures/corrections/reviews/` (the review record of #173 byte for byte as on this repo's
`main`: findings 1 and 2 `major`, then 3 `minor` and 7 `nit`) into `aletha-verify-*` temp
directories, makes all but the triage copy git repos, and asserts: `report` prints
exactly `missing-evidence 2` and `check` prints `corrections ok: 5 line(s)`; `add` appends a
`flaky-test` line with today's date; the same `add` again exits 1 with
`correct add: line 6 of .aletha/corrections.jsonl is already this entry; nothing written` and
leaves the queue unchanged (left out when local midnight passed between the two);
`correct check --file .aletha/corrections.jsonl`, the gate row's command, accepts the queue, after which `report` prints both classes; on the triage
queue `report` prints exactly `missing-evidence 2`
and `triage: 3 entries are unclassified; …`. In the repo copy, before any queue exists, `check`
exits 1 with `.aletha/corrections.jsonl is missing; create it empty` and creates nothing; the
triage copy, no git repo, gives the same line, and with its queue copied to
`.aletha/corrections.jsonl` there `check` prints `corrections ok: 8 line(s)`. In the repo copy
it then commits, with fixed dates and identity (so fixed SHAs), a base, a commit adding a tagged
trailing comment on line 2 of `src/app.js`, and a change plus its `git revert`; then
`collect --since 2026-01-01` adds exactly those two entries as `unclassified` (`check` prints
`corrections ok: 2 line(s)`; their notes start `workaround comment: ` and
`revert: `), `report` prints only the triage line for two, a second run adds none,
`--since 2026-11-02` leaves the comment commit out, a GitHub `origin` turns both sources into
URLs, and `--since 2026-02-30` exits 1. In the invalid copy
`report` and `add` exit 1 naming `.aletha/corrections.jsonl:2: class:`, `check` exits 1 with
exactly `.aletha/corrections.jsonl:2: "class" must be kebab-case (a-z, 0-9, -)`, and the queue
stays byte-identical. In the reviews copy it commits, in one commit, the #173 record, a record of #9
whose `major` finding has no resolution and a proof transcript of #173 with a tagged comment;
`collect` prints the skip line for #9 and adds exactly `<sha>:.aletha/evidence/173/review.json#finding-1`
and `#finding-2` (the gate row's `correct check --file` accepts the queue; the notes are asserted), nothing from the
transcript; a second run, and one after a later commit edits both records, add nothing and print
the same skip line. In the copy of `fixtures/corrections/github/` (a snapshot of `acme/widgets`
since 2026-11-01 and a policy with `branchPrefix` `agent/`), made a repo with an `acme/widgets`
origin, `collect --since 2026-11-10 --github snapshot.json` adds exactly the close of agent PR
#7, the human change request on #8 (`#pullrequestreview-3001`) and the human thread start on #8
(`#discussion_r4001`) and asserts their notes; nothing from #5 (closed before the date), the
bot, PR-author and deleted-account reviews and threads, the comment, dismissed and approval
reviews of #8, the `smoke/` probe #9 or the merged #10. A second run adds nothing, and
`--since 2026-10-31` is refused for starting before the snapshot. The shared validator cases
live in `fixtures/corrections/cases.json` (queue) and `fixtures/review/cases.json` (review
record). Last, local mode: a temp repository without Aletha files and its local folder under a
temp `ALETHA_HOME` (made where `aletha local path` names it, with
`fixtures/policy/cases/valid/tracker-local-without-board.json` as policy): two `add`s append to the
local folder's queue and print its absolute path, `check` prints `corrections ok: 2 line(s)`,
`report` prints `missing-evidence 2`, `collect --since 2020-01-01` and `propose <proposal> --no-run`
each exit 1 with the not-part-of-local-mode line naming the folder and leave the local folder's
`.aletha/` with the queue's two lines and the policy only, `report` with `ALETHA_HOME=relative/home`
exits 1 naming `ALETHA_HOME`, and `git status --porcelain` stays empty after every step.

## Gotchas

- What counts as a check in `rule` is `namesEnforcer` in `packages/core/src/correction.ts`: a word that
  starts with `gate:`, `ci:` or `hook:`. `aletha level` and the days to a check of `metrics summary`
  (#1212) read it the same way.
- `check` speaks Stage 0's format (`<file>:<line>: "<key>" <message>`), the other commands their
  own (`<file>:<line>: <key>: <message>` under `correct: <file> is invalid; nothing written`): a
  script that reads problem lines must know which command printed them. `check` is the command
  #390 wraps as the gate built-in `aletha/corrections`, this repo's row `corrections` since #593.
- Idempotence is by `source` string, with one exception: a review-finding source compares with
  its evidence root read as the current one (#448), so the same finding committed under a former
  root (`<sha>:.aletha/evidence/<N>/review.json#finding-<i>` after #449) and a queue line that
  names the current root are one source. Adding or changing the `origin` remote changes the
  sources of later runs (SHA ↔ URL), so the same commits would be queued again; collect with one
  remote setup per queue.
- `collect` reads the local `main`, not `origin/main`: fetch and fast-forward `main` first, or the
  newest reverts are missing. A repo without a `main` branch is refused.
- `--since` is a calendar date compared with each commit's own committer date; git's own
  `--since` is not used: it stops at the first older commit and takes the current time of day.
- With `--github`, `--since` cuts each GitHub signal on the UTC date of its own instant, while
  git signals use the committer's local date (`%cs`); a signal near midnight can fall on a
  different day than the clock of the person who made it. A refetched snapshot gives the same
  links, so `collect` over it adds only new signals; a snapshot of another repository is refused
  rather than mixed in.
- A tag word that does not directly follow a comment marker (prose, Markdown emphasis such as
  bold tags, products, strings, regexes) is not collected, so this file and the sources that
  implement the feature do not report themselves. The tests and the driver build tagged lines at
  runtime for the same reason. The text of a collected note after its kind prefix (`revert: `,
  `workaround comment: `, `review finding: `), the comment remark, revert subject or finding, is
  clipped to 200 characters and then cut before its first tagged marker, so the note holds none;
  the `source` keeps a file path as it is. A hand-written note that quotes one, a path that holds
  one (without a GitHub origin), in a committed queue other than the one being collected, is
  collected like any other file's line.
- Added lines take their numbers from the new side of each diff hunk, even when they look like
  file headers. A quoted Git path whose bytes do not decode as UTF-8 keeps its literal spelling.
  A finding's number counts every finding in the record, including the ones not queued.
- A review record is read only at the commit that added it. Where each ticket lands as one squash
  commit (this repo), that is the final record; where branch commits reach `main` unsquashed, it is
  the first version, and later review rounds add nothing. A record deleted and added again counts
  as a new record under the new commit.
- A revert commit also re-adds the lines it restores: a reverted removal of a tagged comment counts
  as that comment being added again, under the revert's SHA.
- `add` validates the queue before it appends, not the result: the same class, source and note
  added twice on one day leave two identical lines, which every later command rejects (#110).
  `collect` cannot do this, since it never queues a `source` twice.
- Proofs never touch this repo's own `.aletha/corrections.jsonl`; tests use `--file` in temp
  directories or temp repos, the driver the default path inside its temp copies.
- `report` is not a list of reusable class names: it omits singletons and classes with a rule.
  The core-only `correctionShortlist` keeps both, but skips the old signal buckets `revert` and
  `workaround-comment` as well as `unclassified` and `dismissed`. Its selection and ordering are
  tested with inline queues in `packages/core/src/correction-shortlist.test.ts`, not by the CLI.
- Building and reading a class suggestion is core-only too. The same shortlisted classes must
  agree in both orders, each with a positive companion and a high enough selected probability.
  Synthetic replies in `packages/core/src/correction-suggest.test.ts` exercise this without a
  provider; the command around it, `correct suggest`, has its own drive (`correct-suggest`)
  against a loopback stub. The `correct` drive still checks the queue and report independently:
  it configures no decision model, and no advice changes either. #1105 added `suggest.ts` and the
  subcommand to this map's files; the `correct` drive ran again unchanged. #1106 added
  `suggest-replay.test.ts`, the offline replay described in `correct-suggest.md`: it reads a
  frozen projection under `fixtures/corrections/suggest/replay/`, never this repository's queue,
  and changes no command, so the `correct` drive ran again unchanged.
- `collect --github` queues the same entries since #1130, which factored the selection of review
  thread starts (`eligibleThreadStarts` in `correction-github.ts`) so the core-only screening
  reader (`screeningCandidates`, map `correct-fetch.md`) pairs a thread's text with exactly the
  `review comment` entries `snapshotCorrections` gives for the same `--since` and `branchPrefix`.
  #1135 made `collect --github` read that envelope as metadata (above) and added the capture's
  files to this map's tree; the `correct` drive ran again unchanged, and the `correct-fetch`
  drive collects a capture next to its schema-1 snapshot and compares both.
- Untagged comment text is core-only (#1129): `collectCorrectionsWithUntagged` runs the same walk
  as `collectCorrections`, with one read of each diff, and also returns, per commit, the added
  comment lines without a tag: the comment's text only, apart from its identity (SHA, committer
  date, path, new line, `source` as for a tagged line) and the `unclassified` row it would become
  (`workaround comment: comment added in <path>:<line>: <text>`). It never adds them to `entries`;
  a tagged line stays one entry and never a candidate. The default queue path, the selected queue
  and every evidence root are left out before any text is read. The reader is lexical and
  conservative (`commentReader` in `packages/core/src/correction-untagged.ts`): only file
  suffixes with a known comment syntax, a marker after whitespace and outside quotes (none after
  a quote the line leaves open), whitespace after a line marker, block lines only below an added
  opener, and nothing below an added line that opens a multi-line string, heredoc, YAML block
  scalar or Markdown fence; one opened on an unchanged line it cannot see.
  `collect` calls it only with calibrated bands (below); inline synthetic diffs in
  `packages/core/src/correction-untagged.test.ts` cover it, and the `correct` drive ran again
  unchanged.
- The screening request is core-only (#1131): `buildScreeningBatches`
  (`packages/core/src/correction-screen-request.ts`) turns both projections, the queue and the
  run's deterministic entries into one `{ state, questions }` batch per commit, then per pull
  request, for the `decide` entry, and a local map from each opaque question name (`q1`, `q2`, …)
  to the source it asks about: a review start's own `review comment` entry, or an untagged
  comment's proposed row. `state` holds only each comment's text and a review start's own hunk.
  Queued sources (any class), a source repeated with other text (a blank copy too) or in another
  group, an untagged comment on a deterministic entry's source and a review start without
  exactly one `review comment` entry never get a question; a group larger than
  `SCREENING_REQUEST_MAX_BYTES` is bypassed whole. Inline cases in
  `packages/core/src/correction-screen-request.test.ts` cover it, and the `correct` drive ran
  again unchanged.
- Screening a collection is wired but not calibrated (#1134, #1136, #1137): `readScreeningBatch`
  (`packages/core/src/correction-screen-result.ts`) changes nothing without bands, and
  `SCREENING_CALIBRATION` ships none, so `collect` asks no model. A run that could reach the
  policy's model prints
  `correct collect: screening not calibrated: the decision model is not asked, every signal is kept`
  on stderr; any other run (no or an untrusted model, no access, CI, the gate, a proof, local task
  mode) prints what it always did. With bands, which only a test injects, `screen.ts` sends one
  request per commit with new untagged comments, then one per agent pull request with captured
  review starts; a clear yes adds the untagged row after the git entries, a clear no prints
  `omitted <source> p=<p>: the model's clear no, not queued`, and a group without a whole answer
  keeps every signal (`<group> not screened: <reason>`). The queue is written only while its text
  is the one read. The `correct` drive shows the shipped state against a loopback stub that must
  see no request; `collect-screen.test.ts`, `collect-review-screen.test.ts` and
  `packages/core/src/correction-screen-result.test.ts` cover the bands. Calibrating is #1225.
- The screening evaluation is offline and test-only (#1132): `pnpm exec vitest run --config vitest.config.ts packages/cli/src/correct/screen-replay.test.ts --reporter=verbose`
  prints `screening replay: reviews=0 lines=62 proxies=17 synthetic=8 groups dev=14 held-out=8`,
  the inventory, one count row per family, stratum, split and trial band of `readNoul`
  (`0.30-0.70`, `0.10-0.90`, `0.05-0.95`: trials, never a cutoff) and one
  `measured clear-no misses <family> <split> band=<band>: …` line per family, split and band,
  today all `not measured`. It reads two committed files and `fixtures/decide/doctor-policy.json`,
  nothing else of this repository:
  `fixtures/corrections/screening/labels.json` (hand-labelled groups: whole commits of untagged
  comment lines of this repository's history, whole pull requests of committed review findings
  as proxies, and hand-written synthetic groups, with the revision, inventory, sampling rules,
  split rule and both digests) and `replay.json` (one synthetic recording per batch, bound to the
  group, its question names, the SHA-256 of the exact body `decide` sends and the answering
  model). The batches come from `buildScreeningBatches` and go through the real `decide` with an
  injected transport, so no text leaves the process; a proxy has no attached hunk and is never
  asked (counted unavailable under `band=none`). Only the synthetic groups also go once through
  the real `local` adapter to a stub on `127.0.0.1:0`, which must see exactly those keyless
  requests. A corpus whose digests, ids, labels, split or grouping (one group per commit or pull
  request, named by it) fail, and recordings that do not bind every batch (missing, extra,
  swapped, stale, another model, a retried or invalid status, a missing question, a wrong answer
  type) are refused before `decide` runs; a body that changes at send time, or a skip of a batch
  whose recording answers it, ends the replay instead of counting as unavailable. A row counts
  `n`, the three labels, `yes`/`unsure`/`no`/`unavailable`, false positives (a non-correction
  answered yes) and `clear-no misses` (a labelled correction answered no), or
  `clear-no misses=not measured (no labelled correction answered)` in a row without one; a lines
  row adds `added`, `not-added` and `positives not added` (every correction not answered yes,
  unsure and unavailable included), a reviews row `retained` and `excluded` (only a clear no
  excludes). Misses count as measured only for an `origin: "recorded"` file with an `approval` and
  at least one answered labelled correction in the true stratum of that family and split. The
  helpers are `packages/cli/src/testing/screen-replay-fixture.ts` (`screenReplay` of the testing
  entry: corpus, recordings, replay) and `screen-replay-score.ts` (`screenScore`: bands, counts,
  the printed report); they import neither `correct` nor `decide`, so the test passes `decide`
  in. To take a new corpus, build the groups by the rules in its `provenance.sampling`, read and
  label every item from its text alone (no secret, personal data or link but `example.invalid`;
  the test refuses home paths, e-mail addresses and token shapes), then write it with
  `screenReplay.freeze(provenance, groups)` and never edit a digest or split by hand. Then record
  again and format:

      node --input-type=module -e '
      import { readFileSync } from "node:fs";
      import { decide } from "./packages/cli/src/decide/index.ts";
      import { screenReplay } from "./packages/cli/src/testing/index.ts";
      const corpus = JSON.parse(readFileSync("fixtures/corrections/screening/labels.json", "utf8"));
      const recorded = await screenReplay.synthesize(decide, corpus, "offline-replay");
      console.log(JSON.stringify(recorded, null, 2));' > fixtures/corrections/screening/replay.json
      pnpm exec prettier --write fixtures/corrections/screening

  A change to the question wording of `correction-screen-request.ts`, to the batching or to the
  policy's model name changes a body, so the replay refuses with
  `replay: recording <i> of <n> was made for another request` until `replay.json` is recorded
  again. The `correct` drive does not touch any of this and ran again unchanged.

- The normalized session input is core-only (#1145): `parseTranscriptSession` and
  `transcriptCandidates` (`packages/core/src/correction-transcript.ts`) read one explicit,
  already normalized session (schema 1, a harness name, a UUID v4 pseudonym, 1 to 512 turns) and
  yield one candidate per human turn with only the immediately preceding agent turn's text, and a
  local `transcript:<harness>:<session>:turn:<turn>` source. Format, limits and privacy boundary:
  `docs/architecture/correction-loop.md`. Only `correct transcript` reads one (map
  `correct-transcript.md`); inline
  synthetic sessions in `packages/core/src/correction-transcript.test.ts` cover it, and the
  `correct` drive ran again unchanged.
- Transcript advice is core-only too (#1147): `transcriptScreens`, `readTranscriptScreen` and
  `readTranscriptClass` (`packages/core/src/correction-transcript-advice.ts`) take the validated
  candidates, skip every source the queue holds under any class, and ask per human turn one `noul`,
  `Does the human correct the agent's work in this message?`, whose state is only
  `{"human":…,"agent":…}` (the agent text or null). Only a reply strictly above 0.7 yields a row,
  `unclassified` with the candidate's source and date, `rule: null` and the fixed note
  `transcript: possible human correction; review locally`; no, unsure and unavailable yield none.
  For that row the human text alone goes into `buildCorrectionSuggestion` against the queue as
  read before the run, and a class both orders agree on is a proposal to show, never the row's
  class. Every complete request, model and escapes included, takes at most
  `TRANSCRIPT_REQUEST_MAX_BYTES` (8,192 UTF-8 bytes); a larger one is not sent: an unsent screen
  yields no row, an unsent class batch keeps the row. `correct transcript` calls them; synthetic cases in
  `packages/core/src/correction-transcript-advice.test.ts` cover it, and the `correct` drive ran
  again unchanged.
- The private session input is a read-only preparation (#1149):
  `prepareTranscriptInput` (`packages/cli/src/correct/transcript-input.ts`, exported by
  `packages/cli/src/index.ts`) takes explicit consent and one session basename ending in `.json`
  in `.aletha/.cache/corrections/`; checks the trusted opt-in of `screen-access.ts` with a local
  provider only (else `L-4 runs locally: set decisionModel.provider to "local"`) before any
  private read; reads the standard queue (no alias, missing as empty) with the shared reader;
  opens the untracked, ignored, owner-only session once (`transcript-file.ts`) within 1,048,576
  bytes; and releases one frozen snapshot of work tree, policy, queue (revision, identity, entries) and
  candidates. Lifecycle and trust: `docs/architecture/correction-loop.md`, "Private session
  input". `correct transcript` calls it; scratch repositories in
  `packages/cli/src/correct/transcript-input.test.ts` cover it under file, environment and
  network traps, and the `correct` drive ran again unchanged.
- `add`, `collect` and `correct transcript` write the queue through one `publishQueue`
  (`packages/cli/src/correct/queue.ts`, #1151): a new temp file beside the queue, its mode kept,
  renamed over it. `add` and `collect` now refuse when the queue's text changed since they read it
  (`correct: <file> changed while this command ran; nothing written`).
- Tests of a killed check wait on the process through a FIFO, not a timer; see the
  `correct-propose` feature's gotcha (#407).
- History keeps the evidence root of its time: review records count and comments are skipped
  under every root of `EVIDENCE_ROOTS` (`packages/core/src/evidence.ts`), and the review-record
  log takes one pathspec per root, so a record moved from one root to another pairs as a rename
  and adds nothing; a `source` keeps the path the adding commit used. The unit tests
  (`-t "former evidence root"`) cover a move with a stand-in root `.former/evidence/`; the driver
  runs with today's single root.
- #1229 added `callBudget` to `packages/cli/src/github/`, which no `correct` command uses.
- The glob `packages/core/src/review*` also catches `review-queue.ts`, the rule of `aletha cockpit queue`:
  a change there drifts this map and changes nothing here.
- #1231 added `correct table` and `correct session`, each with a map of its own
  (`correct-table.md`, `correct-session.md`). The class `rule-without-enforcer` holds one entry
  per rule of `AGENTS.md` that nothing enforces; unlike other classes, one closed entry does not
  take the class off `correct report` while another is open.
