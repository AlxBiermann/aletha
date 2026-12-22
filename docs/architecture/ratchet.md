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
    A path is literal, a `*` in it included. `:(glob)<pattern>` (#997) is a glob as git reads it,
    below the working directory: `:(glob)**/Cargo.toml` differs when any `Cargo.toml` does, at any
    depth, vendored ones included. It is the only pathspec magic taken; in a shell it needs
    quotes. Refused, nothing judged: without `--base`; next to `--admit-new-rules`, `--files` or
    `--admit-from`; a path that is empty, starts with `-`, is absolute, or is the working
    directory itself (any change would admit) or outside it; a glob for everything (`:(glob)**`)
    or with an empty, `.` or `..` segment; another magic (`:!`, `:(top)`). The code is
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

## Work packets

`aletha ratchet packets [--format text|json|tasks] [--out <dir>] [--max-violations <n>]
[--max-files <n>]` (G-3) cuts the baseline into packets an agent can finish in
one change. It reads the baseline, the file names, git history and `.aletha/gate.json`, changes
none of them and asks no model. `packages/core/src/ratchet-packets.ts` cuts,
`ratchet-packet-text.ts` prints.

- **A packet** is files of one folder, at most 10 violations and 5 files (`PACKET_LIMITS`; the two
  `--max` options change them). A file with more violations than that is a packet of its own. Every
  file of the baseline is in exactly one packet.
- **The id** is `packet-` and 10 hex digits of the sha256 of the packet's file paths, so it stays
  while its files do and names the same packet in every clone. A folder over a limit is halved by
  the hash of each path, not by position. So a file that reaches zero changes the id of its own
  packet only, with one exception: when the two halves of a folder then fit into one packet, they
  become one. Both cannot hold at once with packets that are never needlessly small.
- **Order.** Busiest first: by the most changes one of the packet's files had in the last 30 days
  ([hotspots](metrics-hotspots.md)), then by violations, then by path. Without readable history a
  note on stderr says so and the violations decide.
- **`--format json`** prints one object `{ "schema": 1, "limits": { "maxViolations", "maxFiles" },
"packets": [...] }`; each packet has
  exactly these keys:

  | Key          | Value                                                                                    |
  | ------------ | ---------------------------------------------------------------------------------------- |
  | `id`         | as above                                                                                 |
  | `files`      | repo-relative paths, sorted                                                              |
  | `violations` | their sum in the baseline                                                                |
  | `rules`      | `{ "rule", "count", "fix" }` each, most first; `fix` is null for a rule of another tool  |
  | `tests`      | the files' tests found by name (`<name>.test.*`, `<name>.spec.*`, `_test.go`, …), sorted |
  | `changes`    | changes of its busiest file in the last 30 days; null when not measured                  |

- **`--format tasks --out <dir>`** writes one `<id>.md` per packet, a task file `aletha task new`
  accepts as Ready: the goal with each rule's fix and the command that lowers the baseline (taken
  from the gate's `ratchet` row), and three proof criteria: the files' tests pass unedited (for a test the
  packet itself holds: its cases stay the same and pass), the
  baseline has no entry for the files, the gate is green. A file that is there with another text stops the run
  before the first is written.
- **Limits.** The fix texts are those of Aletha's own rules; for a rule of ESLint or another
  linter the packet names the rule alone. A test is found by its name, not by what it imports: a
  packet without one asks for the tests to be found or written first. Paths with a character the
  Scope grammar refuses (a blank, a bracket) stand there with `?` in its place.

## Owner-approved upgrades in a tracked repository

**Why the ordinary upgrade is red.** The generated consumer gate (#784/#785) admits new
rule IDs only, not a new occurrence of a rule it already knows, even one in `cleared`.
Tightening `max-params` from 4 to 3 can turn `[5]` into `[5, 4]` on untouched code.
`ratchet update --admit-from` can write that locally for ESLint, but it does not change
the default branch's `check --base` command and cannot be combined with SARIF. Restoring
old configs into a live tree risks overwriting work and executing old code with **new**
tools. Never reset or delete the baseline, suppress findings, point the base at the PR,
skip checks or merge red. Fix the findings instead if you cannot meet the conditions below.

### One-time owner setup, before widening

This path is manual, not `init --local`, and not a change to generated defaults.

1. In a separate protected change, install an Aletha build with `plan-upgrade`,
   `check --reviewed-upgrade` and `update --apply-upgrade` on the default branch and on
   the runners. Pin the judge and the `ratchet check` executable, not just the launcher:
   row commands run **in the PR root**. For example, with a locked install in the base
   checkout, use `"$ALETHA_GATE_JUDGE/node_modules/.bin/aletha" ratchet check` in each
   full row, not a PR-resolved `npx` or `PATH` lookup. In the examples `aletha` means
   that same trusted build, available by absolute path outside the candidate.
2. In protected `.aletha/gate.json`, keep every linter, its phase, report cleanup, exit
   handling, `--base refs/remotes/origin/main` and the complete
   `--admit-new-rules-if-changed` list (paths and `:(glob)` patterns as they stand). Append just these options to the full `check`
   commands. Leave `edit` / `check --files` alone.

   | Rows present | `ratchet` (static)               | `ratchet-exec` (exec)            |
   | ------------ | -------------------------------- | -------------------------------- |
   | static only  | `--reviewed-upgrade static`      | —                                |
   | exec only    | —                                | `--reviewed-upgrade exec`        |
   | both         | `--reviewed-upgrade static+exec` | `--reviewed-upgrade exec+static` |

3. Add the literal `.aletha/ratchet-upgrade.json` to `protectedPaths` in the base
   `.aletha/policy.json`: `.aletha/ratchet/**` does **not** cover it. Keep every eligible
   config, manifest, lockfile and pin owner-protected, as well as policy, gate, workflow,
   install inputs and owner rules. With `codeOwner` and `agentPaths` configured, regenerate
   `aletha gate codeowners > .github/CODEOWNERS` and check
   `aletha gate codeowners --check .github/CODEOWNERS`. A policy match is not enforcement:
   verify effective ownership on the host, require owner approval on the latest diff,
   dismiss stale reviews and require up-to-date passing checks with no bypass.
4. The [generated PR workflow](gate-workflow.md) runs **static only**. If there are exec
   inputs, first require a separate unprivileged exec job on the same head and base, with
   no secrets or write token, on an isolated runner. Never move builds into the static
   judge or publisher. Run each job from its own trusted checkout of the default tip
   against a complete clean checkout of the PR head with the correct remote-tracking ref:

   ```sh
   # Static judge
   aletha gate run --root ../pr --phase static
   # Separate required job if exec inputs exist
   aletha gate run --root ../pr --phase exec
   ```

   The gate config comes from the caller, not `../pr`. Protect the tools it executes:
   even a static linter may load a PR config. Stop if review or either required job
   cannot be enforced. Local hooks do not close this gap.

### Prepare a candidate on unchanged sources

Start at synchronized default tip **S**, after setup. First resolve any old slack in a
separate green PR with the normal all-tool `ratchet update`; for a schema-1 baseline run
that command with `--measure`. Commit the lowered or migrated baseline, merge and fetch
again. S must have a regular schema-2 `.aletha/baseline.json` and no proposal.

Example: widen Ruff coverage (#904). Use full, non-shallow checkouts without external Git
filters and fresh directories outside the project. Run the following from the repository
root in a shell that stops on failure. Keep the candidate private for reproduction, not
a red PR to merge.

```sh
set -eu
base=refs/remotes/origin/main
git fetch origin
S=$(git rev-parse "$base")
scratch=$(mktemp -d)
scratch=$(cd "$scratch" && pwd -P)
git worktree add --detach "$scratch/old" "$S"
git worktree add --detach "$scratch/render" "$S"
git worktree add -b lint-candidate "$scratch/new" "$S"
config=.aletha/ratchet/ruff.toml
if (cd "$scratch/render" && aletha update --check) >"$scratch/status"; then
  cat "$scratch/status"
else
  test "$?" -eq 1
  cat "$scratch/status"
  grep -q '^update: behind:' "$scratch/status"
fi
```

`update --check` exits 1 when behind. Inspect its report; continue only for expected
template drift, never a failed read or refusal. In the disposable rendering only:

```sh
(cd "$scratch/render" && aletha update && git diff -- "$config")
# For a replaced template. If changed locally, reconcile the shown diff instead.
cp "$scratch/render/$config" "$scratch/new/$config"
git -C "$scratch/new" diff
git -C "$scratch/new" add -- "$config"
git -C "$scratch/new" commit -m 'Anchor Ruff output exclusions at the root'
git diff --binary "$S" lint-candidate >"$scratch/candidate.patch"
```

If `changed locally` was printed, `update` showed a diff rather than overwriting the
file: reconcile just those exclusion changes in the candidate before committing.
Check the new `exclude` no longer drops `dist` at every depth, and `extend-exclude` uses
`./build`, `./dist`, `./out`, etc. Keep `node_modules` excluded everywhere. Do **not**
bring over `.aletha/installed.json`, gate, workflow, hooks or other template changes.
Reconcile those separately with `aletha update --check` and `aletha update`, reviewing
the diffs and preserving the manual gate edits. If required checks demand incompatible
changes together, stop; don't relax them.

For a threshold or pin upgrade substitute only the corresponding existing files above.
In each root independently install its pinned environment, including transitive dependencies
and converters. Audit manifests and locks **before** installation. For example, use
`npm ci --ignore-scripts` with its lock, a fresh external Python venv per root with
`python -I -m pip install --only-binary :all: -r requirements.txt` for reviewed wheel
pins, and the locked Rust toolchain plus `cargo install --locked clippy-sarif@0.8.0`
for that converter. Record actual versions, command lines, targets, exits and reports.
Never share an install, reports or build output between runs.

### Fresh snapshots and proposal (#1057)

`aletha ratchet plan-upgrade` prints review data. It grants no allowance, changes no file or
index, runs no linter or repository code, installs nothing and never fetches. Neither a lockfile
diff nor running the old config with new binaries proves what changed. A regular new rule alone
still uses `--admit-new-rules` and the gate's conditional admission.

Use only existing regular files with unchanged modes: `eslint.config.ratchet.mjs`, root
`package.json`, a root JS package-manager lockfile or an exact preset config or pin
(`LINT_PRESET_ROWS`, including secondary steps). Every edit must be eligible in **each**
trusted row. The admission directory isn't a wildcard for arbitrary files.

Here is a mixed example with ESLint, pip Ruff, Aletha's own rules and locked Cargo.
Use the exact commands of your rows, including secondary analyzers and **every** report
of a multi-log step. Omit only tools you do not have. These functions are for isolated,
unprivileged reproduction and the local writer, not a combined CI job. Use a fresh
report directory every time; no missing, failed, stale, empty or partial substitute.

```sh
install_tools() {
  npm ci --ignore-scripts
  python -I -m venv "$1/venv"
  export PATH="$1/venv/bin:$1/bin:$PATH"
  python -I -m pip install --only-binary :all: -r requirements.txt
  cargo install --root "$1" --locked clippy-sarif@0.8.0
  export CARGO_TARGET_DIR="$1/target"
  node_modules/.bin/eslint --version
  python -I -m ruff --version
  cargo clippy --version
  clippy-sarif --version
}
reports() {
  d=$1
  mkdir "$d"
  node_modules/.bin/eslint --config eslint.config.ratchet.mjs --format json \
    --output-file "$d/eslint.json" . || [ "$?" -eq 1 ]
  test -s "$d/eslint.json"
  python -I -m ruff check --config .aletha/ratchet/ruff.toml --ignore-noqa \
    --output-format sarif --output-file "$d/ruff.sarif" --exit-zero .
  aletha rules --out "$d/aletha-rules.sarif"
  CLIPPY_CONF_DIR=.aletha/ratchet cargo clippy --locked --workspace --all-targets \
    --message-format=json -- --cap-lints warn --force-warn clippy::cognitive_complexity \
    --force-warn clippy::too_many_arguments --force-warn clippy::too_many_lines \
    --force-warn clippy::excessive_nesting >"$d/clippy.json"
  clippy-sarif --input "$d/clippy.json" --output "$d/clippy.sarif"
}
all_inputs() {
  aletha ratchet update "$@" --eslint-json "$d/eslint.json" \
    --sarif "$d/ruff.sarif" "$d/aletha-rules.sarif" "$d/clippy.sarif"
}

# In old's pinned environment
(
  cd "$scratch/old"
  install_tools "$scratch/old-tools"
  reports "$scratch/old-reports"
  all_inputs --init --baseline "$scratch/before.json"
)
# Switch to new's independent pinned environment
(
  cd "$scratch/new"
  install_tools "$scratch/new-tools"
  reports "$scratch/new-reports"
  aletha ratchet update --init --baseline "$scratch/static.json" \
    --eslint-json "$d/eslint.json" --sarif "$d/ruff.sarif" "$d/aletha-rules.sarif"
  aletha ratchet update --init --baseline "$scratch/exec.json" --sarif "$d/clippy.sarif"
)
```

Run with `set -e` as above, not as a pipeline or conditional that masks failures. Only
ESLint's findings exit 1 is acceptable here. For a pip-only project with Aletha rules,
use `--sarif "$d/ruff.sarif" "$d/aletha-rules.sarif"` for both the old and static
snapshots and the final writer, with no exec snapshot. For ESLint alone use only
`--eslint-json "$d/eslint.json"`. Build each snapshot where its reports were produced:
absolute report paths refer to that tree. Old counts and sorted measurements must match
S exactly, ignoring only historical `cleared`.

In the clean candidate root, with `refs/remotes/origin/main` still at S:

```sh
(
  cd "$scratch/new"
  test "$(git rev-parse "$base")" = "$S"
  aletha ratchet plan-upgrade --base refs/remotes/origin/main \
    --before "$scratch/before.json" --static "$scratch/static.json" \
    --exec "$scratch/exec.json" --reason "Lint tracked Python packages below src" \
    >"$scratch/proposal.json"
)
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

### PR 1: approval only

```sh
git worktree add -b approve-lint "$scratch/approval" "$S"
(
  cd "$scratch/approval"
  cp "$scratch/proposal.json" .aletha/ratchet-upgrade.json
  git add -- .aletha/ratchet-upgrade.json
  git commit -m 'Propose the pinned lint upgrade'
  git diff --name-status "$S" HEAD
)
```

Open the PR with just that addition. Attach the exact candidate patch, version and install
records, commands, complete before/after reports and snapshots for independent inspection,
not as tracked files. The owner checks the entire patch (especially manifest scripts,
lockfile changes and tool coverage), rebuilds both environments independently on S and
S plus the patch, and reruns the snapshots in a fresh scratch directory. From the
PR checkout, run the planner in the independently rebuilt candidate with the same
reason and compare the result **byte for byte** with the proposed blob:

```sh
(
  cd "$scratch/new"
  aletha ratchet plan-upgrade --base refs/remotes/origin/main \
    --before "$scratch/before.json" --static "$scratch/static.json" \
    --exec "$scratch/exec.json" --reason "Lint tracked Python packages below src" \
    >"$scratch/reproduced.json"
)
git show HEAD:.aletha/ratchet-upgrade.json >"$scratch/submitted.json"
cmp "$scratch/reproduced.json" "$scratch/submitted.json"
```

The proposal proves neither tool identity nor review. A clean tool, a missing tool and
a stale clean result can look identical. Require effective owner approval and green
checks on S before merging. The resulting default tip **A** must have S as first parent
and only this addition in its diff.

### PR 2: spend the approval and write the reviewed baseline (#1059)

Fetch A. Commit the exact candidate edits and deletion of the proposal **before**
writing. Leave `.aletha/baseline.json` at A until the writer replaces it. Use a fresh
install of the reviewed new pins and all reports together:

```sh
git fetch origin
A=$(git rev-parse "$base")
test "$(git rev-parse "$A^1")" = "$S"
git diff --name-status "$S" "$A"
git worktree add -b apply-lint "$scratch/apply" "$A"
(
  cd "$scratch/apply"
  git apply --index "$scratch/candidate.patch"
  git rm -- .aletha/ratchet-upgrade.json
  git commit -m 'Apply the reviewed lint inputs and remove approval'
  install_tools "$scratch/apply-tools"
  reports "$scratch/apply-reports"
  all_inputs --apply-upgrade refs/remotes/origin/main
  git add -- .aletha/baseline.json
  git commit -m 'Record the reviewed baseline'
  git diff --name-status "$A" HEAD
  git status --porcelain
)
```

Here `all_inputs` runs `aletha ratchet update --apply-upgrade refs/remotes/origin/main`
with ESLint JSON and **all** static and exec SARIF logs. Do not mix in unrelated edits.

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

### Verify both PRs and handle a moving base (#1058)

Require all checks and owner review again on PR 2 before merging. Run the read-only rows
from A against the **clean, committed** PR checkout, in the separate jobs above. Each
`--reviewed-upgrade` mode names the current phase first. `ratchet check` itself starts no
linter and reads only that phase's reports. Do not pass an alternate baseline, `--files`,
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

If `main` moves before approval, discard the plan and repeat from the new S. If it moves
after approval, **do not** rebase the consumption and reuse the document. To cancel,
start at the latest default tip and submit a green owner-reviewed PR with just
`git rm -- .aletha/ratchet-upgrade.json` and `git commit -m 'Cancel lint upgrade'`.
This works even for a stale document. After that merge fetch the new base and redo both
runs, the proposal and both reviews. Never edit `from` or copy a spent approval back.

### What the offline consumer tests cover

`packages/cli/src/init/ratchet-upgrade.test.ts` uses separate Git checkouts and the
product `aletha gate run --root` with `--only ratchet` or `--only ratchet,ratchet-exec`
and an explicit phase to isolate the rows under test. These are **not** reduced CI
requirements. The CLI and ESLint plugin run from source (manifests `0.1.0`, #1059 at
`ab9759301d90d6f975d44dc8f61ffc5453ac9e03`, not a claim about a published release).
The live ESLint run uses the workspace lock (10.15.0 here); `aletha rules` uses the
installed ast-grep 0.51.3. The tests replay the following real reports offline, not
the corresponding installations, compilations or host approvals:

- Ruff 0.17.6 before and after #904 on identical `probe.py` and `package.py` copies:
  tracked `src/build/package.py` gains one `ruff/too-many-arguments`; `build/lib/package.py`
  stays out. `probe-grown.py` is a different program and is not an upgrade input.
- With a fixed PLR0913 config and unchanged module and notebook, only `requirements.txt`
  changes, Ruff 0.5.7 to 0.6.0. The notebook starts contributing `ruff/PLR0913`.
  [Recording commands and log treatment](../../fixtures/sarif/ruff/upgrade/README.md).
- The mixed project also replays `fixtures/sarif/clippy/base.sarif` (Clippy 0.1.96,
  Rust 1.96.1, clippy-sarif 0.8.0, `probe.rs` as `src/lib.rs`; generation in
  `packages/cli/src/init/lint-presets.test.ts`). The exec marker observes the replay
  step, not a live Rust build. Each phase must supply fresh reports even when the
  other phase passed.
