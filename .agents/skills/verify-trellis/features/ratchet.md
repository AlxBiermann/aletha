---
covers:
  - "packages/core/src/baseline*"
  - "packages/cli/src/ratchet/**"
last_verified: 2026-11-22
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
  lines. When an offending rule is unknown to the baseline (no count in any file, not under
  `cleared`) one more line names those rules and the flag, for example
  ``new rule(s) unknown to the baseline: prefer-const; a rule just turned on enters it only with `trellis ratchet update --admit-new-rules`, in a change the owner merges``.
  Otherwise it prints `ratchet ok: <n> file(s) linted, <m> violation(s) within the baseline <path>`,
  plus how many counts are below the baseline.
- Messages: under each offender line come the ESLint messages of that rule in that file, one per
  line as `  <file>:<line>:<column> <message>`: the repo-relative path the baseline stores, line,
  column and text as ESLint wrote them. Without a column it is `<file>:<line>`, without a line the
  path alone (rule-less lines locate the same way). Each message line under an offender is one
  line: line breaks (CR, LF, U+2028, U+2029) and the whitespace around them become one space, ANSI
  escape sequences (ESC `[` …) and other control characters except tabs are dropped, the ends are
  trimmed; trellis adds no colour. Rule-less lines print ESLint's text unchanged.
  They are sorted by line, then column (ties keep ESLint's order), at most 5, then
  `  … <n> more`. ESLint cannot tell which of them are new and which the baseline allows, so all
  of them are listed, not only as many as exceed the count: with `no-unused-vars 2 > 1 allowed`
  both messages appear. A passing check prints none; the `--base` comparison (baseline against
  baseline) has none either.
- `ratchet update` writes the current counts when none grew and no message lacks a rule id, printing
  `lowered: <file>: <rule> <old> → <new>` per lowered entry; the same report as `check` (the
  unknown-rule line included) and `nothing written` otherwise. A baseline already equal to the
  current counts is left untouched (`unchanged`). It writes through a temp file and a rename.
- Known rules: a rule the baseline has a count for in any file, or lists under the optional
  top-level key `"cleared": ["<rule>", …]`. When `update` lowers a rule's last count to zero it
  moves the rule there, so a rule whose violations were all fixed stays known and can never be
  admitted as new again. `cleared` follows `counts`, sorted, and is written only when it is not
  empty, so a baseline without such a rule keeps the exact bytes it had before the key existed.
- `ratchet update --admit-new-rules`: the one way a count may rise. It also writes the counts of
  rules the baseline does not know, printing `admitted: <rule> <n> count(s) in <m> file(s)` per
  rule (sorted by rule id) before
  `ratchet update: wrote <path>, <k> count(s) lowered, <j> new rule(s) admitted, <v> violation(s) remain`.
  A grown count of a known rule, also in a file the rule never had, refuses the whole run (the
  report of plain `update`, `nothing written`, no rule admitted). With no unknown rule it refuses
  with `ratchet update --admit-new-rules: no new rule: every rule in <eslint json> is known to <path>; nothing written …`,
  so running it twice changes nothing. Counts of known rules may still go down in the same run.
  `--init` with `--admit-new-rules` is a usage error (exit 1).
- The baseline file must hold positive integer counts under repo-relative POSIX keys (no leading
  `/`, no empty, `.` or `..` segment, no `__proto__`) and, if present, a non-empty `cleared` list of
  rule ids, each once and none with a count; anything else is `baseline invalid: <path>` with one
  line per key path, e.g. `counts."src/a.ts".eqeqeq: …` or `cleared.0: …`. Key order and
  whitespace are free; `--init` and `update` write the canonical form: files and rules sorted by
  code unit, 2-space JSON, trailing newline. A missing baseline names `update --init`.
- ESLint JSON must be a non-empty array of `{ filePath, messages }`; an empty array means ESLint
  linted nothing and is rejected.
- `ratchet check --base <ref>` also compares the baseline with the same file at `<ref>` (path taken
  relative to the git top level, so it works from a subdirectory) through `compareCounts` in
  `core`. Each count above the base is one line `<file>: <rule> <n> > <m> allowed on <ref>`,
  then a summary naming both files and a `fix:` line (the baseline only shrinks; raising it is an
  owner decision); exit 1, also printed after the count report when both fail. Within the base
  it adds `ratchet base ok: <path> is within <ref>`. A base without the file adds the line
  `ratchet base: no baseline at <ref>:<repo path>, nothing to compare` and passes (the change
  that introduces the baseline). Exit 1 for a ref that is no commit or starts with `-`, for a base
  file that fails the schema (`base baseline invalid: <ref>:<repo path>` and the key paths), is no
  regular file, or cannot be read (only a clean listing without the entry means "no baseline"),
  for a baseline path outside the repo, through a symlink below the git top level, or not spelled
  as on disk (a case-insensitive disk would read one file and look up another), and for a working
  directory outside a git repo; a refusal keeps the count report in front. Only `--base` calls git.
  A count above the base of a rule unknown to the base's baseline adds the line naming the flag,
  for example
  ``new rule(s) unknown to refs/remotes/origin/main's baseline: prefer-const; a rule just turned on is admitted only with `--admit-new-rules`, in a change the owner merges``.
  A rule the base knows (a count or `cleared`) that the baseline lost fails too:
  `<rule>: known to <ref>:<repo path>, missing from <path>`, a summary and a `fix:` line.
- `ratchet check --base <ref> --admit-new-rules`: counts above the base's baseline pass for rules
  the base's baseline does not know, each reported as
  `ratchet base: new rule <rule> admitted: <n> count(s) in <m> file(s), not in <ref>'s baseline`
  between `ratchet ok: …` and `ratchet base ok: …`. Counts of rules the base knows, and lost known
  rules, fail as without the flag. Without `--base`, `--admit-new-rules` on `check` is a usage
  error (exit 1): plain `check` compares with the working baseline, which `update` already wrote.

## How to get to it (user POV)

From the repo root, lint with the same config the gate uses and write the output to a fresh
directory outside the tree: `out="$(mktemp -d)/eslint.json"`, then
`pnpm exec eslint --config eslint.config.js . -f json -o "$out"`. Then
`trellis ratchet update --init --eslint-json "$out"` once, and
`trellis ratchet check --eslint-json "$out"` on every change; after fixing violations,
`trellis ratchet update --eslint-json "$out"` lowers the baseline. During development the
command is `node packages/cli/src/bin.ts ratchet …`. A user sees one `ratchet ok` line, or each
offending file and rule with its counts, the ESLint messages under it, and the `fix:` line. A
committed baseline `fixtures/ratchet/baseline-two.json` (the counts of `two-violations.json`)
lets `check --eslint-json fixtures/ratchet/three-violations.json --baseline …` run from the repo
root without writing anything. On a branch, CI adds
`--base refs/remotes/origin/main` (a full ref: a tag or local branch named `origin/main` would
shadow the short name), so the branch cannot also raise its own baseline; the extra line says
whether the baseline is within the base's.

In this repo the gate check `ratchet` (`tools/gate/checks/ratchet.mjs`) does all of this through
the promoted bundle: ESLint with `eslint.config.ratchet.js` (size and complexity thresholds and
the plugin's `node` preset, `trellis/no-comments` off, and for vitest's test files only the
plugin's `test` preset (#380); the plugin from `TRELLIS_ESLINT_PLUGIN`, which the check sets to
the judging checkout's `tools/vendor/eslint-plugin.mjs`) over `packages tools`, then
`check --base refs/remotes/origin/main`. After fixing violations,
`node tools/gate/checks/ratchet.mjs update` lowers `.trellis/baseline.json`. The bundle prints the
ESLint messages under each offender, knows `cleared` and accepts `--admit-new-rules`; the gate
check and `ratchet.mjs update` pass the flag only when `eslint.config.ratchet.js` differs from its
merge base with `refs/remotes/origin/main` (#171).

## Driving it with the CLI harness

Run `node .agents/skills/verify-trellis/scripts/drive.mjs ratchet`. It copies `fixtures/ratchet/`
(ESLint JSON with repo-relative paths: `two-violations.json`, `three-violations.json` with a new
`src/c.ts` `prefer-const`, `one-violation.json` with the `src/a.ts` one fixed, `parse-error.json`,
`existing-rule-new-file.json`: the three plus an `eqeqeq` in `src/c.ts`) into two
`trellis-verify-*` temp directories and asserts, with the default baseline path, in the first:
`update --init` on two violations writes the baseline; `check` on the same prints exactly the
`ratchet ok` line (no message lines); `check` on three violations exits 1 naming
`src/c.ts: prefer-const 1 > 0 allowed` with `  src/c.ts:2:5 'total' is never reassigned. …`
right under it and the unknown-rule line naming `--admit-new-rules` after the `fix:` line;
`update` on them exits 1 with the same two lines and leaves the baseline byte-identical; a copy of
the three-violation fixture with seven `src/c.ts` messages out of order lists the first five by
line and column, then `  … 2 more`; `check` on the parse error exits 1 naming file, line and
column; a second `--init` exits 1. It then rewrites the one-violation fixture with absolute paths
under the copy's real path (accepted, `1 count(s) below it`; `update` lowers `src/a.ts` and the
baseline equals the expected bytes, `no-unused-vars` under `cleared`) and under `/elsewhere`
(rejected, each path named).

In the second copy it drives the admission: after `--init` on two violations,
`update --admit-new-rules` on `existing-rule-new-file.json` exits 1 with exactly the `eqeqeq`
report and `nothing written` (no `admitted:` line, baseline byte-identical). It commits the copy
as a git repo with `refs/remotes/origin/main` at that commit; `update --admit-new-rules` on three
violations prints exactly `admitted: prefer-const 1 count(s) in 1 file(s)` and the summary; a
second run exits 1 with exactly the `no new rule` line and leaves the baseline byte-identical.
`check --base refs/remotes/origin/main` on three violations exits 1 with
`src/c.ts: prefer-const 1 > 0 allowed on refs/remotes/origin/main` and the line naming
`--admit-new-rules`; with the flag it exits 0 with exactly `ratchet ok`, the
`ratchet base: new rule prefer-const admitted: …` line and `ratchet base ok`; the flag without
`--base` is a usage error. Last, `update` on two violations lowers `prefer-const` to zero, the
baseline equals the expected bytes with `"cleared": ["prefer-const"]`, and
`update --admit-new-rules` on three violations exits 1 naming `src/c.ts: prefer-const 1 > 0 allowed`
and leaves the baseline as it was.

## Gotchas

- Run `trellis` from the directory ESLint ran in. ESLint writes absolute paths under its own
  working directory with symlinks resolved (`/private/var/…` on macOS for a `/var/…` temp dir);
  the driver builds absolute paths from `realpathSync` for that reason.
- The ESLint JSON must cover every file the baseline covers. Lint a subset and `check` passes
  trivially for the rest, and `update` drops their entries (stricter, never looser).
- A renamed file loses its entries: its violations count as new under the new name, and `update`
  refuses. Fix them. Raising the baseline (a fresh `--init`, `--admit-new-rules`) is an owner
  decision, not an agent's: ask with `node tools/ticket.mjs block`.
- `--admit-new-rules` cannot tell a rule just turned on from one that was always on but never had
  a violation: the ratchet sees only ESLint messages, so such a rule also counts as new (once it
  has had a count it stays known through `cleared`). That is why the gate passes the flag only when
  the protected ratchet config changes on the branch (#171): admitting always rides on a PR a human
  merges, and the `admitted` lines name every rule.
- A baseline with `cleared` needs a `trellis` that knows the key; an older one (such as a bundle
  promoted before #169) rejects it as `baseline invalid: … (root): …`.
- `--eslint-json` and `--baseline` are relative to the working directory, not to the repo's git
  root; only `--base` calls git.
- Proofs never touch this repo's own `.trellis/baseline.json`; the tests pass `--baseline` inside
  their temp directory, the driver uses the default path inside its temp copy.
