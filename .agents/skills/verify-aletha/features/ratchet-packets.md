---
covers:
  - "packages/core/src/ratchet-packet*"
  - "packages/cli/src/ratchet/packets*"
  - "packages/cli/src/rules/fixes*"
last_verified: 2026-12-22
status: verified
---

# ratchet packets

## Sub-features

- `aletha ratchet packets` cuts `.aletha/baseline.json` into packets of at most 10 violations and 5
  files (`--max-violations`, `--max-files`), all files of a packet in one folder, a file over the
  limit alone. Every file of the baseline is in exactly one packet. It changes no baseline and asks
  no model.
- The id is `packet-` and 10 hex digits of the sha256 of the file paths: the same while the packet's
  files are. A file that reaches zero changes only its own packet, except that two halves of a
  folder that then fit together become one packet.
- Order: the packet whose busiest file had the most changes in the last 30 days first, then the most
  violations. Without history a stderr line says so.
- `--format text` prints per packet its files, rules with count and known fix, and the files' tests
  found by name; `--format json` the same as data (keys in `docs/architecture/ratchet.md`, "Work
  packets"); `--format tasks --out <dir>` one `<id>.md` per packet that `aletha task new` accepts as
  Ready, with the command that lowers the baseline from the gate's `ratchet` row.
- Refused, exit 1, nothing written: no or an invalid baseline, `--format tasks` without `--out` and
  the other way round, a file in `--out` that is there with another text. An empty baseline is
  exit 0 with `nothing is left to fix`.

## How to get to it (user POV)

In a repository with a baseline:

    aletha ratchet packets
    aletha ratchet packets --format tasks --out .aletha/.cache/packets
    aletha task new .aletha/.cache/packets/packet-0a1b2c3d4e.md --status Ready

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs ratchet-packets`. In a temp repository with a
baseline of four files in two folders and one commit more on `lib/hot.go` it asserts:

- the packets `lib/hot.go`, `src/big.ts` (12 violations, alone) and `src/a.ts` with `src/b.ts`, in
  that order, and in the text the fix of `ast-grep/go/no-comments` and the test `src/a.test.ts`;
- with `src/b.ts` gone from the baseline the first two ids stay and the third is new;
- one task file per packet, each accepted by the real `aletha task new … --status Ready`, and the
  baseline byte for byte as before;
- the refusals without a baseline and of `--format tasks` without `--out`, and the empty baseline.

## Gotchas

- The history is read at `HEAD`: a change that is not committed ranks nothing.
- Fix texts are known for Aletha's own rules only (`ownRuleFixes`); another
  linter's rule stands without one.
- A packet that holds a test asks for the same cases, not for an unedited file: its `max-lines` entry
  cannot go away otherwise.
- Tests are found by file name (`a.test.ts`, `a_test.go`, `ATest.java`, …), not by import.
