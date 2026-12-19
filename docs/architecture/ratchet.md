# Ratchet

- `ratchet` (`tools/gate/checks/ratchet.mjs`, PRD G-2) holds size and complexity thresholds and
  the `node` preset of `@aletha/eslint-plugin` (G-1; see "The `node` preset" below), and for
  test files the plugin's `test` preset and `max-lines` 600 (G-5; see "The `test` preset"
  below).
  The judged tree's ESLint (from its `node_modules`, like `lint`) runs with the protected
  threshold config `eslint.config.ratchet.js` over every JS and TS extension under `packages/`
  and `tools/` (`tools/vendor/` excluded; `complexity` 10, `max-depth` 3, `max-params` 4,
  `max-lines-per-function` 60 and `max-lines` 400, blank lines and comments not counted; on
  vitest's test files only `max-lines`, at 600; `noInlineConfig`, so an `eslint-disable`
  comment becomes a message without a rule id, which the ratchet refuses). The judge's bundle
  then runs
  `aletha ratchet check --eslint-json <temp file> --base refs/remotes/origin/main` in the
  judged tree: each count of violations per file and rule may not exceed
  `.aletha/baseline.json`, and that baseline may not exceed the one at
  `refs/remotes/origin/main` (`compareCounts`), so a branch can neither add a violation to a
  file nor raise its own baseline. A count below the baseline is red too, until the baseline is
  lowered with `node tools/gate/checks/ratchet.mjs update` (same ESLint call, bundle's
  `ratchet update`): otherwise a fix would leave room for the next violation. Phase `static`:
  the only code of the judged tree it loads is the protected config, the baseline is data.
  The row is `node "$ALETHA_GATE_JUDGE/tools/gate/checks/ratchet.mjs" check --root "$ALETHA_GATE_ROOT"`
  (#395; before, Stage 0's `run.mjs --row ratchet`, which read the same): the judged tree's
  ESLint binary, `eslint.config.ratchet.js` and baseline, the judge's plugin and CLI bundles
  (in CI `base/`, the default branch's tip), the baseline compared with the judged tree's
  `refs/remotes/origin/main`. So a PR that weakens its own `eslint.config.ratchet.js` is judged
  with the weakened config; what holds it is the protected path `**/eslint.config.*`
  (`.aletha/policy.json`, `.github/CODEOWNERS`): such a PR merges only by the owner.
  Green only on exit 0 with `ratchet ok:` (without counts below the baseline) followed by
  `ratchet base ok:` or `ratchet base: no baseline at`. The product also holds the measured
  value of every violation of the five threshold rules (#116): a schema 2 baseline has, next to
  `counts`, the key `values` (file → rule → the numbers from ESLint's messages, sorted
  descending, one per count). `check` compares the lists position by position and is red on
  `<file>: <rule> value <new> > <old> allowed`, `update` lowers them and refuses a grown one,
  `check --base` compares them with the base's, and a message of one of the five rules whose
  number cannot be read is a refusal (`baseline-values.ts` in `core` pins each message format).
  A schema 1 baseline stays valid and is judged by counts, with a notice before `ratchet ok:`;
  `aletha ratchet update --eslint-json <file> --measure` turns it into schema 2. This
  repository's `.aletha/baseline.json` is schema 2 since #509: one run of
  `node tools/vendor/aletha.mjs ratchet update --eslint-json <eslint json> --baseline .aletha/baseline.json --measure`
  (the lint run as `ratchet.mjs` makes it) wrote the values of every violation of the five
  threshold rules; the counts of all other rules carry no values.
  - **Limits.** A schema 2 baseline compares the values of one file and rule by position in the
    sorted list, not by
    function: when the largest violation of a file is removed, a smaller one of the same rule
    in that file may grow up to the removed value in the same change (the count below the
    baseline is then red until `update`, which records the new list). Code outside
    `packages/` and
    `tools/` (skill helpers under `.agents/skills/`, fixtures, root config files) is not
    judged, nor is a file without a JS or TS extension (Node can import one; under the
    protected `tools/` it waits for a human merge anyway). Untracked or ignored files under
    `packages/` and `tools/` are judged locally (ESLint walks the directories): delete build
    output such as a `dist/` there before running the gate. The config does not ignore
    `dist/`, since a force-added one would then escape the check.
  - The baseline stays unprotected, so lowering it is routine. Raising it is an owner decision,
    made in a human-merged change to `eslint.config.ratchet.js` (for example a file-scoped
    override, or a newly enabled rule whose existing violations are admitted), not in the
    baseline. The baseline is machine-written data: its only writer is `ratchet update`, which
    emits one canonical text (each `values` list on one line, `cleared` one rule per line), so
    `.prettierignore` lists it and Prettier neither formats nor judges it (#543).
  - **The `node` preset (#171).** The config spreads `configs.node` of the plugin into the same
    files as the thresholds, with `aletha/no-imperative-timers` and `aletha/no-swallowed-catch`
    on and `"aletha/no-comments": "off"` on its own line, the default until the owner decides
    (#16) whether to require comment-free code here (on #171's tree it would admit 2,086 counts
    in 126 files), a one-line change when it comes. The plugin comes from `ALETHA_ESLINT_PLUGIN`,
    which `ratchet.mjs` sets to the judging checkout's `tools/vendor/eslint-plugin.mjs` (in CI
    `base/`, the default branch's tip; a missing one is red naming `pnpm promote`); a plain
    `pnpm exec eslint --config eslint.config.ratchet.js` by hand falls back to the config's own
    checkout's bundle. Never `packages/eslint-plugin/src`: a rule changed there reaches this
    repo's ratchet only through a promote PR. A new timer or swallowed `catch` is red with the
    rule's message and its fix text under the count. `aletha/no-swallowed-catch` reached the
    bundle in a promote PR (#734) and was turned on in this config by #769, which admitted its
    existing violations: 91 counts in 67 source files, none in test files.
  - **The `test` preset (#380).** Vitest's test files (`packages/*/src/**/*.test.ts` and
    `tools/**/*.test.mjs`, the globs of `vitest.config.ts`) have their own entry with
    `configs.test`'s rules from the same bundle: `aletha/no-flake-workarounds` (no `skip`,
    `todo`, `fixme`, `x…`, retries or runner sleeps; a `skipIf` with a computed condition is not
    reported) and `aletha/no-imperative-timers`; and one threshold, `max-lines` 600 with blank
    lines and comments not counted (#783; the p90 of the distribution measured in #613). No
    other threshold (a `describe` callback is a function, so per-function limits would judge
    whole suites) and no `no-comments` there, and the `node` entry ignores them. #783 admitted
    the test files already above 600 with their measured line counts: 20 of 253 test files, the
    largest `packages/cli/src/gate/run.test.ts` (1,420), `packages/cli/src/ratchet/ratchet.test.ts`
    (1,245) and `packages/cli/src/init/setup/run.test.ts` (1,179); they may only shrink. A new
    test file above 600 is red as `<file>: max-lines 1 > 0 allowed`, an admitted one that grows
    as `<file>: max-lines value <n> > <m> allowed`. Consumers' `eslint.config.ratchet.mjs`
    (`aletha init`) has no test-file limit. Measured when the preset came in, on 113 test files: no
    `no-flake-workarounds` report (the five `skipIf` calls have computed conditions) and five
    timers in three files, admitted into the baseline (`packages/cli/src/correct/propose.test.ts`
    2, `packages/cli/src/gate/run.test.ts` 2, `tools/identity/token-file.test.mjs` 1); #407
    tracks replacing the four in `packages/` with a wait on the condition. A new skip or timer in
    a test file is red with the rule's message and its fix text under the count. Test files are
    judged under the same `noInlineConfig` as other files now, so an `eslint-disable` comment in
    one is a message without a rule id there too, which the ratchet refuses.
  - **Admitting a config change.** `ratchet check --base` and `ratchet update` admit only on a
    branch whose `eslint.config.ratchet.js` (working tree included) differs from the one at its
    merge base with `refs/remotes/origin/main`, which only a protected, human-merged change can
    do. There `ratchet.mjs` lints the same tree a second time with the merge base's config (#782)
    and passes that report as `--admit-from <eslint json>`: the config is written with
    `git show` to a scratch file under the gitignored `.aletha/.cache/` and removed in a
    `finally`; same targets, same `ALETHA_ESLINT_PLUGIN`, so only the config differs. The file
    lies inside the judged tree so that its imports (`typescript-eslint`) resolve from the tree's
    `node_modules` and ESLint keeps the working directory as base path; a copy outside the tree
    fails with `ERR_MODULE_NOT_FOUND`. A merge-base config ESLint cannot load is red with
    ESLint's output; a config absent at the merge base (the PR that introduces it) gets no second
    run and admits nothing. So a changed threshold or scope of a known rule (`max-lines` for test
    files, #613) enters the baseline in the PR that changes the config, and so does every count of
    a new rule, which the merge base's config lacks. Only a violation the merge base's config
    also reports stays red. Limits: the second run lints the same tree, so code the branch adds
    that breaks only the changed threshold or the newly enabled rule is admitted with the config
    change (max-params 4 → 3 plus a new 4-parameter function: `max-params 0 → 1`, green); a
    config change admits the violations of the changed rule that arrive with it. Change the
    config in a PR of its own, without other code. `update` prints
    `admitted by the config change: <file>: <rule> <old> → <new>` per admitted count, and a
    second run admits nothing more; the check accepts the same lines, prefixed
    `ratchet base: `, between `ratchet ok:` and `ratchet base ok:`. Before #782 the gate passed
    `--admit-new-rules` instead (#171): it admitted only rules no baseline had seen, so a rule
    enabled without a violation stayed new, and a known rule's changed threshold could not enter
    at all. The judge is `main`'s `ratchet.mjs`: a PR that changes the config is judged by the
    admission `main` already has. #380 was the first PR that admitted existing violations that
    way: that PR is the admission, and the owner's merge of its protected config change is the
    approval.
    `ratchet update --admit-from <eslint json>` and
    `ratchet check --base <ref> --admit-from <eslint json>` (#781) take the ESLint
    report of the same tree linted with the previous config and admit, per file and rule, only
    what the config change adds: a rise of at most `max(0, now − before)` counts, and for a
    measured rule the values `now` holds that `before` lacks (the rest of the list is compared
    as always). A rise both runs report is the code's and is refused. Each admission is named
    (`admitted by the config change: <file>: <rule> <old> → <new>`, under `check --base` with
    the prefix `ratchet base: `). It excludes `--admit-new-rules`, `--files`, `--init`,
    `--measure` and `--sarif` (the previous config's run covers ESLint only). The pure split is
    `packages/core/src/baseline-admit.ts`, the CLI wiring `packages/cli/src/ratchet/admit.ts`.
    A repository that adopted Aletha has no `ratchet.mjs`: its gate row runs the CLI, so the
    CLI carries the same rule (#784, #613).
    `ratchet check --base <ref> --admit-new-rules-if-changed <path…>` behaves as
    `--admit-new-rules` exactly when a listed path differs from Git's merge base of `HEAD` and
    `<ref>`'s commit, after the line
    `ratchet base: <path>[, <path>…] differ(s) from the merge base with <ref>: new rules are admitted`;
    otherwise it admits nothing, and the refusal's new-rule note says a new rule is admitted
    only along with a change to the listed paths. The merge base, not `<ref>` itself, so a
    change `main` made after the branch left it does not count, and the working tree is
    compared, not `HEAD`, so the run that judges uncommitted work (the stop hook, a local gate)
    decides as the push will. A path is changed when it differs in object ids between the
    merge base's tree and `HEAD`'s, or `HEAD`'s and the index (an edit, a deletion, either side
    of a rename), when a tracked file under it differs in the working tree from the index both
    byte for byte and from what checking the index entry out writes
    (`git cat-file --filters :./<file>`: end-of-line conversion, `ident`, filter drivers), or
    when it holds an untracked file git does not ignore (a new config not yet added). So
    neither a branch that only changes `.gitattributes` (git's clean filter would re-read a
    byte-identical CRLF file as changed; an `eol=crlf` would rewrite a mixed one on checkout)
    nor `core.autocrlf` counts. A smudge filter configured only locally can make a local run
    see a file as unchanged that CI, without it, sees as changed: accepted, CI decides. A path
    absent on both sides is
    unchanged. Without a merge base (a shallow clone, unrelated
    histories) nothing is admitted and
    `ratchet base: no merge base of HEAD and <ref>: new rules are not admitted` comes first.
    Git runs without the variables that point it elsewhere (`gitEnv`, `GIT_DIR` and kin).
    Refused, nothing judged: without `--base`; next to `--admit-new-rules`, `--files` or
    `--admit-from`; a path that is empty, starts with `-`, is absolute, or is the working
    directory itself (any change would admit) or outside it. The code is
    `packages/cli/src/ratchet/admit-if-changed.ts`; #785 makes
    `aletha init`'s ratchet row pass it.
  - A branch behind `main` whose baseline is above `main`'s for entries it did not touch (`main`
    lowered them) is red until it merges `origin/main`, as `ship` does first. A judged tree
    without the baseline is red; when `origin/main` has one the output says to merge it (a
    branch from before the baseline). A base without the file passes with `no baseline at`:
    that is the PR that introduces it (#54), on which `main`'s judge does not run the check.
- **The ratchet over named files (#622).** The thresholds reach the agent at stop, not at the edit
  that crossed one (Tornhill's per-edit loop, "AI-friendly Code").
  `aletha ratchet check --files <path…> --eslint-json <file>` judges the listed files alone:
  their counts against their own baseline entries (a file the baseline does not list is allowed
  0 of each rule), their measured values against their own recorded ones, and their messages
  without a rule id; ESLint results of other files are ignored. A listed path is resolved through
  its nearest existing directory's symlinks, so an absolute path through a link (an edit hook's
  `/var/…` on macOS) still meets the resolved working directory. Every listed file must be among
  the files ESLint reported: a typo, a directory or a file the ESLint run left out is refused,
  never passed as clean, so a per-edit row cannot fail open. It reports only what is above the
  baseline, in `check`'s offender format with its `fix:` lines, and ends green with
  `ratchet check ok: <n> file(s) at or below the baseline` (after `check`'s schema 1 notice for a
  baseline without measured values): no `--base` comparison and no "below it" note, both of
  which only mean something over the whole tree. Refused, nothing judged: `--files` with
  `--base` or `--admit-new-rules`, a path not inside the working directory, a listed file
  ESLint did not lint, and `ratchet update --files` (no such option). A per-edit row runs it
  (#624).
  - **Cost, measured on 2026-12-04 on an Apple M4.** One ESLint run with `eslint.config.ratchet.js`
    over one file of this repo takes 0.6 to 0.9 s (`packages/core/src/metrics.ts`,
    `packages/cli/src/gate/run.ts`, `packages/core/src/metrics-hotspots.ts`, three runs each);
    over all of `packages` and `tools` it takes 2.6 s, so starting ESLint is most of the cost.
    `ratchet check --files` adds 0.8 s from the TypeScript sources and about 0.2 s through the
    vendored bundle (its start is 0.16 s). A per-edit ratchet costs about one second.
- **SARIF input (#694, #695).** Linters of other languages (ruff, golangci-lint, clippy through
  `clippy-sarif`, PMD, SpotBugs, Checkstyle, Psalm, PHPStan) write SARIF 2.1.0, not ESLint's JSON.
  `parseSarifResults` in `packages/core/src/sarif.ts` reads a log into the same per-file
  messages `countViolations` takes; `aletha ratchet check|update --sarif <file…>` feeds it, next to
  or instead of `--eslint-json` (`packages/cli/src/ratchet/inputs.ts` reads and merges the
  inputs). The baseline format does not change: a SARIF rule id is `<tool.driver.name>/<rule>`
  (`ruff/C901`), distinct from ESLint's core rules and from other tools, and one baseline holds
  every tool's counts. An ESLint plugin id (`react/jsx-key`) has the same shape, so a SARIF tool
  named like a plugin of the repo would share its counts, and a fixed ESLint violation could
  offset a new one of the tool: a repository gives no tool such a name. What the parser reads, so
  that nothing leaks past the ratchet:
  - every result counts except kind `pass` and `notApplicable`, as often as its
    `occurrenceCount` says, a suppressed one too (the protected config is where a rule is
    switched off, as `noInlineConfig` does for ESLint); one log holds at most 1,000,000;
  - a run whose tool did not finish (`invocations[].executionSuccessful: false`) or that has no
    `results` key is refused: its results were not determined (a clean run writes an empty list);
  - the rule comes from `ruleId`, `rule.id` or an index into the driver's rules (`-1` is none); an
    index into a tool extension (`rule.toolComponent`) is refused, a result naming no rule is a
    rule-less message no baseline allows;
  - paths come from relative and `file:` URIs, chained `uriBaseId`s (RFC 3986 against an absolute
    base) and artifact indexes; a `file:` URI on another host is refused, and the CLI refuses a
    path outside the working directory, a drive-letter path (`C:/…`) on POSIX included.
  - **Limits.** SARIF rules carry no measured values: a schema 2 baseline counts them only, so an
    existing violation of a SARIF rule may grow until the tool reports it as a second one.
    `check --files` refuses `--sarif`, because a log lists only the files with results and an
    unanalysed file would pass as clean; a per-edit row for SARIF tools comes with the stack
    packs. `aletha init`'s planner runs SARIF steps in its `ratchet` and `ratchet-exec` rows
    (#799, [init-gate.md](init-gate.md#sarif-steps)); the CLI passes the steps of the detected
    build tools' lint presets, ruff on a uv, Poetry or pip root
    ([init-gate.md](init-gate.md#lint-presets-of-the-build-tools)).

## Propose a pinned upgrade (#1057)

`aletha ratchet plan-upgrade` prints review data. It grants no allowance, changes no file or
index, runs no linter or repository code, installs nothing and never fetches. Neither a lockfile
diff nor running the old config with new binaries proves what changed. A regular new rule alone
still uses `--admit-new-rules` and the gate's conditional admission.

1. Before the base commit S, the owner opts in by protecting `.aletha/ratchet-upgrade.json`
   (outside `.aletha/ratchet/`) and each file to edit in `protectedPaths`. S must have a regular
   schema-2 `.aletha/baseline.json` and no proposal. Migrate schema 1 with `--measure` or lower
   old slack separately. Use complete clean checkouts and fresh files outside them.
2. At S run **all** old tools with S's pinned versions and configs, in S's root. From that same
   root run `aletha ratchet update --init --baseline "$scratch/before.json" <report flags>`,
   with a previously unused path and the normal `--eslint-json` and/or `--sarif` flags. A scratch
   snapshot is the result, not a raw report to move between roots. Its counts and every sorted
   measurement must equal S's, ignoring only S's historical `cleared`.
3. Commit just the intended edits on a descendant of S. Use existing regular files with unchanged
   modes: `eslint.config.ratchet.mjs`, root `package.json`, a root JS package-manager lockfile or
   an exact preset config or pin (`LINT_PRESET_ROWS`, including secondary steps). Not any file
   under the admission folder, not policy, gate, installed record, baseline or source. In the
   candidate root repeat step 2 with the new pins and configs, **once per phase** with all that
   phase's tools, into unused `static.json` and `exec.json` paths. Never substitute an empty run
   for a failed, partial, missing or stale report. Stop if a tool failed.
4. In the clean candidate root, with the local remote-tracking ref pointing at S, run:

   ```sh
   aletha ratchet plan-upgrade --base refs/remotes/origin/main \
     --before "$scratch/before.json" --static "$scratch/static.json" \
     --exec "$scratch/exec.json" --reason "Explain the increase" >"$scratch/proposal.json"
   ```

   Omit only a phase the candidate does not have. At least one is required. Each option and
   scratch file is used once. Snapshots have schema 2 without `cleared`; the two phases cannot
   share a rule id, even across files. The policy, baseline, each snapshot and the entire
   proposal are each limited to 4 MiB (4,194,304 UTF-8 bytes). Refusals exit 1 with diagnostics
   on stderr and no JSON. Success lists the added file/rule counts and extra measurements on
   stderr. Stdout is one schema-1 document: `from` (S's full commit id), nonblank `reason`,
   sorted `changes` (path and new `blob` id), and the supplied `static` and/or `exec` snapshots.
   No commands or report paths.

The exact next baseline is the snapshot union, lowering discarded counts and retaining known
rules with no remaining findings under `cleared`. A known rule, including a cleared one, must
rise in some file. A growing measured count must retain all old values, duplicates included;
only the extra measurements enter. Otherwise compare descending values by position as usual.

**Owner review:** reproduce the complete old and new invocations with the intended binaries,
configs and roots. A clean tool, a missing tool and a stale clean result can look identical in
the data. Inspect the entire diff, especially scripts in manifests. The proposal does not
establish row eligibility or approve itself. Only a separate owner-reviewed proposal already
merged alone on the protected default branch could serve as approval, never a PR's own copy.

## Write the reviewed baseline (#1059)

Start a branch at approval commit A after the owner has merged **only** the proposal on S.
Use a full, clean checkout with `refs/remotes/origin/main` still at A. Commit the reviewed config
and pin edits and deletion of `.aletha/ratchet-upgrade.json`, nothing else. Leave the tracked
`.aletha/baseline.json` exactly as it was at A. From the repository root, run all the usual lint
commands with the new pins into fresh regular files outside the checkout. Stop if any tool
failed. Pass **every phase's reports together** to one command, for example:

```sh
aletha ratchet update --apply-upgrade refs/remotes/origin/main \
  --eslint-json "$scratch/eslint.json" --sarif "$scratch/ruff.sarif" "$scratch/go.sarif"
```

Omit only inputs your project does not use. Do not combine this with `--init`, `--measure`,
another admission mode, an alternate baseline or a different ref. The writer checks the
protected transition below and requires exact counts and sorted measurements across the
reviewed phases. It lists the reason, the additions with their measurements and the reductions.
Only then can the canonical schema-2 baseline replace A's in one rename. Disappearing rules
join historical `cleared` entries. Commit that file on the same branch before running the gate.
Do not hand-edit it. A clean committed rerun at that target checks the reports again and writes
nothing; any different finding still fails.

This command starts no linters, installs nothing, fetches nothing and does not stage or commit.
It sees reports, not invocations: an omitted clean tool is indistinguishable from no findings,
and a matching union cannot prove which phase produced a finding. **Before merge, each trusted
row must independently rerun its usual fresh-report command and check its own phase** as below.
The trusted rows decide the allowed paths and enabled phases, not the writer. This manual path
does not change `aletha update` or generated gates.

## Verify a reviewed upgrade (#1058)

This is an opt-in check for **tracked** consumer repositories, not a generated default. Before
planning, the owner enables it on the default branch and requires every configured row to pass.
Keep the row's usual fresh report commands and flags and its literal admission paths. Add
`--reviewed-upgrade <mode>` to `ratchet check --base refs/remotes/origin/main --admit-new-rules-if-changed <paths…>`.
Use `static` or `exec` for a single row. With both rows, use `static+exec` on `static` and
`exec+static` on `exec`. The first phase names the reports this invocation checks. Neither row
reads the other row's reports or starts a linter. Do not pass an alternate baseline, `--files`,
`--admit-new-rules` or `--admit-from`.

- Merge only the creation of `.aletha/ratchet-upgrade.json` on S. This gives approval commit A,
  whose first parent must be S. Both commits must explicitly owner-protect the proposal and
  each approved edit. A branch's policy or proposal cannot grant permission. Another merge
  invalidates the approval; abandon it by deleting the proposal alone and plan again.
- Consume on a clean, fully checked-out descendant of A. The **whole** change from A must
  delete the proposal, edit exactly the approved files without changing modes, and replace
  `.aletha/baseline.json`. Every new config or pin blob must match the proposal and every path
  must be listed in the trusted row. The `.aletha/ratchet` entry also covers exact preset
  config names, not arbitrary children. No glob, other folder or gate edit qualifies.
  Use a checkout without external Git filters. The check verifies raw bytes or Git's exact
  built-in checkout conversion, not just content normalized by Git on the way into the index.
  It refuses to infer ordinary admission from a difference that could be a smudge filter.
- The committed and working baseline must equal the canonical schema-2 union, including
  historical `cleared` rules. Each row independently checks the exact phase set and every
  count and sorted measurement for its own phase, even decreases. The ordinary working
  baseline check still applies. Rerun **all** tools of that phase with fresh reports: an
  omitted clean tool is indistinguishable from no findings in the snapshot.
- Success names A, the reason and each admitted increase. No check writes the target. An
  incomplete consumption cannot fall back to ordinary admission. Proposal edits, including
  local edits and cancellation, grant no new rules. Otherwise the ordinary comparison
  (including bootstrap) still applies. After consumption the default branch no longer holds
  an approval, so subsequent increases fail as before.
