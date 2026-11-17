---
name: correct
description: Turn repeated mistakes into enforced structure. Use when a human corrects agent work, a PR is reverted or rejected, main goes red, the same failure happens twice, or when asked to run the correction loop.
---

# Correct

## Record, every time

Append one line to `.trellis/corrections.jsonl`:

    {"date":"YYYY-MM-DD","class":"kebab-case-class","source":"<PR, issue, or commit URL>","note":"<one sentence>","rule":null}

Reuse an existing `class` for the same kind of mistake. The line may ride along in your current PR.

## Enforce, when a class has two entries and no rule

    jq -s 'group_by(.class)[] | select(length >= 2 and all(.rule == null)) | {class: .[0].class, n: length}' .trellis/corrections.jsonl

For each class, create one Ready ticket (label `correction`) that removes it at the highest level
that works: architecture (one owner, one way, the wrong import fails), then types, then a lint or
CI check whose message names the fix, then a test, then skill text. `AGENTS.md` prose is for
judgment calls only.

Its proof criteria must show the new check failing on the cited past mistake
(`--expect-exit 1` against the reconstructed state) and passing on main.

When it ships: set `rule` on those entries to the enforcer (for example `gate:lint`) and update the
rule table in `AGENTS.md`. Delete a row once the mistake cannot happen structurally.
