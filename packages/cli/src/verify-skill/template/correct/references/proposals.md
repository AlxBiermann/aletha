# Propose a check

A proposal names a class, the entries it rests on, a commit that holds the mistake, and one command
that finds it. `aletha correct propose` runs that command on copies of both trees, so a check that
would not have caught the mistake is refused.

## Write it

`.aletha/proposals/<class>.json`:

    {
      "schema": 1,
      "class": "missing-migration",
      "level": "ci",
      "sources": ["<source of an entry>", "<source of another entry>"],
      "failsAt": { "commit": "<full commit id>", "source": "<the entry it belongs to>" },
      "check": { "command": "sh scripts/check-migrations.sh", "files": ["scripts/check-migrations.sh"], "setup": null },
      "rule": "gate:migrations"
    }

- `level`: `architecture`, `type`, `lint`, `ci` or `test`, the highest that can hold the rule.
- `sources`: at least two entries of the class, copied from the queue.
- `failsAt.commit`: a commit whose tree holds the mistake. Usually the merge that brought it in, or
  the parent of its fix (`git rev-parse <fix>^`).
- `check.command`: one shell line that exits non-zero while the mistake is there and 0 when it is
  not. It runs in a temporary copy without `.git` and without installed dependencies.
- `check.files`: files the check needs that the old commit does not have; they are copied over it.
- `check.setup`: a command that installs what the check needs, or `null`.
- `rule`: what the entries' `rule` becomes once the check is merged.

## Prove it

    aletha correct propose .aletha/proposals/<class>.json --transcripts <an empty folder outside the repository>

It prints the exit code at the commit and on the working tree. Then read `fails-at.txt` in that
folder: the check must fail **because of the mistake**. Two kinds pass the command and prove
nothing: a check that fails because a file did not exist yet, and one that looks for the text of
the fix. Feed the mistake's input and assert the outcome instead.

No commit holds the mistake: there is nothing to prove yet, and the class waits in the queue.

## Ship it

The change holds the proposal, the check, its place in `.aletha/gate.json` or the linter's config,
and a message that names the fix. Its first proof is the command above:

    aletha evidence run P1 "the check fails at the earlier mistake" -- aletha correct propose .aletha/proposals/<class>.json
