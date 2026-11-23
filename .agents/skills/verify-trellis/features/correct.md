---
covers:
  - "packages/core/src/correction*"
  - "packages/cli/src/correct/**"
last_verified: 2026-11-23
status: verified
---

# correct

## Sub-features

- The queue is `.trellis/corrections.jsonl` at the git repository root, or `--file <path>`
  (relative to the working directory). A missing queue counts as empty; `add` and `collect` create
  it and its directory. One JSON object per line:
  `{"date":"YYYY-MM-DD","class":"kebab-case","source":"…","note":"…","rule":null}`.
- Every command first validates the whole queue with the same rules as the Stage 0 check
  `gate:corrections`: a real `YYYY-MM-DD` date, a kebab-case class, a non-blank source and note,
  and a `rule` key that is `null` or a string; no empty line; no line identical to an earlier one
  (`duplicate of line <n>; delete one of them`, what a union merge of two branches that added the
  same line leaves); CRLF and a missing final newline are fine; unknown keys are allowed. An
  invalid queue exits 1 with `correct: <file> is invalid; nothing written`, one
  `<file>:<line>: <key>: <message>` line per problem (no key for a problem of the whole line) and
  a `fix:` line, and writes nothing.
- `correct add --class <c> --source <s> --note <n>` appends one entry with today's local date and
  `rule: null`, keys in the order the `correct` skill shows; a queue without a final newline gets
  one first. An invalid value exits 1 with `correct add: invalid entry; nothing written` and one
  `<key>: <message>` line per key. All three options are required. The reserved classes
  `unclassified` and `dismissed` are accepted like any other.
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
  `.trellis/corrections.jsonl` and in the `--file` queue are never scanned.
- `source` is the GitHub commit URL, or the blob URL at that commit with `#L<line>`, when the
  `origin` remote is on github.com (https, ssh or scp form); otherwise the SHA, or
  `<sha>:<path>:<line>`. A candidate whose `source` is already in the queue is skipped, whatever
  that entry's class (also one collected before `unclassified`, with class `revert` or
  `workaround-comment`), so a second run over the same range adds nothing and a dismissed signal
  stays dismissed. It prints one `+ <class> <source>` line per added entry and the summary
  `correct collect: <n> entries added to <file> (<r> revert, <w> workaround comment), <k> already queued; main since <date>`.
- `correct report` prints `<class> <count>` for every class with at least two distinct
  occurrences and no entry with a `rule`, most occurrences first, then by name. The count is of
  occurrences, not entries: sources of one issue or pull request (any comment or review on it),
  one review record's ticket, or one commit count once, with the function `correct propose`
  counts with (`features/correct-propose.md`); `unclassified` and `dismissed` are never
  listed, however many entries they have. While `unclassified` entries wait it ends with
  `triage: <n> entries are unclassified; give each a class or dismissed (.agents/skills/correct/references/triage.md)`
  (`1 entry is`). Nothing when there is neither. Exit 0.
- `correct fetch` is the one `correct` command that goes online: it writes a git-ignored snapshot
  of pull requests with their reviews and review threads from the GitHub API and touches no
  queue. Its own map: `correct-fetch.md`.

## How to get to it (user POV)

From anywhere in the repo, after a human corrected an agent:

    trellis correct add --class missing-evidence --source https://github.com/acme/widgets/pull/3 --note "Shipped without a proof run."

Once a week, to pull reverts and new workaround comments from `main`:
`trellis correct collect --since 2026-11-01`; then give each new `unclassified` line a class or
`dismissed` by editing the queue (`.agents/skills/correct/references/triage.md`). To see which
classes the `correct` skill must turn into an enforcing ticket, and how many lines still wait for
triage: `trellis correct report`. During development the command is
`node packages/cli/src/bin.ts correct …`. A user sees one confirmation line per command, the
added entries, or the class lines and the triage line.

## Driving it with the CLI harness

Run `node .agents/skills/verify-trellis/scripts/drive.mjs correct`. It copies
`fixtures/corrections/queue/` (two unenforced `missing-evidence` entries, two enforced
`guard-parses-shell-loosely` entries, one `flaky-test`), `fixtures/corrections/invalid/` (line 2
has class `Missing Evidence`), `fixtures/corrections/repo/` and `fixtures/corrections/triage/`
(two `missing-evidence`, three `unclassified`, two `dismissed` entries, one `flaky-test`) into
`trellis-verify-*` temp directories, makes the first three git repos, and asserts: `report` prints
exactly `missing-evidence 2`; `add` appends a `flaky-test` line with today's date that Stage 0's
`lintCorrections` accepts, after which `report` prints both classes; on the triage queue `report`
prints exactly `missing-evidence 2` and `triage: 3 entries are unclassified; …`. In the repo copy
it commits, with fixed dates and identity (so fixed SHAs), a base, a commit adding a tagged
trailing comment on line 2 of `src/app.js`, and a change plus its `git revert`; then
`collect --since 2026-01-01` adds exactly those two entries as `unclassified` (Stage 0 accepts
them; their notes start `workaround comment: ` and `revert: `), `report` prints only the triage
line for two, a second run adds none, `--since 2026-11-02` leaves the comment commit out, a GitHub
`origin` turns both sources into URLs, and `--since 2026-02-30` exits 1. In the invalid copy
`report` and `add` exit 1 naming `.trellis/corrections.jsonl:2: class:` and the queue stays
byte-identical. The shared validator cases live in `fixtures/corrections/cases.json`.

## Gotchas

- Idempotence is by exact `source` string. Adding or changing the `origin` remote changes the
  sources of later runs (SHA ↔ URL), so the same commits would be queued again; collect with one
  remote setup per queue.
- `collect` reads the local `main`, not `origin/main`: fetch and fast-forward `main` first, or the
  newest reverts are missing. A repo without a `main` branch is refused.
- `--since` is a calendar date compared with each commit's own committer date; git's own
  `--since` is not used: it stops at the first older commit and takes the current time of day.
- A tag word that does not directly follow a comment marker (prose, Markdown emphasis such as
  bold tags, products, strings, regexes) is not collected, so this file and the sources that
  implement the feature do not report themselves. The tests and the driver build tagged lines at
  runtime for the same reason. The text of a collected note after its kind prefix (`revert: `,
  `workaround comment: `), the comment remark or revert subject, is clipped to 200 characters and
  then cut before its first tagged marker, so the note holds none; the
  `source` keeps a file path as it is. A hand-written note that quotes one, a path that holds one
  (without a GitHub origin), in a committed queue other than the one being collected, is collected
  like any other file's line.
- A revert commit also re-adds the lines it restores: a reverted removal of a tagged comment counts
  as that comment being added again, under the revert's SHA.
- `add` validates the queue before it appends, not the result: the same class, source and note
  added twice on one day leave two identical lines, which every later command rejects (#110).
  `collect` cannot do this, since it never queues a `source` twice.
- Proofs never touch this repo's own `.trellis/corrections.jsonl`; tests use `--file` in temp
  directories or temp repos, the driver the default path inside its temp copies.
