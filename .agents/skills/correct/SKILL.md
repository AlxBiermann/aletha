---
name: correct
description: Turn repeated mistakes into enforced structure. Use when a human corrects agent work, a PR is reverted or rejected, main goes red, the same failure happens twice, a ticket asks to triage the correction queue, or when asked to run the correction loop.
---

# Correct

## Record, every time

Append one line to `.aletha/corrections.jsonl`:

    {"date":"YYYY-MM-DD","class":"kebab-case-class","source":"<PR, issue, or commit URL>","note":"<one sentence>","rule":null}

Reuse an existing `class` for the same kind of mistake. The line may ride along in your current PR.

Only with `decisionModel` configured and caller access, you may ask `node packages/cli/src/bin.ts correct suggest --note "<one sentence>" [--file <path>]` for a hint; check the queue and choose `--class` yourself, continuing manually on a skip or no match.

## Collect and triage, weekly

Once a week the owner files a chore ticket for this; nothing runs it on a schedule. Its PR changes
only `.aletha/corrections.jsonl` and merges without the owner. Details for each step:
`references/triage.md`.

1. Queue the new signals:

       node packages/cli/src/bin.ts correct collect --since "$(jq -r .date .aletha/corrections.jsonl | sort | head -n 1)"

   When the ticket names a GitHub snapshot, collect it too ("Weekly run" in the reference).

2. Take the `unclassified` lines from the top of the queue. For each, open its source and decide:
   the same mistake as an existing class, a new class named after the mistake, or `dismissed`
   when it was no mistake. Which lines are the same mistake, and the class name, are your
   judgment; nothing checks them.
3. Stop after 25 lines or when none is left. If more wait, file the next triage ticket with
   `node tools/ticket.mjs new <file>` (its body: "Weekly run" in the reference).
4. Commit the queue, then continue with the next section.

## Enforce, when a class has two occurrences and no rule

    node packages/cli/src/bin.ts correct report

For each class it prints, choose the highest level that can hold the rule: architecture (one
owner, one way, the wrong import fails), then types, then a lint or CI check whose message names
the fix, then a test. Skill text comes last and is no proposal: a chore ticket writes it and sets
the entries' `rule` to that file.
Otherwise write the proposal, prove it with
`node packages/cli/src/bin.ts correct propose .aletha/proposals/<class>.json`, and file one Ready
ticket (label `correction`) whose first proof criterion is that command: `references/proposals.md`.
The correction ticket commits the proposal and its check; the owner merges it, which accepts the
proposal. `AGENTS.md` prose is for judgment calls only.

When it ships: set `rule` on those entries to the enforcer (for example `gate:lint`) and update the
rule table in `AGENTS.md`. Delete a row once the mistake cannot happen structurally.
