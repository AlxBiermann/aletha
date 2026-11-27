## Summary

The ticket asked for five small fixes to the ticket tool. Two dead transitions go: `start`, `coverage` and `ship` no longer ask origin/main whether it knows `criteria.json` or `summary.md`, because main has known both since #97 and #152. The `summary.md` lint now reads code fences and nested headings the way GitHub renders them. The PR body's `## Identity` line and the terminal's `waiting for:` line now say exactly what applies to the PR at hand.

## Changes

- A missing `criteria.json` always fails `coverage` and names `start`, and `start` always freezes the criteria; `criteriaRequired`, `judgeBundleSource` and the "not frozen" texts are gone.
- A missing `summary.md` on a diff that changes more than Markdown is always refused by the gate and by `ship`; `judgeKnowsSummary` and the fallback "the judge on origin/main does not know `summary.md` yet" are gone. A Markdown-only diff still needs no summary.
- The summary lint opens a code fence only when it is indented with 0–3 spaces, or 0–3 beyond its bullet's text, and closes it only at the opener's indentation; a tab-indented or too deeply indented marker under a bullet, and a line indented less than its fence, are reported with their line.
- The summary lint reports a heading after any run of bullet or quote markers (`- - ## X`, `> > ## X`, `- > # X`).
- Under the App, the `## Identity` auto-merge line says that the ruleset's bypass actors are not compared and that the owner checks them with `node tools/setup/github.mjs`; under the shared login the line is unchanged.
- The `waiting for:` line `ship` prints on the human path names one merge path, from the same decision as the PR body's to-do: an approving review by the code owner for a PR the App opened, the admin bypass (same button text as the PR body) for a PR the code owner's account opened.

## After merge

none

## Risks and deviations

- The lint is stricter than GitHub in one place, as the ticket asks: a closer indented differently from its opener (GitHub accepts 0–3 spaces) and a line indented less than a top-level fence are refused. Every `summary.md` stored under `.aletha/evidence/` on main still passes the new lint.
- Scope overlaps #66 in `tools/ticket/commands/start.mjs`, `tools/ticket/commands/ship-merge.mjs` and `tools/lib/evidence-bundle.mjs` (other hunks); started with `--allow-overlap` as the orchestrator granted.
- `CRITERIA_FILE` is no longer exported from `tools/lib/evidence-bundle.mjs`: its last outside users were the deleted transitions.
- The fence scanner moved into a new file, `tools/ticket/summary-fences.mjs`, because `summary.mjs` passed the ratchet's 400-line limit; the file was added to the ticket's Scope after `start`.

## Untested until merge

The `coverage` step of `gate.yml` on a Linux runner: its result line is unchanged, but no Actions run checks it before 2026-12-01.
