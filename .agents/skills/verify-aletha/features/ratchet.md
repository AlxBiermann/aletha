---
covers:
  - "packages/core/src/baseline*"
  - "packages/core/src/sarif*"
  - "packages/cli/src/ratchet/**"
last_verified: 2026-12-22
status: verified
---

# ratchet

## Sub-features

- `ratchet update --init --eslint-json <file>` creates the baseline (default
  `.aletha/baseline.json`, else `--baseline <file>`; its directory too) from the counts and
  measured values in `eslint -f json` output:
  `{ "schema": 2, "counts": { "<file>": { "<rule>": <n> } }, "values": { "<file>": { "<rule>": [<v>, …] } } }`
  (`"values": {}` when no threshold rule has a violation). It refuses (exit 1, nothing written)
  when the file exists or a message has no rule id.
- `--eslint-json` and `--baseline` can both name absolute paths outside the working directory.
  The local gate uses them without `--base`; the linted files must still belong to the work tree.
- Measured values (#116): the five ESLint threshold rules `complexity`, `max-depth`,
  `max-params`, `max-lines-per-function` and `max-lines` carry a number in their message
  (`Function 'run' has a complexity of 13. Maximum allowed is 10.`,
  `File has too many lines (684). Maximum allowed is 400.`). A schema 2 baseline holds them under
  `values`, per file and rule as a list sorted descending, one per count; every other rule is
  only counted. Lists are compared position by position, so a renamed function keeps its place
  and the second largest may not grow under the largest. `check` exits 1 with
  `<file>: <rule> value <new> > <old> allowed`, the rule's ESLint messages under it (once, also
  when the count of the same file and rule grew), `, <k> measured value(s) above the baseline`
  at the end of the summary and the line
  `fix: an existing violation grew: bring the function or file back to its recorded value or below; the baseline only shrinks`.
  A value below its recorded one adds to the `<n> count(s) below it` clause of `ratchet ok:`;
  `update` prints `lowered: <file>: <rule> value <old> → <new>` and
  `, <k> measured value(s) lowered` in its summary, and refuses a grown value like a grown count.
  A message of one of the five rules that is not in ESLint's wording is refused by `check`,
  `update` and `--init`:
  `ratchet: cannot read the measured value of <rule> in <file>:<line>: "<message>"`.
- Schema 1 (counts only) stays valid: `check` judges it by counts and prints, before
  `ratchet ok:`, a notice that starts with
  `ratchet: <path> is schema 1 and holds no measured values: an existing violation can still grow`
  and ends with the command that writes them,
  `aletha ratchet update --eslint-json <file> --measure`;
  plain `update` keeps it schema 1. `update --measure` writes schema 2 with the values of the
  lint run (`…, <k> measured value(s) written (schema 2), …`), refusing a grown count as plain
  `update` does; on a schema 2 baseline it says
  `already holds measured values (schema 2)` and goes on as a plain update. `--measure` with
  `--admit-new-rules` is a usage error; `--admit-new-rules` on a schema 2 baseline writes the
  values of an admitted threshold rule with its counts.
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
  ``new rule(s) unknown to the baseline: prefer-const; a rule just turned on enters it only with `aletha ratchet update --admit-new-rules`, in a change the owner merges``.
  Otherwise it prints `ratchet ok: <n> file(s) linted, <m> violation(s) within the baseline <path>`,
  plus how many counts are below the baseline.
