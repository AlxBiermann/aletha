---
covers:
  - "packages/core/src/sample-draw*"
  - "packages/cli/src/cockpit/sample*"
  - "packages/cli/src/cockpit/index.ts"
last_verified: 2026-12-22
status: verified
---

# cockpit sample

## Sub-features

- `aletha cockpit sample [--on <date>] [--size <n>] [--window <days>] [--github <file>] [--ref <ref>]`
  prints the merged changes drawn for a second look: merged in the 7 whole days before `--on`,
  approved by nobody and not reviewed yet, in an order made by chance that is the same for everyone.
  An approval counts only by an account that may write and for the merged head (#1259); a change
  whose approval the snapshot says neither of is left out and counted as unknown. It writes nothing.
- `aletha cockpit sample record <commit> --outcome ok|finding [--note "<sentence>"]` appends the
  outcome to `.aletha/samples.jsonl`. A finding needs a note and prints the `aletha correct add` line.
- `--status` prints how many were drawn, reviewed and are open, and the share with a finding.
- Refused with exit 1 and nothing written: a commit that is not in the day's sample, a second
  outcome, a finding without a note, a metrics snapshot that does not cover the days, an invalid
  record file.

## How to get to it (user POV)

`aletha metrics fetch --since <date>`, then `aletha cockpit sample`; look at the named commits and
record each with the line the command prints. `.aletha/samples.jsonl` is committed like any file.

## Driving it with the CLI harness

`node .agents/skills/verify-aletha/scripts/drive.mjs cockpit-sample` merges nine changes, one of them
approved and one approved by an account that may not write, and asserts: three of six drawn, which
leaves out the approved one alone, the same output twice, one `ok` and one
`finding` recorded, the three refusals with the file unchanged, and the status
`3 drawn, 2 reviewed, 1 open; 1 of 2 with a finding (0.5000)`.

## Gotchas

- `record` draws the day again: pass the `--on`, `--size`, `--window` and `--ref` the sample was
  drawn with. The printed line has them.
- Changes merged today are never in today's sample, so the list cannot change during the day.
- `aletha cockpit serve` lists the day's open samples of the default branch on its queue page and records an outcome with a form.
