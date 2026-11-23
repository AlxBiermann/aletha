# Triage `unclassified` entries

`trellis correct collect` queues every signal it finds (a revert commit, an added workaround
comment, later review findings and GitHub signals) in `.trellis/corrections.jsonl` with the class
`unclassified`. The signal is a hint that something went wrong, not yet a kind of mistake. The note
starts with the kind of signal, for example:

    {"date":"2026-11-03","class":"unclassified","source":"https://github.com/acme/widgets/commit/<sha>","note":"revert: Revert \"feat: cache\"","rule":null}

`trellis correct report` never lists `unclassified` as a class. While such lines wait, it ends
with `triage: <n> entries are unclassified; …`.

## Decide each line

Open the `source` and find out what went wrong. Then edit the line in place:

- **Classify it.** It is the same kind of mistake as an existing class: set `class` to that class
  (`jq -r .class .trellis/corrections.jsonl | sort | uniq -c` lists them). Otherwise set a new
  kebab-case class that names the mistake, not the signal: `missing-evidence`, not `revert`.
  Rewrite `note` in your own words as one sentence about the mistake, with the ticket or PR it
  happened in.
- **Dismiss it.** It is not a correction (a planned rollback, a reminder comment, a false match):
  set `class` to `dismissed`. Keep the note and add why, after a `;`.

Keep `date`, `source` and `rule` as they are.

## Never delete a triaged line

A classified or dismissed line stays in the queue. `collect` skips every `source` already queued,
whatever its class: delete the line and the next `collect` adds the signal again as
`unclassified`. For the same reason, do not change `source`.

A merge of two branches can leave both versions of a triaged line: the queue merges with
`merge=union`, which keeps the old `unclassified` line next to its classified or dismissed
version. An `unclassified` line whose `source` also appears on a classified or dismissed line is
such a leftover: delete it instead of triaging it again, or the signal counts twice.

## Lines from before `unclassified`

Entries collected before #289 carry the kind of signal as their class (`revert`,
`workaround-comment`) and a note without the kind prefix. `report` treats those classes like any
other. Triage them like `unclassified` lines: give them a real class or `dismissed`.

## Then

Commit the queue in your current PR or a chore ticket. Run `trellis correct report`: a class with
two entries and no `rule` is ready for a correction ticket (the `correct` skill).
