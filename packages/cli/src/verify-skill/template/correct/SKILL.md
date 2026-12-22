---
name: correct
description: Turn repeated mistakes into checks that stop them. Use when a human corrects agent work, a pull request is reverted or rejected, the same failure happens twice, a long session ends, or you are asked to run the weekly correction loop.
---

# Correct

A mistake that is corrected in a chat comes back in the next session. Written down once, counted,
and turned into a check, it does not. The queue is `.aletha/corrections.jsonl`; `aletha` below is
the command line that runs Aletha in this repository (`AGENTS.md` names it).

## Record, every time

    aletha correct add --class <class> --source <url> --note "<one sentence>"

- `--class`: the kind of mistake in kebab-case. `jq -r .class .aletha/corrections.jsonl | sort | uniq -c`
  lists those in use: take the same one for the same mistake.
- `--source`: where it happened: the pull request, issue or commit URL. Without a forge, the
  commit id.
- `--note`: what went wrong, in your own words. No secrets, no quoted customer data.

The line belongs to the change you are working on. On a ticket branch it changes what the proofs
were captured on: record first, then capture, or run `aletha evidence rerun` afterwards.

## Reflect, at the end of a long session

The stop hook asks for this once. Go through the session and list only what really happened:

1. What did a human correct, or a check refuse, twice?
2. Which class is each one? Reuse one of the queue's.
3. Record each with one `aletha correct add`.

Nothing was corrected twice: record nothing and say so. An invented entry is worse than none,
because a class with two entries asks for a check.

## Collect and triage, weekly

One person or agent does this once a week on a branch of its own that changes only the queue.
Details per step: `references/triage.md`.

1. Queue the new signals of `main` (reverts, workaround comments, review findings):

       aletha correct collect --since <YYYY-MM-DD>

   With GitHub, first `aletha correct fetch --since <YYYY-MM-DD>`, then pass its file with
   `--github`: rejected pull requests and human change requests join the queue.

2. Take the `unclassified` lines, oldest first. Open the source of each and decide: an existing
   class, a new class named after the mistake, or `dismissed` when it was none.
3. Stop after 25 lines; the rest waits for next week.
4. `aletha correct check`, then commit the queue.

## Enforce, when a class has two occurrences and no rule

    aletha correct report

For each class it prints, choose the **highest** level that can hold the rule:

1. **Architecture**: one owner, one way; the wrong import or call cannot be written.
2. **Types**: the wrong state does not compile.
3. **Lint or gate check**, whose message names the fix.
4. **Test**.
5. Text in a skill, then in `AGENTS.md`, only for what needs judgment. Text is no proposal.

For levels 1 to 4 write `.aletha/proposals/<class>.json` and prove that its check fails at an
earlier mistake and passes now (`references/proposals.md`):

    aletha correct propose .aletha/proposals/<class>.json

Then make the change that brings the check in, with that command as its first proof. A check is
usually a protected path, so a person merges it: the merge accepts the proposal.

## Close the class

Once the check is merged, set `rule` on every entry of the class to what enforces it, such as
`gate:lint` or the check's file, in place of `null`. `aletha correct report` stops naming the class;
a new entry of it later means that the check has a hole.

When `AGENTS.md` has the lines `<!-- aletha:rules -->` and `<!-- /aletha:rules -->`, then run

    aletha correct table --write

It gives the class a row in the table between them. A rule it marks `**none**` has no check that
exists: it is queued as `rule-without-enforcer` and waits for a check, or has to go.