- Messages: under each offender line come the ESLint messages of that rule in that file, one per
  line as `  <file>:<line>:<column> <message>`: the repo-relative path the baseline stores, line,
  column and text as ESLint wrote them. Without a column it is `<file>:<line>`, without a line the
  path alone (rule-less lines locate the same way). Each message line under an offender is one
  line: line breaks (CR, LF, U+2028, U+2029) and the whitespace around them become one space, ANSI
  escape sequences (ESC `[` …) and other control characters except tabs are dropped, the ends are
  trimmed; aletha adds no colour. Rule-less lines print ESLint's text unchanged.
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
- `ratchet update --admit-new-rules`: admits only new rules (see `--admit-from` and
  `--apply-upgrade` below for config changes). It also writes the counts of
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
  line per key path, e.g. `counts."src/a.ts".eqeqeq: …` or `cleared.0: …`. In schema 2, `values`
  follows the same key rules and is refused with its key path (`values."src/a.js".complexity: …`)
  for a rule that is not one of the five, a list that is empty or not sorted descending, a value
  that is no positive integer, a list whose length differs from the count of its file and rule
  (a list without a count included), and a threshold rule with a count and no list; `values` in a
  schema 1 file is refused too. Key order and whitespace are free; `--init` and `update` write
  the canonical form: files and rules sorted by code unit, 2-space JSON, each list on one line,
  `values` after `counts` and before `cleared`, trailing newline. A missing baseline names
  `update --init`.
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
  directory outside a git repo; a refusal keeps the count report in front.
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
- `ratchet check --base <ref> --admit-new-rules-if-changed <path…>` (#784): the consumers' way to
  tie admission to a changed config, as this repo's gate does for `eslint.config.ratchet.js`. It
  behaves as `--admit-new-rules` when a listed path (relative to the working directory, literal
  pathspec; `:(glob)<pattern>` is a glob instead, #997) differs from Git's merge base of `HEAD` and `<ref>`'s commit, working tree included:
  the object ids of the merge base's tree and `HEAD`'s differ, or `HEAD`'s and the index's, or a
  tracked file under it differs in the working tree from the index both byte for byte and from
  what checking the entry out writes (`git cat-file --filters`; a branch that only adds
  `.gitattributes` leaves a byte-identical CRLF file, or a mixed one `eol=crlf` rewrites,
  unchanged, and so does `core.autocrlf`; a locally configured smudge filter may make a local run
  see less change than CI), or the path holds an untracked, not ignored file; a
  path absent on both sides is unchanged, present on one side only (added, deleted, renamed)
  changed. A change only `<ref>` made since the merge base does not count. Git runs without
  `GIT_DIR` and kin (`gitEnv`, `packages/core/src/git-env.ts`). Then
  `ratchet base: <path>[, <path>…] differs|differ from the merge base with <ref>: new rules are admitted`
  (the changed paths only) precedes the base report. Nothing changed, or no merge base: it admits
  nothing, the new-rule note reads `… is admitted only along with a change to <path>` (several:
  `one of <path>, <path>`), and without a merge base
  `ratchet base: no merge base of HEAD and <ref>: new rules are not admitted` comes first. A
  known rule's rise fails either way. Refused, nothing judged (exit 1): without `--base`
  (`ratchet check: --admit-new-rules-if-changed needs --base <ref>; …`); next to
  `--admit-new-rules`, `--files` or `--admit-from`
  (`ratchet: --admit-new-rules-if-changed and <option> exclude each other; <why>`); a path that
  is empty, starts with `-` (only reachable as `--admit-new-rules-if-changed=-x`), is absolute,
  or is the working directory itself (`.`: any change would admit) or outside it, a glob for
  everything (`:(glob)**`) or with an empty, `.` or `..` segment, and other pathspec magic (`:!x`)
  (`ratchet check: --admit-new-rules-if-changed: path(s) empty, starting with -, absolute, the working directory itself or outside it; list paths below it, or globs as :(glob)<pattern>, the only pathspec magic taken`,
  then each JSON-quoted). Code: `packages/cli/src/ratchet/admit-if-changed.ts`.
  A glob has git's meaning (`**/` any depth, the root included; `*` within one segment), so
  `:(glob)**/Cargo.toml` admits on a change to any manifest; `**/Cargo.toml` alone names one file
  literally. In a shell it needs quotes. `--reviewed-upgrade` reads the same list, a glob's files
  included.
- `ratchet update --admit-from <eslint json>` (#781): admits what a change to the lint config
  adds, per file and rule, and nothing else. The file is `eslint -f json` of the same tree linted
  with the previous config; for each file and rule the config change adds `max(0, now − before)`
  counts (`now` in `--eslint-json`, `before` in `--admit-from`). A count above the working
  baseline passes when it rises by at most that much, a known rule (`max-lines` in a test file)
  and a rule only the new config has (`no-var`) alike; any other rise refuses the whole run
  (the report of plain `update`, without the unknown-rule line, `nothing written`). For the five
  measured rules the values `now` holds that `before` lacks (as often as it lacks them) pass and
  the rest of the list is compared with the baseline's as always. Each admitted count prints
  `admitted by the config change: <file>: <rule> <allowed> → <current>`, then each admitted value
  (one taken from a list that does not fit the baseline's)
  `admitted by the config change: <file>: <rule> value <v>`, and the summary gains
  `<j> count(s) admitted by the config change`. Nothing to admit is no refusal; a second run
  prints `unchanged`. Core: `configAdded`, `admitAddedCounts`, `admitAddedValues` in
  `packages/core/src/baseline-admit.ts`; fixtures `admit-before.json` and `admit-after.json`
  (complexity 12 → 10, `max-lines` 600 for test files, `no-var` turned on).
- `ratchet check --base <ref> --admit-from <eslint json>`: the branch baseline's counts and
  values above the base's pass on the same terms, each named
  `ratchet base: admitted by the config change: <file>: <rule> <base> → <branch>` (values:
  `… <rule> value <v>`) before `ratchet base ok: …`; the comparison of `--eslint-json` with the
  working baseline is unchanged. Refused, nothing judged (exit 1): `check --admit-from` without
  `--base` (`ratchet check: --admit-from needs --base <ref>; …`); `--admit-from` next to
  `--admit-new-rules`, `--files`, `--init`, `--measure` or `--sarif`
  (`ratchet: --admit-from and <option> exclude each other; <why>`, for `--sarif`: the previous
  config's run covers ESLint only, so every SARIF count would look added); an `--admit-from` file
  that is no valid ESLint JSON or names a file outside the working directory, with the messages
  of `--eslint-json` (`eslint json invalid: <file>` …).
- `ratchet check --base <ref>` and measured values: when both baselines are schema 2, a value
  above the base's at its position fails with
  `<file>: <rule> value <n> > <m> allowed on <ref>`, the summary
  `ratchet check failed: <k> measured value(s) of <path> above <ref>:<repo path>` and a `fix:`
  line. A schema 1 base under a schema 2 baseline compares counts only (the change that writes
  the values). A schema 1 baseline over a schema 2 base fails with
  `ratchet check failed: <path> is schema 1 and <ref>:<repo path> is schema 2: the measured values would be dropped`.
- `ratchet check --files <path…>` (#622): judges only the listed files (from the working
  directory, symlinks of the nearest existing ancestor resolved), each against its own baseline
  entries (a linted file it does not list is allowed 0 of each rule) and its own measured values;
  ESLint results and messages without a rule id of other files are ignored. Only what is above
  the baseline is reported, in the offender format, then `fix:`; green prints
  `ratchet check ok: <n> file(s) at or below the baseline` (after the schema 1 notice for a
  baseline without values), with no "below it" note and no base comparison. Refused (exit 1):
  with `--base` or `--admit-new-rules` (`ratchet check: --files and --base exclude each other; …`),
  a path not inside the working directory, a listed file ESLint did not lint
  (`ratchet check: --files: not among the files ESLint linted …`, each named), and
  `ratchet update --files` (commander's `unknown option`).
- SARIF input (#695): `check`, `update` and `update --init` take `--sarif <file…>` (SARIF 2.1.0
  logs, read by `parseSarifResults` of `packages/core/src/sarif.ts`, #694) next to or instead of
  `--eslint-json`; one of the two is required, otherwise
  `ratchet: no input; give --eslint-json <file> …, --sarif <file…> …, or both` (exit 1). Rule ids
  are `<tool>/<rule>` (`ruff/C901`, `golangci-lint/funlen`): distinct from ESLint's core rules and
  from other tools, but an ESLint plugin id (`react/jsx-key`) has the same shape, so a tool must
  not share its name with a plugin of the repo; all inputs merge into one count map, and a file
  two inputs report adds up. The same `--sarif` path given twice is refused. Relative URIs can
  name a chain of bases in `originalUriBaseIds`. Only local files count. A failure to resolve
  a URI against an absolute base is reported at the base. A failure to decode the resolved path
  is reported at the `uri` of the result or indexed artifact.
  A log the parser refuses prints `sarif invalid: <file>` and its issues indented; a path
  outside the working directory, a Windows drive-letter path (`C:/work/a.py`) included, prints
  `sarif invalid: <file>: file(s) outside the working directory; run aletha from the directory the tool ran in`
  and the quoted paths. A result without a rule id is a `no rule id:` line with the fix
  `fix: a SARIF result without a rule id: configure the tool to write ruleId on every result, …`.
  `--base`, `--admit-new-rules` and `--measure` work as with ESLint (a tool newly added brings
  new rules; SARIF rules carry no measured values). `check --files` next to `--sarif` is refused:
  `ratchet check: --files and --sarif exclude each other; a SARIF log lists only the files with results, …`.
  `ratchet ok:` counts as linted every file an input names: for a SARIF log only the files with
  results.

- `ratchet plan-upgrade --base refs/remotes/origin/main --before <file> [--static <file>] [--exec <file>] --reason <text>`
  (#1057) prints one review proposal, **not an admission**. At the clean repo root the committed
  candidate may only edit existing, owner-protected ratchet configs and pins (every file and
  admission path of a lint preset, the Gradle init scripts included) without changing modes. The base must already protect `.aletha/ratchet-upgrade.json` and have no proposal.
  Scratch inputs are schema-2 `ratchet update --init --baseline <unused path>` snapshots, never
  portable reports. Produce one with all old tools at the base, and one per candidate phase
  present (at least one). No `cleared`, duplicate options, shared phase rule ids, old slack or
  value-only increases. A measured count rise keeps every old measurement. At least one known
  rule must rise. See `docs/architecture/ratchet.md` for the owner checks. Inputs and proposal
  are bounded at 4 MiB each. Stdout holds deterministic JSON with commit and blob ids, stderr
  lists additions and measurements. Refusal: exit 1, stderr only. No file or index writes, tool
  runs, installations, fetches or approval. A clean tool leaves no findings: reproduce every
  invocation and inspect the whole diff, including manifest scripts.
- `ratchet check --base refs/remotes/origin/main --admit-new-rules-if-changed <paths…> --reviewed-upgrade <mode>`
  (#1058) is opt-in on the trusted row. `static` and `exec` select a single phase;
  `static+exec` and `exec+static` require both snapshots, the running phase first. Each row
  checks its own ordinary reports exactly, including every measurement, and the same canonical
  tracked `.aletha/baseline.json`. The tip of the base must have added only the protected
  proposal on its stated first parent; the clean descendant deletes it, installs precisely
  the reviewed regular config and pin blobs allowed by the row and replaces the baseline.
  No other edit, alternate baseline, admission mode or fallback. Success prints the approval
  commit, reason and admitted file/rule deltas. A proposal edit by itself, including cancellation,
  admits nothing; ordinary work keeps conditional new-rule admission. The check runs no tools,
  fetches nothing and writes nothing. See `docs/architecture/ratchet.md`.
- `ratchet update --apply-upgrade refs/remotes/origin/main` (#1059) is the manual writer for
  that transition, before committing the new baseline. Pass fresh `--eslint-json` and/or
  `--sarif` reports from **every** tool of every configured phase in one invocation. It writes
  only the tracked default baseline, atomically, naming the reason, additions, measurements and
  reductions. A committed rerun at the exact target with identical findings prints `unchanged`.
  Missing or extra findings, different measurements, unsafe paths, a changed baseline, another
  admission mode, `--init` or `--measure` are refused. No tools run. A missing clean tool is
  invisible; each trusted row must still regenerate its reports and check independently.

## How to get to it (user POV)

From the repo root, lint with the same config the gate uses and write the output to a fresh
directory outside the tree: `out="$(mktemp -d)/eslint.json"`, then
`pnpm exec eslint --config eslint.config.js . -f json -o "$out"`. Then
`aletha ratchet update --init --eslint-json "$out"` once, and
`aletha ratchet check --eslint-json "$out"` on every change; after fixing violations,
`aletha ratchet update --eslint-json "$out"` lowers the baseline. During development the
command is `node packages/cli/src/bin.ts ratchet …`. A user sees one `ratchet ok` line, or each
offending file and rule with its counts, the ESLint messages under it, and the `fix:` line. A
committed baseline `fixtures/ratchet/baseline-two.json` (schema 1, the counts of
`two-violations.json`) lets `check --eslint-json fixtures/ratchet/three-violations.json --baseline …`
run from the repo root without writing anything, and `fixtures/ratchet/baseline-measured.json`
(schema 2) does the same for `fixtures/ratchet/measured-complexity-grown.json`. On a branch, CI adds
`--base refs/remotes/origin/main` (a full ref: a tag or local branch named `origin/main` would
shadow the short name), so the branch cannot also raise its own baseline; the extra line says
whether the baseline is within the base's.

In this repo the gate check `ratchet` (`tools/gate/checks/ratchet.mjs`) does all of this through
the promoted bundle: ESLint with `eslint.config.ratchet.js` (size and complexity thresholds and
the plugin's `node` preset, `aletha/no-comments` off, and for vitest's test files the plugin's
`test` preset (#380) and `max-lines` 600 (#783), no other threshold; the plugin from
`ALETHA_ESLINT_PLUGIN`, which the check sets to the judging checkout's
`tools/vendor/eslint-plugin.mjs`) over `packages tools`, then
`check --base refs/remotes/origin/main`. After fixing violations,
`node tools/gate/checks/ratchet.mjs update` lowers `.aletha/baseline.json`. The bundle prints the
ESLint messages under each offender and knows `cleared`. Only when `eslint.config.ratchet.js`
differs from its merge base with `refs/remotes/origin/main` (#171), the gate check and
`ratchet.mjs update` lint the same tree a second time with the merge base's config (written to a
scratch file under `.aletha/.cache/`, removed afterwards) and pass that report as `--admit-from`
(#782): what the config change adds enters, a changed threshold's counts and every count of a new
rule, also in code the same branch adds (only a violation the merge base's config also reports
stays red, so change the config in a PR of its own), and the check accepts the
`ratchet base: admitted by the config change: …` lines. A config absent at the merge base admits
nothing; one ESLint cannot load is red with ESLint's output.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs ratchet`. It copies `fixtures/ratchet/`
(ESLint JSON with repo-relative paths: `two-violations.json`, `three-violations.json` with a new
`src/c.ts` `prefer-const`, `one-violation.json` with the `src/a.ts` one fixed, `parse-error.json`,
`existing-rule-new-file.json`: the three plus an `eqeqeq` in `src/c.ts`; the `measured*`
files, the SARIF logs and `admit-before.json`/`admit-after.json`, described below) into six
`aletha-verify-*` temp directories and asserts, with the default baseline path, in the first:
`update --init` on two violations writes the baseline; `check` on the same prints exactly the
`ratchet ok` line (no message lines); `check` on three violations exits 1 naming
`src/c.ts: prefer-const 1 > 0 allowed` with `  src/c.ts:2:5 'total' is never reassigned. …`
right under it and the unknown-rule line naming `--admit-new-rules` after the `fix:` line;
`update` on them exits 1 with the same two lines and leaves the baseline byte-identical; then
`check --files src/a.ts` on three violations passes (`ratchet check ok: 1 file(s) at or below the
baseline`), `check --files src/c.ts src/a.ts` fails with exactly the `src/c.ts` offender, its
message, the summary, the `fix:` and the unknown-rule lines, `--files src/c.ts` on two
violations passes (linted, no baseline entry), `src/typo.ts` (not linted) and `../x.ts` are
refused, and `--files` with `--base` or `--admit-new-rules` is refused; a copy of
the three-violation fixture with seven `src/c.ts` messages out of order lists the first five by
line and column, then `  … 2 more`; `check` on the parse error exits 1 naming file, line and
column; a second `--init` exits 1. It then rewrites the one-violation fixture with absolute paths
under the copy's real path (accepted, `1 count(s) below it`; `update` lowers `src/a.ts` and the
baseline equals the expected bytes, `no-unused-vars` under `cleared`) and under `/elsewhere`
(rejected, each path named).

In the sixth copy `plan-upgrade` uses the `admit-before`/`sarif-two` snapshots and the candidate's
`admit-after`/`sarif-three` snapshots. It proposes the extra complexity value 11 and the new
`ruff/C901` count, refuses a committed source addition and leaves the baseline byte-identical.
It then commits the proposal alone on `main`, installs the expected joint baseline with just
the approved config edit and proposal deletion, and drives `check --reviewed-upgrade` from
both rows. Both itemize the increases. A smaller exec report and a substituted config with
the right static report each fail; the target stays byte-identical.

For local mode the driver also runs from a separate temp directory, with absolute paths for
reports and a second baseline in the first copy. `update --init` creates it on two violations;
`check` accepts two and rejects three with the message. `update` lowers it on the one-violation
report and `check` now rejects two.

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
`--base` is a usage error. Then `--admit-new-rules-if-changed eslint.config.js` (a path the copy
lacks on both sides) exits 1 with the `prefer-const … allowed on …` line and the note
`… is admitted only along with a change to eslint.config.js, …`; after writing an untracked
`eslint.config.js`, `--admit-new-rules-if-changed package.json eslint.config.js` exits 0 with
exactly `ratchet ok`, `ratchet base: eslint.config.js differs from the merge base with …: new rules are admitted`,
the `new rule prefer-const admitted` line and `ratchet base ok`; against `refs/unrelated` (a root
commit from `git commit-tree`) it exits 1 with the `no merge base` line first. With
`one-violation.json` moved by `git mv` to `moved.json`, listing both admits with
`one-violation.json, moved.json differ …`; a deleted `parse-error.json` admits with
`parse-error.json differs …`; an untracked `crates/a/Cargo.toml` admits through
`:(glob)**/Cargo.toml` and not through `**/Cargo.toml`; a baseline initialised from `existing-rule-new-file.json` (an
`eqeqeq` in `src/c.ts`) exits 1 with exactly the `differs` line, the
`eqeqeq 1 > 0 allowed on …` line, the summary and the `fix:` line, and the baseline is restored.
Without `--base`, with `../eslint.config.js`, `.`, `:(glob)**`, `:(glob)../*.js`, `:!x` and
`--admit-new-rules-if-changed=-x` (one line, then each), and next to `--admit-new-rules`, `--admit-from` and `--files`, it prints
exactly its refusal.
Last, `update` on two violations lowers `prefer-const` to zero, the
baseline equals the expected bytes with `"cleared": ["prefer-const"]`, and
`update --admit-new-rules` on three violations exits 1 naming `src/c.ts: prefer-const 1 > 0 allowed`
and leaves the baseline as it was.

In the third copy it drives the measured values with `measured.json` (`src/a.js` with a
`complexity` of 13 and a `max-depth` of 5, `src/big.js` with `max-lines` 684, `src/c.js` with one
`eqeqeq`): `update --init` writes exactly `baseline-measured.json` (schema 2);
`check` on `measured-complexity-grown.json` (complexity 14) exits 1 with exactly
`src/a.js: complexity value 14 > 13 allowed`, the message under it, the summary and the `fix:`
line; `check` on `measured-lines-grown.json` names `src/big.js: max-lines value 694 > 684 allowed`;
`update` on the grown complexity exits 1 and leaves the baseline byte-identical; `check` on
`measured-unreadable.json` exits 1 with exactly the `cannot read the measured value` line;
`check` on `measured-shrunk.json` (complexity 12) reports `1 count(s) below it`, and `update`
prints `lowered: src/a.js: complexity value 13 → 12` and writes `[12]`. Then, with
`--baseline baseline-measured-v1.json` (schema 1): `check` on the grown complexity exits 0 with
exactly the schema 1 notice and `ratchet ok`; `update --measure` on `measured.json` writes a file
equal to `baseline-measured.json`; the same `check` now exits 1 naming the grown value.

In the fourth copy it drives the SARIF input with `sarif-two.json` (ruff: `app/main.py` `C901`,
`app/db.py` `F401`) and `sarif-three.json` (the two plus `app/api.py` `C901`): `update --init`
with `--eslint-json two-violations.json --sarif sarif-two.json` writes one baseline whose counts
are exactly the two ESLint ones and `ruff/C901`, `ruff/F401`; `check` with `sarif-three.json`
exits 1 with exactly `app/api.py: ruff/C901 1 > 0 allowed`, its message, the summary and the
`fix:` line; `check --files app/main.py` next to `--sarif` exits 1 with exactly the
`--files and --sarif exclude each other` line.

In the fifth copy it drives `--admit-from` with `admit-before.json` (the previous config's run:
`src/a.js` complexity 13 and max-depth 5, `src/big.js` max-lines 684, `src/c.js` one `eqeqeq`,
`src/a.test.js` clean) and `admit-after.json` (the same tree with complexity 12 → 10, which adds a
`complexity` 11 in `src/a.js`, `max-lines` 600 for test files, which adds 812 in
`src/a.test.js`, and `no-var` on in `src/c.js`): `update --init` on the previous run, then a git
commit with `refs/remotes/origin/main` at it; plain `update` on the new run exits 1 naming
`src/a.test.js: max-lines 1 > 0 allowed` and `nothing written`; `update --admit-from` prints
exactly the three `admitted by the config change: … <old> → <new>` count lines, the
`… src/a.js: complexity value 11` line and the summary with
`3 count(s) admitted by the config change, 7 violation(s) remain`; a second run prints exactly
`unchanged`; `check --base --admit-from` exits 0 with exactly `ratchet ok`, the same four lines
prefixed `ratchet base: ` and `ratchet base ok`; `check --base` without it exits 1 naming
`src/a.test.js: max-lines 1 > 0 allowed on refs/remotes/origin/main`. With a second `eqeqeq` in
`src/c.js` in both runs (the code grew), `update --admit-from` exits 1 naming
`src/c.js: eqeqeq 2 > 1 allowed` and `nothing written` (baseline byte-identical), and
`check --base --admit-from` against a baseline holding that count exits 1 with exactly the
`eqeqeq 2 > 1 allowed on …` line, the summary and the `fix:` line. Last, each usage refusal
prints exactly its line: `check --admit-from` without `--base`, and `--admit-from` next to
`--admit-new-rules`, `--files`, `--init`, `--measure` and `--sarif`; an `--admit-from` report
that is an empty array (`eslint json invalid: empty.json` and the `(root)` issue) or names
`/elsewhere/x.js` (the outside-the-working-directory refusal) is refused too, and none of them
touches the baseline.

In the sixth copy, `plan-upgrade` proposes a config-only change from ESLint and SARIF snapshots
and rejects a source edit. After committing just the proposal on the base, the driver consumes
the reviewed config and removes the proposal. `update --apply-upgrade` writes the exact result
of an independent joint run and leaves it unchanged on a committed rerun. Both trusted
`--reviewed-upgrade` roles pass; a missing finding and a substituted config fail. After the
consumption lands, replay fails and later `ruff/C901` growth is red.

## Gotchas

- Run `aletha` from the directory ESLint ran in. ESLint writes absolute paths under its own
  working directory with symlinks resolved (`/private/var/…` on macOS for a `/var/…` temp dir);
  the driver builds absolute paths from `realpathSync` for that reason.
- The inputs must cover every file the baseline covers: pass every input the baseline was built
  from (the ESLint report and each SARIF log) on every run. Outside reviewed upgrades, lint a
  subset or leave out an input and `check` passes trivially for the rest, while `update` drops
  their entries (stricter, never looser).
- A renamed file loses its entries: its violations count as new under the new name, and `update`
  refuses. Fix them. Raising the baseline (`--init`, `--admit-new-rules`, `--admit-from`, `--apply-upgrade`)
  is an owner decision, not an agent's: ask with `node tools/ticket.mjs block`.
- `--admit-new-rules` cannot tell a rule just turned on from one that was always on but never had
  a violation: the ratchet sees only ESLint messages, so such a rule also counts as new (once it
  has had a count it stays known through `cleared`). That is why this repo's gate does not use it:
  it admits only when the protected ratchet config changes on the branch, through `--admit-from`
  (#171, #782), so admitting always rides on a PR a human merges, and the
  `admitted by the config change` lines name every count.
- A baseline with `cleared` needs an `aletha` that knows the key; an older one (such as a bundle
  promoted before #169) rejects it as `baseline invalid: … (root): …`.
- A schema 2 baseline needs an `aletha` that knows `values`; an older one (such as a bundle
  promoted before #116) rejects it at `schema`. This repository's own `.aletha/baseline.json`
  therefore stays schema 1 until a promote carries #116; then
  `node tools/vendor/aletha.mjs ratchet update --eslint-json <eslint json> --baseline .aletha/baseline.json --measure`
  writes its values.
- The measured value is read from ESLint's message text, pinned to ESLint 10's wording in
  `packages/core/src/baseline-values.ts`. An ESLint that words a threshold message differently
  makes every run fail with `cannot read the measured value`: update the pattern there with a
  test for the new text. `@typescript-eslint/max-params` is a different rule id and is only
  counted.
- Values are compared by position in the sorted list, not by function. In a file with
  complexities 30 and 11, removing the first function lets the second grow to 30 in the same
  change: `check` then reports `1 count(s) below it` and `update` records `[30]`.
- `update` writes one canonical text, each `values` list on one line and `cleared` one rule per
  line, which Prettier wraps or joins by its print width. A repository whose Prettier checks JSON
  lists the baseline in `.prettierignore`, as this one does since #543; `update` on an unchanged
  tree then changes no byte.
- `--eslint-json` and `--baseline` are relative to the working directory, not to the repo's git
  root; `--base` and `--apply-upgrade` call git.
- Proofs never touch this repo's own `.aletha/baseline.json`; the tests pass `--baseline` inside
  their temp directory, the driver uses only paths in its temporary folders.
- `packages/core/src/baseline.ts` also exports `keyPath` and `parseWith` for the SARIF parser
  `packages/core/src/sarif.ts`: an edit to those helpers changes the refusal text of
  `--eslint-json` and of `--sarif` alike.
- `--sarif` takes every argument up to the next option as a log file. `--sarif` with no file
  takes the next option as one (`--sarif --baseline b.json` reads `--baseline` as a log), and an
  argument after the files is read as a log too; both are then refused as unreadable, never
  ignored.
- `aletha ratchet packets` cuts the baseline into work packets and writes no baseline; it has its
  own map, `ratchet-packets.md` (#1231).
