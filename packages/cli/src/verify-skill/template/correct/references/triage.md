# Triage the queue

`aletha correct collect` writes every signal it finds into `.aletha/corrections.jsonl` with the
class `unclassified`. A signal says that something went wrong, not yet what:

    {"date":"2026-11-03","class":"unclassified","source":"<url>","note":"revert: Revert \"feat: cache\"","rule":null}

## Which day to start at

`collect` skips every source that is already queued, whatever its class. An overlap costs nothing,
so start at the oldest date of the queue: `jq -r .date .aletha/corrections.jsonl | sort | head -n 1`.
For an empty queue take the day the repository began to use Aletha. `collect` reads the local
branch `main`: update it first.

## With GitHub

`aletha correct fetch` is the only one of these commands that calls GitHub. It needs a token in
`GITHUB_TOKEN` or `GH_TOKEN` that can read pull requests, and writes links and metadata, no text:

    aletha correct fetch --since <YYYY-MM-DD>
    aletha correct collect --since <YYYY-MM-DD> --github .aletha/.cache/corrections/github.json

An agent session often has no token: then a person runs `fetch` and hands over the file.

## Without GitHub

Leave `fetch` and `--github` out. `collect` still finds reverts, workaround comments and review
findings in the history of `main`. What a person said in a chat or in another forge gets into the
queue only when somebody records it with `aletha correct add`.

## Decide each line

Open the source and find out what went wrong. Then edit the line in place:

- **The same mistake as an existing class**: set `class` to it.
- **A new mistake**: a new kebab-case class that names the mistake and not the signal:
  `missing-migration`, not `revert`.
- **No mistake** (a planned rollback, a false match): set `class` to `dismissed`. Keep the line, so
  that `collect` does not queue it again.

In each case rewrite `note` as one sentence of your own. Leave `source`, `date` and `rule`.

When two readers would disagree whether two lines are one mistake, ask what check would have caught
them: one check, one class. `aletha correct check` then validates the file.
