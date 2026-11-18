---
covers:
  - "packages/core/src/baseline*"
  - "packages/cli/src/ratchet/**"
last_verified: 2026-11-18
status: verified
---

# ratchet

## Sub-features

- `ratchet update --init --eslint-json <file>` creates the baseline (default
  `.trellis/baseline.json`, else `--baseline <file>`; its directory too) from the counts in
  `eslint -f json` output: `{ "schema": 1, "counts": { "<file>": { "<rule>": <n> } } }`. It refuses
  (exit 1, nothing written) when the file exists or a message has no rule id.
- Counting: every message with a `ruleId` counts once for its file and rule, warnings as well as
  errors; suppressed messages (an `eslint-disable` comment) do not count; a file listed twice adds
  up. A message with `ruleId: null` comes from ESLint itself (a parse error, an unused disable
  directive, an ignored file) and no baseline can allow it.
- Paths: each `filePath` is resolved against the working directory as Node reports it (symlinks
  resolved, as ESLint does), made relative to it and written with `/`. A path outside it, or the
  directory itself, fails with `eslint json invalid: <file>: file(s) outside the working …` and
  one JSON-quoted path per line.
- `ratchet check` exits 1 when a count exceeds the baseline (a missing entry is 0) with one line
  `<file>: <rule> <current> > <allowed> allowed` per offender, one line
  `<file>:<line>:<column> no rule id: <message>` per rule-less message, a summary, and the `fix:`
  lines.
  Otherwise it prints `ratchet ok: <n> file(s) linted, <m> violation(s) within the baseline <path>`,
  plus how many counts are below the baseline.
- `ratchet update` writes the current counts when none grew and no message lacks a rule id, printing
  `lowered: <file>: <rule> <old> → <new>` per lowered entry; the same report as `check` and
  `nothing written` otherwise. A baseline already equal to the current counts is left untouched
  (`unchanged`). It writes through a temp file and a rename.
- The baseline file must hold positive integer counts under repo-relative POSIX keys (no leading
  `/`, no empty, `.` or `..` segment, no `__proto__`); anything else is `baseline invalid: <path>`
  with one line per key path, e.g. `counts."src/a.ts".eqeqeq: …`. Key order and whitespace are
  free; `--init` and `update` write the canonical form: files and rules sorted by code unit,
  2-space JSON, trailing newline. A missing baseline names `update --init`.
- ESLint JSON must be a non-empty array of `{ filePath, messages }`; an empty array means ESLint
  linted nothing and is rejected.
- `compareCounts` in `core` compares any two count maps, so comparing a branch's baseline with the
  base branch's (#54) needs no format change.

## How to get to it (user POV)

From the repo root, lint with the same config the gate uses and write the output to a fresh
directory outside the tree: `out="$(mktemp -d)/eslint.json"`, then
`pnpm exec eslint --config eslint.config.js . -f json -o "$out"`. Then
`trellis ratchet update --init --eslint-json "$out"` once, and
`trellis ratchet check --eslint-json "$out"` on every change; after fixing violations,
`trellis ratchet update --eslint-json "$out"` lowers the baseline. During development the
command is `node packages/cli/src/bin.ts ratchet …`. A user sees one `ratchet ok` line, or each
offending file and rule with its counts and the `fix:` line.

## Driving it with the CLI harness

Run `node .agents/skills/verify-trellis/scripts/drive.mjs ratchet`. It copies `fixtures/ratchet/`
(ESLint JSON with repo-relative paths: `two-violations.json`, `three-violations.json` with a new
`src/c.ts` `prefer-const`, `one-violation.json` with the `src/a.ts` one fixed, `parse-error.json`)
into a `trellis-verify-*` temp directory and asserts, with the default baseline path: `update
--init` on two violations writes the baseline; `check` on the same accepts it; `check` on three
violations exits 1 naming `src/c.ts: prefer-const 1 > 0 allowed`; `update` on them exits 1 and
leaves the baseline byte-identical; `check` on the parse error exits 1 naming file, line and
column; a second `--init` exits 1. It then rewrites the one-violation fixture with absolute paths
under the copy's real path (accepted, `1 count(s) below it`; `update` lowers `src/a.ts` and the
baseline equals the expected bytes) and under `/elsewhere` (rejected, each path named).

## Gotchas

- Run `trellis` from the directory ESLint ran in. ESLint writes absolute paths under its own
  working directory with symlinks resolved (`/private/var/…` on macOS for a `/var/…` temp dir);
  the driver builds absolute paths from `realpathSync` for that reason.
- The ESLint JSON must cover every file the baseline covers. Lint a subset and `check` passes
  trivially for the rest, and `update` drops their entries (stricter, never looser).
- A renamed file loses its entries: its violations count as new under the new name, and `update`
  refuses. Fix them. Raising the baseline (a fresh `--init`) is an owner decision, not an agent's:
  ask with `node tools/ticket.mjs block`.
- `--eslint-json` and `--baseline` are relative to the working directory, not to the repo's git
  root; nothing here calls git.
- Proofs never touch this repo's own `.trellis/baseline.json`; the tests pass `--baseline` inside
  their temp directory, the driver uses the default path inside its temp copy.
