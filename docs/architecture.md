# Architecture

How Trellis is built, and how this repo builds it. Requirement IDs (V-1, G-2, …) refer to the table
in `docs/prd.md`.

## Principles as architecture

1. **Deterministic CLI, judgment in skills.** Trellis has no model of its own. Everything checkable
   (schema, lint, drift, ratchet, gate, metrics) is CLI code. Everything that needs judgment (repo
   interview, forming correction classes, slicing tickets) is a skill that the user's harness runs;
   the CLI validates its result.
2. **Repo files are the contracts.** `.trellis/policy.json`, `.trellis/corrections.jsonl`,
   `.trellis/evidence/<issue>/evidence.json`, `.trellis/baseline.json`, the feature map under
   `.agents/skills/verify-<app>/features/`, and the rule table in `AGENTS.md`.
3. **The gate bootstraps like a compiler.** Stage 0 is dependency-free Node scripts under `tools/`
   (protected). Stage 1 is the product CLI bundled into one file, `tools/vendor/trellis.mjs`, and
   the ESLint plugin bundled into `tools/vendor/eslint-plugin.mjs`, updated only by a human-merged
   promote PR. The gate never runs from the working-tree code it checks.
4. **One command everywhere.** `pnpm gate` runs every check in pre-push and locally; the stop
   hooks run the same checks through the product runner over `.trellis/gate.json`, one row per
   check. CI runs the same checks split by phase, so the required job `gate` executes no PR code
   beyond protected config; `gate-exec`, also required, runs the PR's tests and proofs without a
   token (see "Gate architecture").
5. **Three packages in the MVP**, more only with a second consumer: `@trellis/core` (pure, depends
   only on `zod`), `@trellis/cli` (IO and commands, one folder `src/<module>/` per module),
   `@trellis/eslint-plugin` (presets). All are `private: true`. Development runs directly from the
   `.ts` sources through Node type stripping (`erasableSyntaxOnly`, `.ts` import paths); there is no
   build step.
6. **Separate agent identity.** Agents act as the GitHub App `trellis-ai-workflow-agent[bot]`
   (`identity.agent: "app"`, #130): the App authors the commits, pushes, opens the PRs and arms
   auto-merge; it has no Administration permission and is never a bypass actor. The owner
   approves code-owned PRs as code owner and merges them, or merges his own protected PRs through
   the pull-request-only admin bypass ("Code-owner enforcement" below). The `main` ruleset
   enforces it: one approval and the code owner's review (#129), so a protected PR cannot merge
   on the App's word. The CI job `protected-paths` (runs on `pull_request_target` with
   base-branch code) turns red and labels such a PR, approves as `github-actions[bot]` only PRs
   that need no human, and withdraws that approval otherwise; `tools/ticket.mjs ship` never
   enables auto-merge for such a PR; harness hooks forbid `gh pr merge` (advisory). What this does
   not cover yet is under "Still exposed" and "Rollback" below.
7. **Auto-merge from day 1** for PRs without protected paths. This is an owner decision that departs
   from PRD principle 3 and is recorded as an override in `.trellis/policy.json`. Safeguards: the
   required checks `gate`, `gate-exec` (CI re-runs every evidence command) and `workflow-lint`
   with "branch up to date", the expected ruleset that `ship` checks before arming (see "Gate
   architecture", "Ruleset drift"), a WIP limit of 5 tickets in progress (`wip.maxInProgress`; what
   it does not cover is under "Worktrees", "Parallel work"), unresolved review threads block the
   merge, and a red main line opens a `main-red` issue that is worked before anything else.

## Module map

| PRD module | Code                                                                                                                                                                            | MVP (stages 0–2)                                                                                                                                 | Later               |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------- |
| Verify     | `cli/src/verify`, `cli/src/map`, `cli/src/evidence`, skill `create-verification-skill` (template shipped by `init`)                                                             | V-1…V-5: skill generator = skill + CLI validation; drivers wrap Playwright CLI and CDP behind `trellis drive`; map lint + drift; evidence bundle | V-6, V-7            |
| Guardrails | `@trellis/eslint-plugin` (rules + presets `react`, `electron`, `node`, `test`), `cli/src/ratchet`, depcruise presets                                                            | G-1, G-2 (thresholds and the `node` preset from the judge's plugin bundle in `eslint.config.ratchet.js` via `gate:ratchet`), G-5 (preset `test`) | G-3, G-4            |
| Loop       | `cli/src/correct`, skill `correct`                                                                                                                                              | L-1, L-2                                                                                                                                         | L-3, L-4            |
| Gates      | `cli/src/gate`, `cli/src/hook` (adapters: Claude Code, Cursor, Codex, omp), GitHub Action publishing check runs `trellis/guardrails`, `trellis/evidence`, `trellis/feature-map` | H-1, H-2, H-3                                                                                                                                    | GitHub App          |
| Cockpit    | `cli/src/level`, `cli/src/metrics` (CSV)                                                                                                                                        | K-1, K-2 via CLI                                                                                                                                 | web app (K-3, K-4)  |
| Factory    | –                                                                                                                                                                               | –                                                                                                                                                | GitHub App: F-1…F-4 |

Code paths are relative to `packages/`.

dependency-cruiser presets are pure data in `core`, so a consumer's config and later `cli`'s
`init` reach them, and `core` does not depend on dependency-cruiser (it declares the rule shape it
returns). The first is `electronBoundaries` (G-1, feature map `depcruise-electron-preset`): rules
for Electron's process boundaries, each citing Electron's documentation and naming its fix, over
the consumer's layout (`main`, `preload` and `renderer` required, `shared` optional; no default).
A consumer adds two things to its `.dependency-cruiser.cjs`, the `require` and one spread entry in
`forbidden`, once `@trellis/core` ships as a built package (Node.js loads its ES module with
`require`); in this repo the fixture configs under `fixtures/depcruise-electron/` import its
sources by relative path instead:

```js
const { electronBoundaries } = require("@trellis/core");

module.exports = {
  forbidden: [
    ...electronBoundaries({
      main: "^src/main/",
      preload: "^src/preload/",
      renderer: "^src/renderer/",
    }),
  ],
};
```

## Packages and dependency rules

```text
@trellis/core  <-  @trellis/cli
@trellis/core  <-  @trellis/eslint-plugin
```

- `core` is pure: no Node builtins, no npm dependency except `zod`, no imports from sibling
  packages. Schemas and logic live here; IO lives in the calling package.
- Packages import each other only through their entry, `packages/<name>/src/index.ts`.
- Inside `cli`, a module is reachable from other modules only through `src/<module>/index.ts`.
- Network code lives only in `cli/src/github`: the GitHub client and its token lookup, which every
  command that talks to GitHub reaches through that module's entry, passing in Node's `fetch`.
- `eslint-plugin` runs inside ESLint, wherever ESLint runs, and reaches the gate only as a bundle
  of `pnpm promote` (#170): its source (tests excepted) imports only its own non-test `src` files,
  its `package.json`, `core` through its entry, and `eslint` with `import type`; no Node builtin,
  no npm package, no test or other file. dependency-cruiser treats `import { type X }` and
  `export { type X } from` as type-only although they load `eslint` at run time, so a plugin test
  holds the sources to `import type`.
- `tools/` never imports from `packages/`; Stage 1 reaches the gate as the promoted bundle.
- No circular dependencies.

The rules live in `.dependency-cruiser.cjs` and run as `gate:boundaries`. Every new package or
module boundary comes with its rule in the same PR.

| Rule                     | Forbids                                                                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `no-circular`            | any dependency cycle                                                                                                                                    |
| `core-is-pure`           | `packages/core/src` importing Node builtins                                                                                                             |
| `core-only-zod`          | `packages/core/src` (tests excepted) importing any npm package other than `zod`                                                                         |
| `core-tests-only-vitest` | `packages/core/src/**/*.test.ts` importing npm packages other than `zod`, `vitest`                                                                      |
| `core-no-siblings`       | `packages/core/` importing other packages                                                                                                               |
| `eslint-plugin-pure`     | `packages/eslint-plugin/src` (tests excepted) importing anything but its non-test `src` files, `package.json`, the `core` entry, and `eslint` type-only |
| `package-entry-only`     | importing another package's files other than its `src/index.ts`                                                                                         |
| `cli-module-entry`       | `packages/cli/src` importing another module's files other than its `index.ts`                                                                           |
| `tools-standalone`       | `tools/` importing from `packages/`                                                                                                                     |

## Repo contracts

Each contract file has one owning module and one zod schema in `core`. Until the owning module is
promoted, a Stage 0 script under `tools/` validates the file.

| File                                                | Owning module                  | Schema                               | Stage 0 check                                                                   |
| --------------------------------------------------- | ------------------------------ | ------------------------------------ | ------------------------------------------------------------------------------- |
| `.trellis/policy.json`                              | Gates (`cli/src/gate`)         | `core/src/policy.ts`                 | `tools/lib/policy.mjs`                                                          |
| `.trellis/gate.json`                                | Gates (`cli/src/gate`)         | `core/src/gate-config.ts`            | `tools/gate/gate-json.test.mjs` holds it to `CHECKS`; read by no gate yet (#25) |
| `.trellis/corrections.jsonl`                        | Loop (`cli/src/correct`)       | `core/src/correction.ts`             | `gate:corrections`                                                              |
| `.trellis/proposals/<class>.json`                   | Loop (`cli/src/correct`)       | `core/src/correction-proposal.ts`    | none (`trellis correct propose`; outside `agentPaths`)                          |
| `.trellis/evidence/<issue>/evidence.json`           | Verify (`cli/src/evidence`)    | `core/src/evidence.ts`               | `gate:evidence`                                                                 |
| `.trellis/evidence/<issue>/review.json`             | Gates (`cli/src/gate`)         | `core/src/review.ts`                 | `gate:review` (`tools/review.mjs`)                                              |
| `.trellis/baseline.json`                            | Guardrails (`cli/src/ratchet`) | `core/src/baseline.ts`               | Stage 1: `gate:ratchet`                                                         |
| `.agents/skills/verify-<app>/features/*.md`         | Verify (`cli/src/map`)         | `core/src/feature-map.ts`            | Stage 1: `gate:feature-map`, `gate:map-drift`                                   |
| Rule table in `AGENTS.md`                           | Loop (`cli/src/correct`)       | `core/src/agents-md.ts`              | `gate:agents-md`                                                                |
| `.github/ruleset-main.json`                         | Gates (`cli/src/gate`)         | none yet (Stage 0 only)              | `tools/lib/ruleset.mjs`                                                         |
| `.github/repo-settings.json`                        | Gates (`cli/src/gate`)         | none yet (Stage 0 only)              | `tools/setup/github.mjs`                                                        |
| `.trellis/.cache/metrics/github.json` (git-ignored) | Cockpit (`cli/src/metrics`)    | `core/src/github-snapshot.ts`        | none (written by `trellis metrics fetch`)                                       |
| `.trellis/.cache/corrections/github.json`           | Loop (`cli/src/correct`)       | `core/src/correction-github.ts`      | none (git-ignored; by `correct fetch`)                                          |
| `.github/CODEOWNERS`                                | Gates (`cli/src/gate`)         | rendered by `core/src/codeowners.ts` | `gate:codeowners`                                                               |

JSON contracts carry a `schema` version; a breaking change raises it.

**Review records.** `core/src/review.ts` (`parseReviewRecord(input, issue)`, #293) holds the
structure rules of Stage 0's `validateReview`: the same keys, verdicts, severities and resolution
forms, a blocker or major finding needs a resolution, `changes-requested` needs findings, and an
unknown key is an error in both. Whether `changedHash` matches the branch's change is IO and stays
with Stage 0, which the gate check `review` and `ship` still run. `fixtures/review/cases.json`
drives both validators in `cli/src/correct/review-cases.test.ts`, which asserts the same named
keys on every case and that both accept every `review.json` in this repository; a change to
either side (#186, #249) changes the cases with it. Today `trellis correct collect` is the only
product reader.

**Evidence artifacts.** A run's optional `artifacts[]` in `evidence.json` (`kind`: `screenshot`,
`video` or `trace`, and a repo-relative `path`; `chapter` is reserved and stays unset) is filled
only by `trellis evidence artifacts <P-id>` (V-5, #239), from the `artifact: <kind> <path>` lines
of that run's transcript; `evidence run` registers nothing and a new `run` of the same id drops the
list. Both writers keep the key: Stage 0's reader ignores it and `rerun` of either writer carries
the stored run over. The paths point into git-ignored files inside the repository (by default
`.trellis/.cache/drive/<session>/` of `trellis drive web`; the command does not check the
ignore rules), never into `.trellis/evidence/`, whose folder allowlist holds no media: no binary
is committed, and the proof writes the files again at the same paths on every re-run, including
`gate-exec`'s, which is why auto-numbered names are refused. At registration each path
is a regular file of at most 25 MiB (`ARTIFACT_MAX_BYTES`) with the kind's extension (`.png`,
`.webm`, `.zip`); a video has a valid chapter file `<stem>.chapters.json` beside it that names
it. `trellis evidence page` (#240) reads the list and checks every one of these guarantees again
(plus each kind's first bytes and 50 MiB of raw bytes per page), because it runs later and possibly
on another machine: a reader of `artifacts[]` must expect a missing file until the proof has run
in its checkout. The page is one self-contained HTML file under
`.trellis/.cache/evidence/<N>/evidence-<N>.html` with the media as `data:` URIs, no script and a
CSP that allows nothing else; it is never committed.

**Merging the correction queue.** Parallel PRs append to the end of `.trellis/corrections.jsonl`,
so without help every pair of them conflicted (#58, #67, #69). `.gitattributes` marks the file
`merge=union`: a local merge or rebase (such as the `git merge origin/main` that `ship` runs when
`main` moved) keeps the lines of both sides instead of stopping on a conflict. Git reads the
attribute from the checked-out side, so only branches that already contain it benefit; a branch
opened before it reached `main` conflicts once more. A union merge takes both sides' lines of a
conflicting hunk in no guaranteed order and can repeat a line that both sides added.
`gate:corrections` and the product parser (`core/src/correction.ts`, same rule and message, pinned
by `fixtures/corrections/cases.json`) therefore reject a line identical to an earlier one
(`duplicate of line <n>; delete one of them`), and still reject a line a merge broke or glued to
its neighbour (invalid JSON). They cannot see two versions of one entry: when one side changes a
line (for example sets its `rule`, as the `correct` skill does) and the other side changes the
lines next to it, which includes appending after the last line, union keeps the old and the new
version; a deleted line comes back the same way. Nor do they see the same `source` with different
text. After a merge that touched existing lines, check the queue by eye. Line order carries no
meaning.

GitHub's own merges (the mergeability check, "Update branch", the squash merge) do not honour
`merge=union` according to every source found; this is unverified in this repo. GitHub documents
no support. GitHub Support wrote in 2017 that GitHub does not consider user-defined
`.gitattributes`
([keep-a-changelog#56](https://github.com/olivierlacan/keep-a-changelog/issues/56#issuecomment-350291283));
the feature request ([community#9288](https://github.com/orgs/community/discussions/9288)) is open
since 2021; a measurement in September 2026
([pgcolumnar#1116](https://github.com/commandprompt/pgcolumnar/issues/1116)) shows a PR turning
`CONFLICTING` on GitHub while the same local merge used the union driver. GitHub merges with
merge-ort and no worktree
([GitHub blog](https://github.blog/engineering/infrastructure/scaling-merge-ort-across-github/)),
and without a worktree git reads `.gitattributes` from a tree only when `attr.tree` or
`--attr-source` names one ([git-config](https://git-scm.com/docs/git-config#Documentation/git-config.txt-attrtree);
[Git 2.46](https://github.com/git/git/blob/master/Documentation/RelNotes/2.46.0.adoc) reverted
reading them from `HEAD` in a bare repository by default); whether GitHub sets one is
undocumented. So the first pair of correction-appending PRs that both branch off a `main` with the
attribute should show: the second PR turns `DIRTY` ("This branch has conflicts") once the first
merges, a waiting `ship` stops with `main moved`, and the next `ship` merges `origin/main` locally
through the union driver without a conflict. The gain is the manual resolution, not the extra
`ship` and CI run. If that PR stays mergeable on GitHub instead, GitHub honours the attribute:
correct this paragraph.

## Correction loop

The loop (PRD L-1, L-2) turns signals into enforced structure in four steps, all on the one queue
`.trellis/corrections.jsonl` with its one dedupe rule (an exact `source`):

1. **Signal.** `trellis correct collect --since <date>` reads `main` for revert commits and added
   workaround comments (#10), and for the review records each commit added (#293): every
   `blocker` or `major` finding of a `.trellis/evidence/<N>/review.json`, whatever its resolution,
   is one entry dated with that commit's committer date, `source`
   `<blob URL of the record at that commit>#finding-<i>` (`<sha>:<path>#finding-<i>` without a
   GitHub `origin`), note `review finding: <severity>, <fixed|ticket|wontfix> on #<N> at <file>[:<line>]: <summary>`
   on one line, clipped and cut like a workaround remark. The record is read at the commit that
   added it and never again, so a later edit of the record adds nothing; a record that does not
   parse with `core/src/review.ts` is skipped with a `skipped <path> at <sha7>: <problem>` line.
   `minor` and `nit` findings are left out. The workaround-comment scan skips `.trellis/evidence/`,
   whose transcripts and review summaries quote code. GitHub signals exist only in the API:
   `trellis correct fetch` copies them into a snapshot first (see "GitHub review signals" below),
   and `collect --github <snapshot>` (#298) reads them from it offline (see "Collecting the
   snapshot" below). A human or agent records a correction directly with `trellis correct add`.
2. **`unclassified` entry.** Every collected signal enters the queue with the class
   `unclassified` (#289). The class says nothing about where it came from: the note starts with
   the kind (`revert: `, `workaround comment: `, `review finding: `, and from a snapshot
   `closed agent PR: `, `changes requested: `, `review comment: `; the prefixes are
   `SIGNAL_PREFIXES` in `core/src/correction-collect.ts` and `GITHUB_SIGNAL_PREFIXES` in
   `core/src/correction-github.ts`). No key is added, so `gate:corrections` and the product
   parser accept the lines unchanged.
3. **Class.** The `correct` skill or a human triages each `unclassified` line
   (`.agents/skills/correct/references/triage.md`): an existing class for the same kind of
   mistake, a new kebab-case class, or `dismissed` (not a correction). The line stays in the queue
   either way, so the next `collect` skips its `source` and a dismissed signal stays dismissed.
4. **Proposal.** `trellis correct report` prints `<class> <count>` for every class with at least
   two distinct occurrences and no `rule`, then `triage: <n> entries are unclassified; …` while
   any wait. The `correct` skill forms the class, chooses the level and writes the check into a
   proposal file (`.agents/skills/correct/references/proposals.md`);
   `trellis correct propose <file>` validates it (L-2, #299) and proves the check: it fails at the
   cited past mistake and passes on the working tree (#301). A valid proposal becomes a correction
   ticket.

Two classes are reserved (`UNCLASSIFIED` and `DISMISSED` in `core/src/correction.ts`):
`unclassified` (waiting for triage) and `dismissed` (judged not a correction). `report` never
lists either, however many entries they have; `correct add` accepts both. Entries `collect` wrote
before #289 carry the signal kind as their class (`revert`, `workaround-comment`) and a note
without prefix; they stay as written, `collect` still skips their `source`, and triage treats them
like `unclassified` lines.

**Occurrences.** A class needs two occurrences, not two entries: two signals about one incident
count once. `occurrenceOf(source)` (`core/src/correction.ts`) maps a source to the incident it
names, from its text alone: a GitHub issue or pull request URL with any path or fragment after the
number (a review comment `#discussion_r…`, a requested change `#pullrequestreview-…`) is
`<owner>/<repo>#<n>`; a review record finding (`…/.trellis/evidence/<N>/review.json#finding-<i>`,
blob URL or `<sha>:` form) is its ticket `<owner>/<repo>#<N>` (`#<N>` without GitHub); a commit or
blob URL, a bare SHA or `<sha>:<path>:<line>` is the commit `<owner>/<repo>@<sha>` (`@<sha>`); any
other source is itself. A SHA has 40 or 64 hex digits; owner, repository and SHA compare
case-insensitively. Dates, notes and classes play no part: #167 and #200 failed on the same day
and are two occurrences, while a review comment and a requested change of one pull request are
one. `distinctOccurrences` is the one count: `report` (`unenforcedClasses`) and `propose` both use
it, so `report` never lists a class whose full source list `propose` would refuse as too few. The
key cannot tell a pull request from the issue it fixes or from its merge commit: those stay two.

**Proposal file.** `.trellis/proposals/<class>.json`, schema 1 (`parseCorrectionProposal` in
`core/src/correction-proposal.ts`, strict at every level, errors name the key path): `class`
(kebab-case, not a reserved class), `level` (`architecture`, `type`, `lint`, `ci`, `test`; no
`doc`, since prose cannot fail at a commit and a class only prose can address stays in the
queue), `sources` (queue entry `source` values), `failsAt` (`commit`, a full SHA, and `source`,
the occurrence it belongs to), `check` (`command`, `files` the check needs on top of the old
commit, `setup` or null) and `rule` (what the entries' `rule` becomes once the check ships).
`trellis correct propose <file> [--file <queue>]` refuses, naming every problem: a source that is
not the `source` of an entry of the class; an entry of the class with a `rule` other than null or
the proposal's; fewer than two distinct occurrences among the sources; `failsAt.source` outside
the sources; `failsAt.commit` not a commit here (an annotated tag included), `HEAD` itself, or not
an ancestor of `HEAD`; a `check.files` path that is absolute, leaves the repository, has a `.git`
segment (any case), is reached through a symlink or in another case than on disk, repeats an
earlier path, is not a regular file in the working tree, or is ignored by git (the PR would not
ship it). `--no-run` stops there and prints `check not run (--no-run)`. The folder is outside
`agentPaths` in `.trellis/policy.json`, so the PR that adds a proposal waits for the owner: that
merge is the tech lead's acceptance of the class (PRD J3 step 5). No proposal is checked in yet;
`fixtures/corrections/proposals/` holds the worked example `test-timeout-under-load` (#167 and
#200, failing at `e9d98eb`, PR #202, before the fix `e5c5d8c`), the misfiled #210
(`misfiled-flake.json`, refused at `5cae8c7`, where the mistake was a late signal handler, #215)
and the static refusals.

**Proving the check** (#301; `cli/src/correct/propose-*.ts`). A valid file's check runs twice, in
copies under one `trellis-propose-*` temp directory, never in the repository: no worktree,
checkout, stash or index change, so the working tree, the index and `.git` stay as they were.
`fails-at/` holds the files of `failsAt.commit` from `git archive` (its `export-ignore` and
`export-subst` attributes apply) with exactly the `check.files` copied over them from the working
tree, since the check did not exist then; a check file whose place there is a directory or lies
under a symlink or file refuses before anything runs. `working-tree/` holds what
`git ls-files --cached --others --exclude-standard` names, so uncommitted and untracked work is
proven before it is committed and ignored files stay out. Neither copy holds `.git` or
`node_modules` (class `temp-copy-writes-real-install`): dependencies come from `check.setup`, in
this repo `pnpm install --frozen-lockfile --offline --ignore-scripts`, about a second per copy
with a warm store; offline, it fails when the store lacks a package. In each copy `setup` (when set) and
the check run with `/bin/sh -c` in their own process group, stdin `/dev/null`, each with
`--timeout` seconds (default 600, at most a day) on the gate runner's mechanism: an
`AbortSignal.timeout`, no timer of its own (#282), the group killed with SIGKILL at the budget,
after the shell exits, and beyond 64 MiB of output. The environment passes only `PATH`, `HOME`,
`USER`, `LOGNAME`, `SHELL`, `TMPDIR`, `TZ`, `TERM`, `LANG`, `CI`, `PNPM_HOME`, `COREPACK_HOME`,
`LC_*` and `XDG_*_HOME`, plus `NO_COLOR=1` and `FORCE_COLOR=0`: no `GITHUB_TOKEN`, `GH_TOKEN`,
`TRELLIS_*` (the App), `GIT_*` (a hook's `GIT_DIR` would reach the repository) or
`npm_config_*`; `PATH` loses its absolute entries inside the repository (under pnpm the
repository's `node_modules/.bin` comes first). No network or file-system policy is promised: the
check is the proposer's code and runs with the user's rights, and the owner's merge of the
correction PR is its review (#19). The verdict: valid only when the check exits non-zero at the
commit and 0 on the working tree. A check that passes at the commit, fails on the working tree,
cannot start (exit 126 or 127), is killed by a signal (also a command the shell waited for: exit
128 + a signal's number), times out, or whose setup fails is refused, since none of these is a
failure the check found; the refusal shows the last 40 lines of that run's output (the copy's
path as `<copy>`, the temp directory as `<copy>/..`) and a `fix:` line; no output line holds a
temp path or a duration. The runner mirrors `gate/run-exec.ts` instead of sharing it (#301 could
not change the gate module); #332 moves both onto one. `--transcripts <dir>`
writes each side's full output to `fails-at.txt` and `working-tree.txt` (an earlier run's are
removed first); nothing else is written, the queue never. The
SIGINT, SIGTERM and SIGHUP handlers are installed before the temp directory exists (class
`signal-handler-installed-late`, #215): they kill the running group, remove the copies and
raise the signal again; every other way out removes the copies too.

### GitHub review signals

`trellis correct fetch [--repo <owner/name>] --since <YYYY-MM-DD> [--out <file>] [--api-url <url>]`
(#295; core: `packages/core/src/correction-github.ts`, the schema, and `correction-github-api.ts`,
the queries and the mapping of API responses, both pure; HTTP: the client in
`packages/cli/src/github/`) copies pull requests with their reviews and review threads into its
own snapshot, by default `.trellis/.cache/corrections/github.json` at the repository root, which
git ignores. It is not part of the metrics snapshot: it holds pull requests in every state, is
refreshed when the loop runs rather than daily, and its schema changes with L-1 and the model
variant (#230) without touching K-2's contract. `collect --github` (#298) reads it offline.

- **Boundary**: the one of `metrics fetch` ("GitHub snapshot" under Metrics): the token from
  `GITHUB_TOKEN`, else `GH_TOKEN`, only to the origin of `--api-url`, same-origin redirects only,
  never retried on a rate limit, printed as `***` when an error echoes it. Access: pull requests
  and contents, read (`permissions: { contents: read, pull-requests: read }`).
- **Calls**: GraphQL only. `pullRequests` in every state by update time, newest first, 50 a page
  with each pull request's first 100 reviews and review threads (a thread by its first comment),
  until a page's last pull request was updated before `--since`; a kept pull request with more
  gets its further pages of 100 by its own cursor (`pullRequest(number:)`). This repository on
  2026-11-23, since 2026-11-17: 2 calls. No body, title or other text is requested.
- **Snapshot**, schema 1, validated on read by `parseCorrectionSnapshot` (strict, key paths):

      { schema: 1, repo, since, fetchedAt,
        pulls: [{ number, url, headRefName, state: "open"|"closed"|"merged", createdAt, closedAt, mergedAt,
                  reviews: [{ url, state, submittedAt, author }],
                  threads: [{ url, createdAt, path, line, author }] }] }

  `pulls` holds every pull request updated from `since` 00:00Z to `fetchedAt`, sorted by number,
  each with all its submitted reviews (`APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`, `DISMISSED`;
  a pending one is left out) and review threads (one started in a pending review is left out),
  sorted by time, then URL. `author` is a kind,
  never a login: `unknown` (a deleted account), `bot` (`__typename` `Bot`, or a login ending in
  `[bot]`), `pr-author` (the pull request's author), else `human`. Logins are read only to decide
  the kind. An agent pull request is one whose `headRefName` starts with the policy's
  `branchPrefix`; the snapshot does not decide that.

- **Rate limit**: the command stops at once and exits 1. After whole pages every pull request
  updated after the day of the last one read is complete, so those days are written with that
  later `since` (replacing an existing snapshot, as metrics fetch does) and the message names the
  range still missing; otherwise nothing is written. Every write goes to a temp file first, then
  is renamed, so a reader never sees a half-written file.

### Collecting the snapshot

`trellis correct collect --since <date> --github <snapshot>` (#298; core:
`snapshotCorrections` in `packages/core/src/correction-github.ts`; CLI:
`packages/cli/src/correct/github.ts`) reads the snapshot and the policy before git history:
a missing, non-JSON or invalid snapshot (each key path named), one of another repository than
the `origin` remote (case-insensitive; without a GitHub `origin` it is taken and its line says
`not compared`), a `--since` before the snapshot's `since` (it holds nothing older) and a
missing or invalid `.trellis/policy.json` each exit 1 and write nothing. Agent pull requests are
those whose `headRefName` starts with `branchPrefix`; others (a human's own work, `smoke/` probes)
give nothing. Per agent pull request, in number order, each signal dated on or after `--since`
by the UTC date of its own instant becomes one `unclassified` entry:

| Signal                                                | `source`                                             | note                                                         |
| ----------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------ |
| review with state `CHANGES_REQUESTED`, author `human` | the review URL (`…/pull/<n>#pullrequestreview-<id>`) | `changes requested: on agent PR #<n>`                        |
| review thread whose first comment's author is `human` | that comment's URL (`…/pull/<n>#discussion_r<id>`)   | `review comment: on agent PR #<n> at <path>[:<line>]`        |
| pull request with state `closed` (without a merge)    | the pull request URL                                 | `closed agent PR: #<n> (<headRefName>) closed without merge` |

Authors `bot`, `pr-author` and `unknown`, other review states (approvals, plain comments,
dismissed requests), conversation comments, replies and merged or open pull requests themselves
give nothing; whether a thread is resolved or outdated is not in the snapshot, so every human
thread start counts. The links do not change when a thread gains replies or the snapshot is
fetched again, so idempotence stays the exact `source`. The GitHub entries follow the git ones
and the queue is written once, through a temp file renamed over it. Output starts with
`github snapshot: <repo> from <since>, fetched <fetchedAt>`, and the summary line adds
`<c> closed agent PR, <q> changes requested, <m> review comment`; without `--github` the output
is as before.

## Ticket tracker

The ticket tools (`tools/ticket.mjs`: `new`, `next`, `start`, `ship`, `block`, `migrate-labels`)
keep a ticket's Status, Priority and Size in a tracker that `tracker.adapter` in
`.trellis/policy.json` names (#127, owner decision D1 on #29). Both validators accept exactly
`github-labels` (also when the key is absent) and `github-project`, and require `board.owner` and
`board.number` only for `github-project`.

- **Interface.** `trackerFor(policy)` in `tools/ticket/tracker/index.mjs` returns the adapter;
  its registry there is the only code that knows the adapters, and nothing outside that folder
  imports one. An adapter has `name`, `repo`, `where`, `settleMs` and `fields()` (Status, Priority,
  Size names in board order), `option(field, name)` (an unknown name refuses with
  `unknown <field> "<name>"; existing: …`), `rank(field, name)` (unset last), `items()` (tracked
  issues of `board.repo` with `ref`, `number`, `title`, `state`, `status`, `priority`, `size`),
  `item(number)`, `add(issue)`, `set(ref, option)`, `ensureStatus(number, url, option)` (re-read,
  write only when different) and `addCommand(issue)`. A further adapter (Linear, Jira, a hosted
  hub) is a file in that folder, an entry in the registry, and its name in both validators;
  `tools/ticket/tracker/contract.test.mjs` runs the same scenarios against every adapter.
- **`github-project`** (`github-project.mjs`): a GitHub Project's single-select fields, read over
  GraphQL (one point per 100 items) and written with `gh project item-add`/`item-edit`, always as
  the ambient login. An App cannot use a user-owned Project: GitHub's REST endpoints for items of
  a user-owned project do not accept App installation or user tokens or fine-grained tokens
  ([GitHub: project items](https://docs.github.com/en/rest/projects/items)), Apps get only an
  organization "Projects" permission
  ([GitHub: App permissions](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps)),
  and a user-owned project with private-repository items needs a classic token with `project` and
  `repo` ([gh-aw: projects](https://github.github.com/gh-aw/reference/auth-projects/)). It suits
  organization-owned Projects and the owner's token; a failed query's hint names
  `tracker.adapter`.
- **`github-labels`** (`github-labels.mjs`): labels on the issues of `board.repo`, written as the
  identity of the ticket tools (the App under `identity.agent: "app"`; Issues: Read and write).
  Status `status:backlog`, `status:ready`, `status:in-progress`, `status:in-review`; `Done` is a
  closed issue, whatever its labels; an open issue without a `status:` label is `Backlog`; writing
  `Done` closes an open issue and removes its `status:` labels; a close that fails is decided by
  one more read of the issue (#268): closed (GitHub closed it for the merged PR meanwhile) counts
  as done and `ship` prints one line saying so before `merged:`, still open refuses. Priority
  `priority:p0`…`p2` (rank P0 < P1 < P2 < unset), Size `size:xs`…`size:xl`. Names compare
  case-insensitively, as GitHub's do; none collides with the other labels (`needs-grooming`,
  `needs-human`, `tracker` for parent tickets, `main-red`, `protected-paths`, `correction`, the
  module labels). An unknown name is refused before any GitHub call. A label the repository lacks
  is created on its first write (`gh label list` once per writing process, then
  `gh label create --force` with a fixed colour and description).
- **One label per dimension.** A write adds the new label
  (`POST /repos/{owner}/{repo}/issues/{n}/labels`), then removes each other label of the dimension
  (`DELETE …/labels/{name}`; GitHub's `Label does not exist` counts as removed). One
  `PUT …/labels` replacing the set would need a read first and silently drop a label someone added
  meanwhile (CI's `main-red`, a human's `needs-human`). A crash between the calls leaves two
  `status:` labels: `items()` and `item()` refuse while any open issue has two labels of a
  dimension or an unknown `status:`, `priority:` or `size:` label, naming the issue and the
  `gh issue edit … --remove-label` command, so `next`, `start` (and its WIP count) and `new` stop
  instead of counting wrong. Between the calls of a healthy write the issue shows the same pair, so
  when every problem a read finds is two names of the model in one dimension, `items()` (the whole
  list) and `item()` read again up to 3 times, 3 s apart, and refuse only when a pair is still
  there (`seen on 4 reads over 9 s`); any other problem refuses at the first read (#314).
  `ensureStatus` repairs the issue it writes without reading through `items()` or `item()`, so
  `ship` and `block` finish their own ticket's interrupted change when run again; for an
  interrupted `start` or `new`, the stale label is removed by hand, because the labels alone do
  not show which of the two was added last.
- **Process state, not a security boundary.** Anyone with Issues write access, the App included,
  can set these labels, as anyone with Project access can move a card. Nothing that decides a merge
  reads them (`protected-paths`, the ruleset and `CODEOWNERS` do). `trustedMainRed` keeps counting a
  `main-red` label only on an issue the Actions bot filed.
- **Ticket `## Scope`** (#158). Every non-blank line of a ticket's `## Scope` is a bullet
  `` - `<glob>` `` with an optional note after whitespace; only the first code span of a line is
  the glob, and a note starting with `shared:` marks an append-only seam (a registration line, a
  lowered baseline) that another ticket may touch too. A glob is repo-relative with the policy's
  subset (`*` and `?` within a segment, `**` as a whole segment; `UNSUPPORTED_GLOB` in
  `tools/lib/glob.mjs` is the one definition of what both reject) and has no whitespace, leading
  `/`, empty segment, or `.` or `..` segment. At least one bullet is required; a bare `none` is
  refused, since every ticket ships a PR that changes files (`.trellis/evidence/<N>/**` is
  implicit). Protected paths may be listed; the lint says nothing about them. `parseScope` in
  `tools/ticket/scope.mjs` reads it, `lintTicketBody` reports each bad line, and the lint runs
  where it always did: `new --status Ready`, `lint <N>` and `start`. `ship` and `coverage` never
  lint the body. CI's `main-red` issue (`.github/workflows/gate.yml`) lists `` - `**` ``, so it
  stays startable.
  - **Transition.** Tickets filed before the grammar keep their prose Scope: an issue created
    before the committer date of the commit on `refs/remotes/origin/main` that added
    `tools/ticket/scope.mjs` (`addedAt` in `tools/lib/git.mjs`) passes with a Scope that does not
    parse, and `lint <N>` and `start` print a line
    `#<N>: notice: "## Scope" predates the Scope grammar (…); accepted as written. …` that names
    the first problem and the `gh issue edit` command. With no such commit on that ref (before the
    merge, or no `origin/main`) or no creation time, every issue counts as older, so the queue
    never waits for a rewrite; a stale `origin/main` (the main checkout's `start` lints before its
    `git fetch`) errs the same way, and `start --worktree` prints the notice twice, once per
    checkout. A ticket file of `new --status Ready` has no issue yet and always meets the grammar.
    Legacy Scopes are rewritten when groomed or started; nothing converts them in bulk.
  - **A promise, not an enforcement.** The parsed Scope is what the ticket says its PR will
    change, read by tools that plan work (`next` and `start` keep tickets with overlapping Scope
    apart, see "Worktrees", "Parallel work").
    Nothing compares a PR's changed files with it, and the merge path is decided by the diff
    (`protected-paths`, `agentPaths`), never by the Scope. #196 would make `ship` report changed
    files outside the Scope.
- **Migration.** `node tools/ticket.mjs migrate-labels [--from <export.json>] [--apply]` reads the
  Project through `github-project` (or a saved `gh project item-list --format json` export) and
  the open issues' labels, and plans the labels: one line per issue to change
  (`#12: status Ready → status:ready; priority P0 → priority:p0; remove status:backlog`), counts of
  up-to-date, skipped (closed, `Done`, another repository) and unmappable issues with their
  reasons (an open issue that is `Done` on the board, a name outside the label model), open issues
  the board does not hold (they read as `Backlog`), then `dry run: <n> issues, nothing written`.
  `--from` alone makes no GitHub call. `--apply` writes through `github-labels`, changes only what
  differs, never closes or reopens an issue, and exits 1 while unmappable issues remain.
- **API cost**, gh calls per command (`n` open issues, `b` board items, 100 per GraphQL page):

  | Command | `github-project`                                                                  | `github-labels`                                                         |
  | ------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
  | `next`  | `main-red` list 1, items ⌈b/100⌉, fields 1, then 1 issue view per Ready candidate | `main-red` list 1, open issues ⌈n/100⌉, then the same candidate loop    |
  | `start` | items ⌈b/100⌉, fields 1, `item-edit` 1                                            | open issues ⌈n/100⌉, label list 1, POST 1, DELETE per stale label       |
  | `new`   | fields 1, `item-add` 1, `item-edit` per field, 3 s wait, item lookup 1            | issue view 1, label list 1, POST per field, DELETE per stale, re-read 1 |
  | `ship`  | fields 1, item lookup 1 (+ `item-edit`) per status check                          | issue view 1 per status check, label list 1, POST/DELETE or close       |
  | `block` | fields 1, item lookup 1 (+ `item-edit`)                                           | issue view 1, label list 1, POST 1, DELETE per stale label              |

  Neither `next` nor the WIP check makes a call per issue, and neither adapter uses
  `gh project item-list`, which the board code dropped for its cost against the rate limit.

## Gate architecture

- **Stage 0.** `tools/` holds dependency-free ESM scripts (Node builtins only). `tools/gate/run.mjs`
  owns the ordered `CHECKS` registry: `format`, `lint`, `typecheck`, `test`, `boundaries`,
  `repo-files`, `secrets`, `actions-pinned`, `codeowners`, `skills`, `agents-md`, `corrections`, `feature-map`,
  `map-drift`, `ratchet`, `evidence`, `review`. Every check runs; each failure prints its tool
  output and a `fix:` line.
- **Phases.** Every check declares `phase: "static"` (reads the judged tree as data; the only code
  of it that may load is protected config) or `"exec"` (runs the tree's code). Today `test` is the
  only `exec` check; a new check that executes repo code other than protected config is `exec`.
  `--phase static|exec` selects a phase and intersects with `--only` (an empty selection is
  rejected). `--root <dir>` judges another tree: every check, tool binary
  (`<dir>/node_modules/.bin`), config path and git command uses `<dir>` instead of the checkout the
  script lives in. The one thing taken from the script's own checkout is judge code: its Stage 0
  scripts and its Stage 1 bundle. The product config (`.trellis/gate.json`, `trellis gate run`)
  carries the same split: a `run` check may set `"phase": "static"` or `"exec"`, and one without
  `phase` counts as `exec`, so a check nobody classified never runs in a static (judging) job;
  built-ins (`use`) are static. `trellis gate run --phase static|exec` selects like Stage 0 (an
  empty selection is refused, with or without `--only`); without it every check runs, as in the
  stop hook. Feature map `gate-run`; this repo's stop hooks run it without `--phase` (#246),
  `pnpm gate`, pre-push and CI switch in #247.
- **The product runner judging another tree.** `trellis gate run --root <dir>` splits judge and
  judged tree as Stage 0's `--root` does, with one difference in what counts as judge: the gate
  config. Stage 0's check list is code in its own checkout; the product's is `.trellis/gate.json`,
  so `--config` resolves against the caller's working directory (the judge's checkout, `base/` in
  CI) and is never read from `<dir>`: a PR that adds or weakens its own `.trellis/gate.json`
  changes nothing about the checks that judge it. Everything judged comes from `<dir>`: each
  check's working directory, the repository `--changed` lists and resolves `--base` in, and so the
  maps and history the built-ins (`trellis/map-lint`, `trellis/map-drift`) read; the built-ins
  still run with the CLI that runs the gate. `--only`, `--phase` and the budget select from the
  caller's config. Every check gets `TRELLIS_GATE_ROOT` (the judged tree) and `TRELLIS_GATE_JUDGE`
  (the caller's directory) as absolute paths, set over inherited values, so a check can run judge
  code against the judged tree (`node "$TRELLIS_GATE_JUDGE/tools/…" --root "$TRELLIS_GATE_ROOT"`);
  without `--root` both are the working directory. A `<dir>` that is not a directory is refused
  before anything runs. `gate run` and `trellis hook stop` read the config through one function
  (`readGateConfig`), so they cannot disagree about where it comes from; the hook passes no root.
  Unlike Stage 0, whose judge is the script's own checkout and which therefore runs from the
  workspace (`node base/tools/gate/run.mjs --root pr`), the product's judge is its working
  directory: a judging job runs it from the judge's checkout (`working-directory: base`, then
  `node tools/vendor/trellis.mjs gate run --phase static --root ../pr`). Run from the workspace,
  it finds no `.trellis/gate.json`, and with `--config base/.trellis/gate.json` the checks'
  `TRELLIS_GATE_JUDGE` would be the workspace, not `base/`. Feature map `gate-run`; CI switches to
  it in #247.
- **Self-hosting (#25).** This repo moves its own gate from Stage 0 to the product runner in
  steps, and every step keeps the rule that the judging job never runs the judged tree's code.
  `.trellis/gate.json` (#245) is the product config that mirrors Stage 0: one `run` row per entry
  of `CHECKS`, same id, order and phase, whose command only names the check
  (`node tools/gate/run.mjs --only <id>`) and whose `fix` is Stage 0's, so nothing about a check's
  behaviour lives in two places; `budgetSeconds` 150 is the limit Stage 0's stop hook gave the
  whole gate, and `stop.next` is that hook's next step with `{issue}`. A red row's report shows
  Stage 0's own report as its output, then the row's `fix:` line, which the 40-line cap cannot
  hide. One visible difference: a check Stage 0 skips (`typecheck` without packages, `evidence`
  off a ticket branch) exits 0, so the product lists it as `✔`; the verdict is the same.
  `tools/gate/gate-json.test.mjs` holds the file to `CHECKS`: a check without its row, a row
  without its check, another order, phase, command or fix is red, and so is a budget or next step
  other than Stage 0's stop hook's (pinned in the test as they were before #246), so a gate run
  over the file cannot lose a check `pnpm gate` has or run it in the other phase; a new Stage 0
  check brings its row in the same PR. The test cannot load the product's schema (`tools/` never
  imports `packages/`); the parity proofs of #245 show the source CLI accepts the file, and a
  refused file is a red gate. The vendored bundle reads it since #287. The order:
  1. Done in #246: the stop hooks run `trellis hook stop` over it. `tools/hooks/stop.mjs`, the
     entry both harnesses run (`hook:stop` in the rule table of `AGENTS.md`), keeps no gate logic:
     it runs `node tools/vendor/trellis.mjs hook stop --harness omp` with its own checkout's top
     level as working directory and the harness's stdin unchanged, and prints the verdict in the
     calling harness's format. It always asks in omp's format, which prints a verdict for allow
     too (`{"block":false}`), so a bundle that exits 0 without judging is not read as Claude Code's
     silent allow. When the bundle gives no verdict (missing, a non-zero exit, more than 170 s, no
     verdict on stdout) it holds a fresh stop with the cause and the fix and lets a continuation
     go, so a broken bundle never traps a session; a usage error exits 2 at a fresh stop, which
     both harnesses hold. The omp extension sends
     `session_id` and holds a fresh stop the same way when the launcher gives no verdict; it keeps
     omp's advisory `{ continue: true, additionalContext }` return, so omp's cap of 8 is a second
     end to a loop next to the product's loop guard (feature map `hook-stop`). Since the promote of
     #378 the bundle's loop guard (#361) gives a red ticket branch `stop.rounds` blocks in a row
     (unset here: 3): the first two end with `stop.next`, the third is the hand-over round, which
     ends with `stop.handoff` (unset here until #379: the product's default, "Round 3 and the
     gate is still red: stop fixing. Hand over to a human: …"), and the stop after it goes
     through, whether the report repeats or changes. Before, a repeated report was let through
     silently at the third stop and a changing one was blocked up to 8 times. The hooks are an
     advisory local layer that runs from the working tree, as Stage 0's did; what they load of it
     (launcher, bundle, config, the Stage 0 scripts the rows name) is protected, and they never
     run the working tree's `packages/` source.
  2. `pnpm gate`, pre-push and CI run the bundle's `gate run` (#247). In the judging job bundle
     and config come from `base/` (`--phase static --root ../pr`), and the rows switch to judge
     code, `node "$TRELLIS_GATE_JUDGE/tools/gate/run.mjs" --root "$TRELLIS_GATE_ROOT" --only <id>`:
     a row that runs `tools/` from its working directory would run the PR's copy there.
  3. Row by row, Stage 0 checks are replaced by product checks or standalone repo scripts, each
     swap owner-merged (#248, #249); `tools/gate/run.mjs` goes when no row names it.
- **Explicit config paths.** Gate tools never search for their own config: `run.mjs` passes
  `--config` to ESLint, Prettier (plus `--ignore-path .prettierignore --no-editorconfig`) and
  Vitest, `--config` to dependency-cruiser and `-p` to `tsc`. A config a tool discovers on its own
  (a nested `eslint.config.js`, a `.prettierrc` in a package) is outside `protectedPaths` and could
  switch a check off from an unprotected file. `gate:repo-files` rejects a `CLAUDE.md`, which
  Claude Code reads instead of `AGENTS.md`, paths that differ only by case, and tracked
  `node_modules` paths, from which Node would load packages into the gate's tools.
- **Rule-table enforcers (`gate:agents-md`).** Each row of the rule table in `AGENTS.md` names at
  least one enforcer token, and each must resolve: `gate:<id>` to a `CHECKS` id, `ci:<job>` to a
  job of `.github/workflows/*.yml`, any other token to an existing repo path, and `hook:<name>` to a
  hook that is really wired (#107): `tools/hooks/<name>.mjs` exists; `.claude/settings.json` parses,
  does not set `"disableAllHooks": true`, and has an entry `hooks.<Event>[].hooks[]` with
  `"type": "command"` that runs it (a simple command without redirection, pipe, list, substitution,
  `${…}` expansion or unclosed quote; `node` as the program and the script as the very next word,
  optionally after `$CLAUDE_PROJECT_DIR/`); and `.omp/hooks/pre/trellis.ts` names it in a string
  literal outside comments (an import specifier or a spawned path ending in
  `/tools/hooks/<name>.mjs`). A mention
  in a comment, another JSON key or an argument of another hook's command does not count; each
  unwired harness file is its own error line with the token, the file and the entry to add. The
  omp file is TypeScript and `tools/` has no parser, so a small lexer
  (`tools/gate/checks/agents-md-hooks.mjs`) strips comments and reads string literals. It cannot
  see whether a `pi.on(…)` handler reaches the literal (a path kept only in an unused type or a log
  message counts), and a quote or `//` inside a regular expression literal can mislead it. For
  Claude Code it does not judge the event an entry sits under, its `matcher` (one that matches no
  tool counts), or whether the arguments after the script are the ones the script needs. This repo
  ships no Cursor or Codex hook file, so neither is checked.
- **Security checks: gate check or CI job.** A check belongs in the gate when it can hold in every
  session: offline, deterministic, dependency-free, fast (the stop hook and pre-push run the whole
  gate locally, possibly offline, within the PRD's 2-minute budget). It then runs in the required
  job `gate` too and needs no check context of its own. A check that needs the network or non-Node
  tooling is a CI job instead: `workflow-lint` in `.github/workflows/gate.yml`, `audit` in
  `.github/workflows/audit.yml`.
  - `gate:secrets` (phase `static`) scans every file git would commit from the judged tree
    (`git ls-files -co --exclude-standard`; tracked files even when ignored), evidence transcripts
    included, for GitHub (including the `ghs_<app id>_<JWT>` installation tokens GitHub issues
    since 2026-04, also as the Actions `GITHUB_TOKEN`), AWS, Slack and npm tokens and private-key
    headers. Bytes are read as latin1, so a NUL or invalid UTF-8 next to a token cannot hide it,
    and text with NUL bytes is scanned again without them (UTF-16); symlinks are skipped. A file
    name that is not valid UTF-8, a listed file it cannot read, and an empty file list are red. A
    finding shows file, line, family and the family's prefix (`ghp_…`), never the secret. There is
    no allowlist: tests and proofs build secret-shaped strings at run time. It scans the tree, not
    history: a secret committed and removed in an earlier commit is not found and must be revoked.
  - `gate:actions-pinned` (phase `static`) requires every `uses:` line in
    `.github/workflows/*.yml|yaml` and in committed `action.yml|yaml` files to name
    `<owner>/<repo>[/<path>]@<40-hex commit sha>` with the tag in a trailing `# <tag>` comment;
    local `./` actions and `docker://…@sha256:` digests pass. It reads lines, not YAML, so it
    accepts a positive grammar and reports every other line: outside block scalars (`run: |`,
    read as text) a line is blank, a comment, a column-0 document marker, a bare `-`,
    `<plain key>: <value>` or `- <value>` (after any `- ` prefixes), and a value is a block scalar
    header, a single-quoted scalar, a double-quoted scalar without backslash escapes, a one-line
    flow sequence of words or quoted scalars, or a plain scalar that starts with no YAML indicator
    and holds no `: ` or ` #`. A line indented under a scalar value (which YAML folds into that
    value) and a block scalar line indented less than the scalar's first line are findings too.
    Separators are ASCII spaces; before a comment (` #`) only printable ASCII is allowed; NUL,
    U+FFFD, a lone CR, U+0085, U+2028, U+2029 and a BOM after the start are refused anywhere,
    since YAML parsers disagree on them. Each finding names the construct and how to rewrite it.
  - Job `workflow-lint` runs zizmor (version and wheel hash pinned in the workflow; Python with
    `-I`, so no file of the PR checkout is importable) on the PR head's `.github/` with `--offline`
    (no token, no API lookups) and `--no-config` (a PR could add a config file). Exceptions are
    inline `# zizmor: ignore[<rule>]` comments with a reason, in the protected workflow files; the
    one today allows `pull_request_target` in `protected-paths.yml`. Offline, its online audits
    (`impostor-commit`, `ref-confusion`, `known-vulnerable-actions`) do not run.
  - Job `audit` (`.github/workflows/audit.yml`, #357) runs `pnpm audit --audit-level high` on the
    lockfile (no install, no token). An advisory that does not apply is ignored in the protected
    `pnpm-workspace.yaml` (`auditConfig.ignoreGhsas`, with its reason in a comment; none today),
    never on the command line, so a local `pnpm audit --audit-level high` gives the same verdict.
    The root lockfile only: each reference fixture's lockfile has its own advisory
    `audit (<name>)` job in `fixtures.yml`, outside `main-red` (see "Reference fixtures"). It runs
    on a pull request that changes `pnpm-lock.yaml`, `package.json`, a `packages/*/package.json`,
    `pnpm-workspace.yaml`, `.npmrc` or `audit.yml` (a `paths` filter, hence its own workflow file:
    `gate.yml` must run for every PR), once a day on `main` (`cron: "7 5 * * *"`; the advisory
    database changes without a push) and by hand (`gh workflow run audit --ref main`). Before #357
    it ran in every `gate.yml` run, 137 billed minutes on 2026-11-23 for a lockfile no PR of that
    day changed. It fails closed and tells a finding from no report, as the fixture audits do: red
    with pnpm's severity counts after its `Severity:` line, red and "no finding" when pnpm exits
    non-zero without one (registry or audit endpoint unreachable), red on exit 0 without a summary
    line. A red run on `main` (the daily one, or one dispatched on `main`) files a `main-red` issue
    through the workflow's own `main-red` job, so a new advisory is worked before anything else
    without anyone opening the Actions tab. An issue rather than a failed run's notification:
    GitHub notifies of a failed scheduled run only the user who created the workflow or last
    changed its cron line
    ([notifications for workflow runs](https://docs.github.com/en/actions/concepts/workflows-and-actions/notifications-for-workflow-runs)),
    here an agent's bot commit, not the owner.
  - Both jobs assert their tool's result line (fail closed). A red `workflow-lint` in a run
    dispatched on `main` and a red `audit` of `main` open a `main-red` issue.
  - **Required checks.** The ruleset on `main` requires `gate`, `gate-exec` and `workflow-lint`,
    each bound to the GitHub Actions app (`integration_id` 15368). `workflow-lint`'s verdict is a
    function of the PR's protected `.github/` files and the pinned zizmor alone, so it costs only
    PyPI availability and stops a human from merging a red workflow change. `audit` stays
    advisory: its verdict changes with the advisory database rather than the PR, a registry
    outage would block every merge, and a path-filtered workflow never reports on most PRs, which
    a required check must ("If a workflow is skipped due to path filtering … checks associated
    with that workflow will remain in a 'Pending' state",
    [workflow syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax)).
    Every change that can alter its verdict (`pnpm-lock.yaml`, `package.json`,
    `pnpm-workspace.yaml`, `.npmrc`) is protected and waits for a human merge, who sees a red
    `audit`; an advisory published later turns the next daily `audit` of `main` red. The three
    required jobs run on every pull request: none has an `if:` that can be false there, since a
    job skipped by its `if:` reports "Success" and does not block a merge even as a required check
    ([Using conditions to control job execution](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-jobs-with-conditions)).
    `tools/ci/workflows.test.mjs` holds that, and the per-event table below. Any change to the
    required checks also changes `.github/ruleset-main.json` (see "Ruleset drift" below).
    From 2026-11-23 until 2026-12-01 Actions runs none of them and the owner merges every PR
    through the admin bypass after a local stand-in for them (override in `overrides` of
    `.trellis/policy.json`; "This repo vs. the product", "Actions out of minutes").
  - **Which event runs which job (#357).** The test evaluates every `if:` and `needs:` of the
    workflows as GitHub does (`tools/ci/workflow-sim.mjs`, `workflow-expr.mjs`,
    `workflow-yaml.mjs`; no YAML dependency, the `actions-pinned` grammar keeps the files simple):

    | `gate.yml` run          | `gate` | `gate-exec` | `workflow-lint` | `main-red`             |
    | ----------------------- | ------ | ----------- | --------------- | ---------------------- |
    | pull request            | runs   | runs        | runs            | never                  |
    | push to `main`          | runs   | skipped     | skipped         | when `gate` fails      |
    | dispatch on `main`      | runs   | runs        | runs            | when any of them fails |
    | dispatch on another ref | runs   | runs        | runs            | never                  |

    A push to `main` runs only the static `gate`: the ruleset requires a branch that is up to date
    with `main` and merges by squash, so the merge commit's tree is the PR head's, which
    `gate-exec` and `workflow-lint` tested minutes before. `gate` stays, judged by the pushed
    commit's own `tools/`, to notice a `main` that is red for a reason outside any PR (a judge
    that changed on the default branch); `main-red` needs all three jobs, and a skipped one is no
    failure (`failure()` is true when "any ancestor job fails",
    [expressions](https://docs.github.com/en/actions/reference/workflows-and-actions/expressions)).
    **What that gives up:** a flaky or runner-dependent failure of the tests or proofs on `main`
    after a merge is no longer seen there, only in the next PR's run; and a merge through the
    admin bypass (not up to date, or with failed checks) is not tested on `main` at all. After
    such a merge the owner runs the full set on `main` by hand: `gh workflow run gate --ref main`
    (`workflow_dispatch`; a red run opens a `main-red` issue). A dispatched run has no pull
    request: `gate` judges the ref with its own `tools/` and skips the coverage step;
    `gate-exec` checks out the branch by name (`github.ref`), so `rerun --check` re-runs the proofs
    of a ticket branch and re-runs nothing on any other. Pushes and dispatched runs are
    separate concurrency groups (`gate-<event>-<ref>`), so a merge does not cancel the owner's run.
    Measured on 2026-11-23 (138 `gate.yml` runs, each job's duration rounded up to whole minutes
    as GitHub bills it): a successful push run took 8.3 billed minutes on average (`gate-exec`
    4.8, `gate` 1.5, `audit` 1, `workflow-lint` 1) and now takes `gate`'s 1.5; a pull-request run
    10.0, now 9.0 without `audit`. At that day's volume (96 pull-request runs, 84 of them
    successful and 95 with an `audit` job, and 42 pushes) that is 382 of the workflow's 1,254
    billed minutes a day (push runs: `gate-exec` 203, `audit` 42, `workflow-lint` 42; PR runs:
    `audit` 95), less about 5 for the daily audits. **Dependency cache.** `gate-exec`'s
    `setup-node` cache (`cache: pnpm`, keyed by the lockfile's hash and restored by that exact key
    only) was saved on `main` by every push run, where every PR could restore it; now no run on
    `main` saves it after a lockfile change (a dispatched one does), so each PR's first `gate-exec`
    run installs without it and saves its own entry of about 39 MB. That costs no billed minute:
    on 2026-11-23 the install took 4 s without a cache (`gate`'s `Install pr/`) and 3 to 4 s plus
    4 s of restoring with it (`gate-exec`), so no job refreshes it.
- **Stage 1.** `pnpm promote` (`tools/promote.mjs`) bundles `packages/cli` (entry `src/bin.ts`;
  `@trellis/core`, `commander` and `zod` inlined; the version from `packages/cli/package.json`
  through a JSON import) into one ESM file, `tools/vendor/trellis.mjs`, that loads only Node
  builtins. The bundler is rolldown, a root devDependency pinned to the exact version vite already
  pulls in (so the lockfile gains no package and no install script), run through its binary with
  every option on the command line: no bundler config file is read, and the tsconfig is named
  (`packages/cli/tsconfig.json`, which extends `tsconfig.base.json`; both protected) instead of
  discovered. Gate checks backed by the product call only the bundle of the checkout that holds the
  running `tools/gate/run.mjs`: never the `packages/` sources of the tree under test, never the
  judged tree's bundle; the runner is `tools/lib/bundle.mjs`. Today these are `feature-map`
  (`trellis map lint`) and `map-drift` (`trellis map drift --base refs/remotes/origin/main`), in
  `tools/gate/checks/feature-map.mjs`, and `ratchet` (below). The first two are phase `static`:
  the only code that runs is the judge's bundle and `git`, with the judged tree as working
  directory, reading its map files and history as data; they need nothing from its
  `node_modules`. A check passes only on exit 0 with the bundle's result line naming at least one
  map file (`map lint ok: <n> file(s)`, `map drift ok: <n> map file(s), …`).
  - In CI they run in the job `gate`, inside
    `node base/tools/gate/run.mjs --phase static --root pr`: the bundle from `base/tools/vendor/`
    (the default branch's tip), working directory `pr/`. `gate-exec` does not run them.
  - `map drift` needs history and a base ref: `pr/` is checked out with `fetch-depth: 0`, which
    also creates `refs/remotes/origin/main` at the default branch's tip. The drift is
    `git diff refs/remotes/origin/main...HEAD`: from the merge base, so a PR behind `main` is not
    blamed for `main`'s changes, and spelled as a full ref, so a tag named `origin/main` cannot
    stand in for the branch. A missing base ref is red, never a skip. Locally the base is
    `origin/main` as of the last `git fetch`; committed changes count, uncommitted ones do not.
  - `ratchet` (`tools/gate/checks/ratchet.mjs`, PRD G-2) holds size and complexity thresholds and
    the `node` preset of `@trellis/eslint-plugin` (G-1; see "The `node` preset" below).
    The judged tree's ESLint (from its `node_modules`, like `lint`) runs with the protected
    threshold config `eslint.config.ratchet.js` over every JS and TS extension under `packages/`
    and `tools/` (vitest's test files and `tools/vendor/` excluded; `complexity` 10, `max-depth` 3,
    `max-params` 4, `max-lines-per-function` 60 and `max-lines` 400, blank lines and comments not
    counted; `noInlineConfig`, so an `eslint-disable` comment becomes a message without a rule id,
    which the ratchet refuses). The judge's bundle then runs
    `trellis ratchet check --eslint-json <temp file> --base refs/remotes/origin/main` in the
    judged tree: each count of violations per file and rule may not exceed
    `.trellis/baseline.json`, and that baseline may not exceed the one at
    `refs/remotes/origin/main` (`compareCounts`), so a branch can neither add a violation to a
    file nor raise its own baseline. A count below the baseline is red too, until the baseline is
    lowered with `node tools/gate/checks/ratchet.mjs update` (same ESLint call, bundle's
    `ratchet update`): otherwise a fix would leave room for the next violation. Phase `static`:
    the only code of the judged tree it loads is the protected config, the baseline is data.
    Green only on exit 0 with `ratchet ok:` (without counts below the baseline) followed by
    `ratchet base ok:` or `ratchet base: no baseline at`.
    - **Limits.** The counts do not measure size: a function or file already over a threshold
      can grow further while its count stays the same (#116). Code outside `packages/` and
      `tools/` (skill helpers under `.agents/skills/`, fixtures, root config files) is not
      judged, nor is a file without a JS or TS extension (Node can import one; under the
      protected `tools/` it waits for a human merge anyway). Untracked or ignored files under
      `packages/` and `tools/` are judged locally (ESLint walks the directories): delete build
      output such as a `dist/` there before running the gate. The config does not ignore
      `dist/`, since a force-added one would then escape the check.
    - The baseline stays unprotected, so lowering it is routine. Raising it is an owner decision,
      made in a human-merged change to `eslint.config.ratchet.js` (for example a file-scoped
      override, or a newly enabled rule whose existing violations are admitted), not in the
      baseline.
    - **The `node` preset (#171).** The config spreads `configs.node` of the plugin into the same
      files as the thresholds, with `trellis/no-imperative-timers` on and
      `"trellis/no-comments": "off"` on its own line, the default until the owner decides (#16)
      whether to require comment-free code here (on #171's tree it would admit 2,086 counts in 126
      files), a one-line change when it comes. The plugin comes from `TRELLIS_ESLINT_PLUGIN`, which
      `ratchet.mjs` sets to the judging checkout's `tools/vendor/eslint-plugin.mjs` (in CI `base/`,
      the default branch's tip; a missing one is red naming `pnpm promote`); a plain
      `pnpm exec eslint --config eslint.config.ratchet.js` by hand falls back to the config's own
      checkout's bundle. Never `packages/eslint-plugin/src`: a rule changed there reaches this
      repo's ratchet only through a promote PR. A new timer is red with the rule's message and
      its fix text under the count.
    - **Admitting a new rule.** `ratchet.mjs` passes `--admit-new-rules` to
      `ratchet check --base` and to `ratchet update` exactly when `eslint.config.ratchet.js` in
      the judged tree (working tree included) differs from the one at its merge base with
      `refs/remotes/origin/main`, which only a protected, human-merged change can do. On such a
      branch `update` writes the counts of rules no baseline has seen
      (`admitted: <rule> <n> count(s) in <m> file(s)`) and refuses with `no new rule` when there
      is none, so there the baseline is lowered only once the config change is on `main`; the
      check accepts the `ratchet base: new rule … admitted` lines between `ratchet ok:` and
      `ratchet base ok:`. Limits: a rule is known only through a count or `cleared`, so an
      enabled rule without any violation (`trellis/no-imperative-timers` since #282) stays new,
      and the next config change would admit violations of it that arrive with that change.
      And the judge is `main`'s `ratchet.mjs`: the PR that first enables a rule with existing
      violations is judged by code that may not admit yet. #171's own `gate` run admitted
      nothing, which is why #282 removed the two timers first (#283 tracks the general case).
    - A branch behind `main` whose baseline is above `main`'s for entries it did not touch (`main`
      lowered them) is red until it merges `origin/main`, as `ship` does first. A judged tree
      without the baseline is red; when `origin/main` has one the output says to merge it (a
      branch from before the baseline). A base without the file passes with `no baseline at`:
      that is the PR that introduces it (#54), on which `main`'s judge does not run the check.
  - **Plugin bundle (#170).** The same `pnpm promote` bundles `packages/eslint-plugin` (entry
    `src/index.ts`, tsconfig `packages/eslint-plugin/tsconfig.json`; its `package.json` inlined
    through the JSON import) into `tools/vendor/eslint-plugin.mjs` (`PLUGIN_BUNDLE` in
    `tools/promote.mjs`), which loads no module at all: the plugin imports `eslint` only with
    `import type`. Why a bundle: the gate's ESLint runs (`lint`, `ratchet`) are phase `static`, and
    a static check may load the judge's code and the judged tree's protected config, never the
    judged tree's `packages/` (an agent path, so code no human reviewed). A gate config therefore
    imports the bundle under the protected `tools/`, never `packages/eslint-plugin/src`. It is
    plain `.mjs`, which ESLint 10 loads as a flat-config plugin on Node 24 without type stripping;
    the feature map `eslint-plugin-bundle` drives it and compares its exports and its messages with
    the sources' on every fixture of every preset the sources' `configs` name
    (`fixtures/eslint-plugin/<preset>/`, today `node/`, `react/`, `electron/` and `test/`, each
    with that preset's config; a preset without fixtures fails the drive).
    `eslint.config.ratchet.js` loads it through `TRELLIS_ESLINT_PLUGIN` (#171, above) and applies
    only the `node` preset's rules; `eslint.config.js` (`lint`) does not load the plugin.
- **Promote.** The bundles live under the protected `tools/`, so a promote PR always waits for a
  human merge. An agent can change the product, but not the gate that judges its own PR. By design
  the bundles on `main` can lag the sources: a change to `packages/` without a promote leaves the
  gate on the promoted version, and no check forces a CLI or plugin change to re-promote;
  `pnpm promote --check` names each bundle that lags. A fix to a command or rule the gate uses
  takes effect when its promote PR merges. `pnpm promote` always writes both bundles, so a promote
  for one brings every change to the other since the last promote too; the promote PR's summary
  names those changes and the tickets they come from.
- **Reproducible bundle.** Same sources and lockfile give the same bytes, on macOS and Linux and
  wherever `node_modules` lives: rolldown's `// <path>` module comments are repo-relative, and a
  store path reached through a linked `node_modules` (a scratch copy) is written as
  `node_modules/.pnpm/…`, as in a regular install. `pnpm promote --check` builds both bundles into
  a temp directory, writes nothing, and exits 1 naming each committed bundle that differs from its
  build, with both sizes and sha256 sums. `promote` builds both before it writes either, and fails,
  naming the bundle, on any rolldown warning (rolldown keeps an unresolved
  import as an external and exits 0), on a module comment that still leaves the repo, and on
  anything in the output that loads a module other than a Node builtin (`import … from`, `import()`,
  `require()`, `createRequire`). A reviewer of a promote PR reads the source diff since the last
  promote (`git log -1 --format=%h origin/main -- tools/vendor/` names it; then
  `git diff <that>..HEAD -- packages pnpm-lock.yaml '*tsconfig*.json'`), not the bundle text,
  and confirms that the bundle is that source's build: `pnpm promote --check` on the PR head after
  `pnpm install --frozen-lockfile --ignore-scripts` (no lifecycle scripts from unprotected
  `packages/*/package.json`, as in CI), or the PR's re-run of that proof in `gate-exec`, which
  counts only while the PR leaves `tools/promote.mjs` unchanged, since `gate-exec` runs PR code.
  The module comments map every hunk of the bundle to a source file.
- **One command.** `pnpm gate` (`node tools/gate/run.mjs`) without flags runs every check of both
  phases. It runs that way in `.githooks/pre-push` and locally. The Claude Code and omp stop hooks
  run the same checks of both phases through the product (#246): `tools/hooks/stop.mjs` launches
  `node tools/vendor/trellis.mjs hook stop`, which runs `gate run --changed` over
  `.trellis/gate.json` (no row sets `files`, so every row runs; each row is
  `node tools/gate/run.mjs --only <id>`) one check after another within the config's
  `budgetSeconds` of 150; a spent budget shows the checks that ran, the one that timed out and
  the ones not run. CI splits it into two jobs of `.github/workflows/gate.yml`:
  - **`gate`**, a required status check on `main`, checks out the PR head into `pr/` and the
    default branch's current tip (`tools/`, `.nvmrc` and `.trellis/policy.json`, sparse) into
    `base/`. Not `pull_request.base.sha`, which stays at the commit the PR was opened or last
    pushed against, and not the PR's target branch, which any pushed branch can be. It runs
    `node base/tools/gate/run.mjs --phase static --only repo-files --root pr` before anything is
    installed, installs `pr/` with `--frozen-lockfile --ignore-scripts` and without a dependency
    cache (a cache entry from a PR-scope run is restored first and is PR-controlled), then runs
    `node base/tools/gate/run.mjs --phase static --root pr` and
    `node base/tools/ticket.mjs coverage --root pr` (read-only token; the issue's repo comes from
    the base's policy). It executes the base's Stage 0 code (dependency-free, so `base/` needs no
    install), the tool packages from `pr/node_modules` (pinned by the protected `pnpm-lock.yaml`
    and root `package.json`, so they differ from `main` only in a human-merged PR; the
    `repo-files` step keeps committed `node_modules` entries out, since dependency-cruiser loads
    its optional transpilers from there at startup), pnpm in the version the protected root
    `package.json` names, and the PR's protected config that loads code: `eslint.config.js`,
    `eslint.config.ratchet.js` and `.dependency-cruiser.cjs`. `tsc --noEmit`, Prettier,
    dependency-cruiser and the Stage 0 checks otherwise only read PR files. The workflow also runs
    on `edited`, so a PR retargeted to `main` is judged again instead of keeping a verdict from a
    run against another base branch.
  - **`gate-exec`** checks out the PR head, installs it the same way (with the dependency cache),
    runs `pnpm gate --phase exec --durations` and `node tools/evidence.mjs rerun --check`, on pull
    requests and dispatched runs only (#357: not on a push to `main`, see "Which event runs which
    job" above).
    No step gets a token. It is a required check, next to `gate` and `workflow-lint`. Between the
    exec gate and the evidence re-run,
    `pnpm exec playwright install --with-deps --only-shell chromium` fetches the browser for proofs
    (#156): Chrome Headless Shell and FFmpeg (video) from Playwright's CDN, at the builds the exact
    `playwright` root devDependency names (the lockfile pins the version, the version pins the
    browser revision), plus their OS libraries through apt. The step is uncached: restoring browsers
    takes about as long as downloading them, the OS libraries cannot be cached
    ([Playwright: CI](https://playwright.dev/docs/ci), "Caching browsers"), and a cache entry a
    PR-scope run saves is PR-controlled. Only proofs may launch a browser, never unit tests, so
    `pnpm gate` runs without one (in `gate`, the stop hook and pre-push); the exec gate runs before
    the browser is installed, so a unit test that launches Playwright's bundled browser fails there.
    On a developer or agent machine the browser comes from
    `pnpm exec playwright install --only-shell --no-remove chromium`,
    once per machine, into Playwright's shared cache outside the repo; `--no-remove` keeps the builds
    other Playwright installations use. A proof without it fails with one line naming that command
    (`fixtures/playwright/probe.mjs`).
- **`gate-exec` time (#204).** The job's limit is `timeout-minutes: 20`, close to three times its
  longest measured run: a real hang is still stopped, and the growth of the next weeks does not
  cancel a required check. Measured from the step times and logs of the ten last successful
  pull-request runs before #204 (2026-11-22, 09:17 to 13:28 UTC, runs 45006792418 to
  45027661348, tickets #155, #158 twice, #159, #160, #163, #165, #167, #173, #195), in seconds:

  | Step                                                        | min | median | max |
  | ----------------------------------------------------------- | --: | -----: | --: |
  | Set up job, checkout, pnpm and Node setup                   |   8 |    9.5 |  11 |
  | `pnpm install --frozen-lockfile --ignore-scripts`           |   2 |    3.5 |   4 |
  | Gate, exec phase: its only check, `test` (the whole suite)  | 120 |  149.5 | 186 |
  | Install the browser for proofs                              |  13 |     14 |  16 |
  | Re-run evidence, all proofs                                 |  63 |    170 | 220 |
  | of which a `pnpm gate` proof that includes `test` (8 of 10) | 132 |    168 | 213 |
  | of which every other proof                                  |   0 |     11 | 116 |
  | Whole job                                                   | 224 |    345 | 437 |

  Such a whole-gate proof runs the suite a second time on the same tree: 43 to 49 % of the job,
  the largest avoidable cost (#206). It took 12 to 31 s (median 19) longer than the exec gate step
  of the same run, roughly the static checks it adds. Other proofs are cheap unless they drive a
  browser (`drive web`, up to 116 s in one run). The exec gate prints each check's seconds
  (`✔ test (149.2 s)`, flag `--durations` of `tools/gate/run.mjs`), and the evidence re-run prints
  one line per proof, whose log timestamps give each proof's time: the next measurement is a log
  read. Without `--durations` the report stays the one the product runner's parity test compares
  byte for byte.

  Since #226 the suite runs once per `gate-exec` run (the exec gate) and once per `ship` (the
  pre-push gate): `node tools/evidence.mjs run` refuses, before it executes anything, a proof that
  runs the gate's `test` check on the checkout (`pnpm gate` or `node tools/gate/run.mjs` with
  neither `--phase` nor `--only`, with `--phase exec`, or with an `--only` list that contains
  `test` and no `--phase static`) or vitest without a file filter, and names the replacement
  (`tools/lib/proof-command.mjs`; a proof expecting a non-zero exit, a gate with `--root`, a pnpm
  call with `-C`, `--dir`, `--filter` or `-r` (another directory or package) and anything inside
  a `with-copy.mjs` argument are not refused). A ticket's tests are proven by
  path, and its last proof is `pnpm gate --phase static`. That proof is still worth its 12 to
  31 s: the job `gate` runs the static checks with `main`'s `tools/`, so the proof's re-run in
  `gate-exec` is the only place CI runs the branch's own versions of them (a branch that changes a
  check under `tools/` sees it run on its own tree), and it includes `review`, so it passes only
  after the review. The test suite itself is proven by the
  exec gate of `gate-exec` alone. Since #229 the rule (the same function) also holds for the
  stored record: the `evidence` check of `gate` reads each run's `command` and `expectExit` as
  data and refuses a run the rule refuses, naming the run, its command and the re-capture, so a
  run captured with older tools or edited by hand turns `gate` red; `rerun`, also `rerun --check`
  in `gate-exec`, refuses such a record before it executes any proof, so `gate-exec` does not run
  the suite a second time while `gate` is red. Only the record of the branch's own ticket is
  judged, as for everything else the check reads: records of earlier tickets stay as they were and
  are never judged or re-run (when #229 started, 57 of the 101 records on `main` held a run the
  rule refuses, all from before #226).

  Since #280 `run` also prints a `warning:` line, never a refusal, when a proof that expects exit 0
  has an `--expect-output` pattern that matches on its own a part of the output the command prints
  whatever it measured (a table header, i.e. a line of at least three `,` or tab separated fields
  none of which starts with a digit, followed by a row of as many of which one does, or a `usage:`
  line and the indented lines after it), naming the run, the pattern, the line and the fix (anchor
  the pattern on the measured value), while the record, `rerun` and the gate stay as they were
  (`tools/lib/expect-output.mjs`; on `main` it flags 3 of the 524 recorded runs with a pattern,
  each a column name, and the reviewer-caught patterns of #255 and #257).

  Since #303 vitest's workers, and every process a test starts with the test's environment, run
  with Node's compile cache: `vitest.config.ts` sets `test.env.NODE_COMPILE_CACHE` to
  `trellis-node-compile-cache` under the OS temp dir (`/tmp` on the runner, `$TMPDIR` on macOS),
  outside the repository and outside git. Node stores V8's compiled code (for a `.ts` file also
  its type-stripped source) per module, keyed by the module's absolute URL and checked against a
  hash of its source and of the entry itself; it writes an entry to a temporary file and renames
  it, in one folder per Node version, architecture, V8 cache tag and user id
  ([Node 24: module compile cache](https://nodejs.org/docs/latest-v24.x/api/module.html#module-compile-cache),
  `src/compile_cache.cc`). So worktrees that run tests at once share the directory without
  touching each other's entries, a stale or damaged entry is compiled afresh, and no test result
  depends on the cache (`tools/gate/checks/test-env.test.mjs`). The entries are code Node runs:
  on a Linux machine shared with untrusted users, whose `/tmp` anyone can write, set `TMPDIR` to a
  private directory; macOS's `$TMPDIR` is per user and the runner is thrown away after the job.
  Almost every test helper builds its child's environment from `process.env` (the `ENV` objects
  of the CLI tests drop only `GIT_*` and similar variables), so the variable reaches the children;
  a few start Node from a scratch environment and so without it, for example the `review.mjs hash`
  call in `tools/evidence.test.mjs` and some launcher and token tests under `tools/identity/` and
  in `tools/ticket.test.mjs`. The gain is in starting the CLI from TypeScript sources: on the
  10-core arm64 machine at load about 9, `node packages/cli/src/bin.ts policy check` took 209 ms
  per start without the cache and 119 ms warm (ten starts each), a plain `.mjs` tool 64 ms either
  way; the CLI tests of `map`, `ratchet`, `correct`, `evidence` and `hook` (249 tests, two
  workers, load 3 to 12) took 32.0 and 32.6 s without it and 21.3 and 26.6 s with it, tools tests
  with plain `.mjs` children no measurable change. On the runner every job starts with an empty
  cache: the first start of each module pays the cold cost and writes the entry when it exits,
  every later start in the same job reads it. Measured on the PR of #303 with one vitest worker,
  as `gate-exec` runs on `main` before #281 gives it two: the `test` check (`✔ test (N s)`) took
  156.2 and 205.1 s on its first two runs (45204068232, 45205338963), against 237.8 to 356.6 s,
  median 318.8 s, on the ten pull-request runs before it with one worker (45195952047 to
  45203149144, 2026-11-23, 14:36 to 15:15 UTC; #281's two-worker runs left out). The runner's
  own spread is large (the ten runs vary by half), but both runs are below the fastest of the ten:
  36 and 51 % less than the median.

- **Base judges PR.** In `gate`, a PR that changes a static check is judged by the default
  branch's version of that check: land a check change before content that relies on it. One
  exception: `agents-md` also accepts `gate:<id>` tokens for ids declared in the `CHECKS` block of
  the judged tree's `tools/gate/run.mjs`, read as text and never imported, so a new check and its
  `AGENTS.md` row ship in the same PR. **Bootstrap:** a judging commit from before the phase split
  has no `--phase`/`--root`; only then the `gate` job lets the PR's own `tools/` judge (static
  phase only, with a warning annotation). That happens only in runs that start before #64 is on
  the default branch; #64 changes `tools/` and so waits for a human merge. Stage 1 starts the same
  way: the PR that adds `feature-map` and `map-drift` (#6) is judged by a `main` without them, so
  in CI only its own proofs exercise them (in `gate-exec`); `gate` runs them from the PR after it.
  The same holds for `ratchet` and its re-promoted bundle (#54).
- **Still exposed.**
  - `gate-exec` executes the PR's test files, `vitest.config.ts` and every proof command. A test
    can print `gate: GREEN` and exit 0. Its verdict guards against honest mistakes, not against a
    deliberate PR, which is why it is a separate check with no token and why it decides nothing
    about protection.
  - A PR that edits a protected file executed by `gate` (`eslint.config.js`,
    `eslint.config.ratchet.js`, `.dependency-cruiser.cjs`, the lockfile, or the workflow itself,
    since `pull_request` workflows run from the PR's merge with its target branch) can make its own
    `gate` green. Those PRs wait for the code owner's approval, which the App that authors them
    cannot give (#130). The same holds for a PR into another branch whose `gate.yml` was changed
    there; retargeting it to `main` re-runs `gate` (`edited`).
  - The `evidence` check in `gate` validates files, not outcomes: bundle, transcripts and source
    hash, and the proof commands as data (#229: no run of the test suite). The exit codes are
    re-verified in `gate-exec`.
  - The agent identity (#29), at tier convention: the owner's stored `gh` login, keychain, git
    helpers and SSH key stay reachable to a process in an agent session that bypasses the
    launcher on purpose, and to MCP servers or shell start-up files with credentials of their own
    ("Agent sessions"). With that token an agent could still merge through the admin bypass, edit
    the ruleset or approve as the code owner. Tier isolated (#132) closes it.
  - Bypass actors of the `main` ruleset: no automated check sees them. Neither the App token
    (`ship`'s precheck) nor the workflow token (the `ruleset-drift` job) is shown
    `bypass_actors`; only the owner's `node tools/setup/github.mjs` diff compares them, after
    every ruleset change and whenever he runs it.
  - Once the owner grants the App `Workflows: Read and write`, an agent can push workflow files
    to any branch: a `pull_request` workflow there runs with its own token and can forge a
    `github-actions[bot]` approval ("Who can forge it" below). Such a push to a PR is protected and
    needs the code owner. Whether the workflow token may dismiss reviews on `main` is still
    untested (#29).
- **Protected paths.** The `protected-paths` workflow runs on `pull_request_target` and checks out
  the base branch only. It reads the PR's file list from the API and matches it against
  `protectedPaths` in `.trellis/policy.json`; PR code is never executed. Matching ignores case,
  because a case-insensitive checkout maps `Tools/x` onto `tools/x`. Patterns support only `*`,
  `?` and `**`; both policy validators reject an empty list and `{`, `}`, `[`, `]`, `!`. The
  product command `trellis gate protected-paths` (`cli/src/gate`, matcher `core/src/policy-paths.ts`)
  gives the same verdicts and output as Stage 0's `tools/gate/checks/protected-paths.mjs`; the
  shared cases in `fixtures/protected-paths/cases.json` pin both. The workflow keeps running Stage 0
  until the CLI is promoted.
  - **Code-owner model (product #124, Stage 0 and this repo's policy #128).** The optional policy
    pair `codeOwner` (a GitHub login) and `agentPaths` (an allowlist of globs) turns the protected
    list into a fail-closed one: a PR needs a human unless every file it touches is listed.
    `humanMergeFiles` (`core/src/policy-paths.ts`, Stage 0 in `tools/gate/checks/protected-paths.mjs`)
    adds, to the protected hits, every file that matches no `agentPaths` pattern, as
    `<file> ← (outside agentPaths)`; without the pair it equals `protectedFiles`. `agentPaths`
    match case-sensitively and anchored, `protectedPaths` ignore case: both fail closed. A
    protected pattern must catch `Tools/x`, which a case-insensitive checkout writes into
    `tools/`; an allowlist entry must not admit `Packages/x`, which CODEOWNERS (case sensitive)
    still assigns to the owner, so the gate verdict is never looser than the file. A case variant
    of a protected file inside the allowlist is unowned in CODEOWNERS but still needs a human
    merge here. `renderCodeowners` (`core/src/codeowners.ts`) writes the matching CODEOWNERS text:
    `* @<codeOwner>`, then each agent path unowned, then each protected pattern owned again (the
    last matching line wins); a pattern starting with `**/` is kept, any other is anchored with
    `/`, and whitespace, control characters, `#`, `\` and a trailing `/` are refused.
    `trellis gate codeowners` prints it or checks a file against it (`--check`).
    `fixtures/protected-paths/agent-paths.json`, `fixtures/codeowners/` and the code-owner cases
    under `fixtures/policy/cases/` are the shared cases for both implementations; the product tests
    also compare Stage 0's `humanMergeFiles` and renderer with the product's on the repo policy,
    and run both `protected-paths` commands byte for byte on the shared lists with it.
  - **This repo's lists (#128).** `agentPaths`: `packages/**`, `fixtures/**`, `docs/**`,
    `.agents/skills/*/features/**`, `.agents/skills/*/references/**`, `.trellis/evidence/**`,
    `.trellis/corrections.jsonl`, `.trellis/baseline.json`, `README.md`; `protectedPaths` gained
    `**/CODEOWNERS` (GitHub also reads `docs/CODEOWNERS` and a root one), `docs/prd.md` (the
    owner's spec) and `**/AGENTS.md` (nested instructions harnesses read). Evidence: every path
    the first 40 squash commits on `main` changed outside the old `protectedPaths` falls into
    these classes, except the bootstrap's `.gitignore` and `docs/prd.md` and #124's renderer
    fixture `fixtures/codeowners/CODEOWNERS` (all in PRs a human merged anyway); both PRs that
    auto-merged (#33, #115) still would. `.trellis/baseline.json` can be listed because
    `gate:ratchet` (required, judged by `main`'s code) refuses any count above `origin/main`'s, so
    an agent alone can only lower it. Newly with a human: `.gitignore` and every other unlisted
    root file, new top-level directories, other `.trellis/` files, skill files outside
    `features/` and `references/`, every case variant of an agent path, and, through the new
    protected patterns, `docs/prd.md`, any `CODEOWNERS` (also the renderer fixture
    `fixtures/codeowners/CODEOWNERS`) and any nested `AGENTS.md` (`**/AGENTS.md` replaced the
    root-only `AGENTS.md`, as `**/CLAUDE.md` already did for Claude Code's file). `protectedPaths`
    also names `.trellis/gate.json` (#245), the gate config: outside `agentPaths` it needs a human
    anyway, but listed by name it stays protected if the allowlist ever grows.
    `fixtures/protected-paths/agent-paths-policy.json` mirrors both lists, and a Stage 0 test
    holds the repo policy to it, so the shared cases pin this repo's verdicts too. Since #344
    `protectedPaths` also names `.agents/skills/review-pr/references/**`, the reviewer's checklist:
    it lies inside `.agents/skills/*/references/**`, and a protected name inside `agentPaths`
    wins, so it needs the owner while every other skill's `references/**` stays an agent path.
    CODEOWNERS renders the owned line after the unowned `/.agents/skills/*/references/**`, so
    GitHub's last-match rule gives the same answer. A case variant (`.agents/skills/Review-pr/…`)
    needs a human under the policy (protected patterns ignore case) but is unowned in CODEOWNERS
    (case sensitive): the class #141 tracks.
  - **Driver files (#154).** `agentPaths` also lists `.agents/skills/verify-trellis/drivers/*.mjs`,
    one driver per feature of the `verify-trellis` skill, which the protected runner
    `scripts/drive.mjs` loads by name (contract in the skill's `SKILL.md`, "Drive"). Only that:
    a nested file, another extension, another skill's `drivers/` and a case variant stay with the
    owner, and so does the runner with its shared helpers (`**/scripts/**`). So a ticket that adds a
    CLI command (driver, feature map, fixtures, code under `packages/`) merges without a human.
    A driver is PR code like a test file under `packages/` and adds no new exposure: the judging
    `gate` job (static phase) reads `.agents/**` only as data (`format`, `lint`, `skills`,
    `feature-map`, `map-drift`) and never executes `drive.mjs` or a driver; drivers run only in
    proof commands, locally under `evidence.mjs` (tokens stripped) and in `gate-exec`'s
    `evidence.mjs rerun --check` (no token, read-only contents), which decides nothing about
    protection ("Still exposed"). There a driver can run any code, print `drive <f>: ok` or assert
    less than its claim, as a test can; the reviewer checks its cases against the feature map. The
    runner owns what proofs match on: name and file checks before import, the contract check, the
    `ok` line only after `drive()` resolved, the exit code, and the removal of temp dirs.
    `.agents/**` stays outside the ratchet's files.
  - **Where the rule runs.** CI's `protected-paths` job (base branch's Stage 0 and policy, so a PR
    that changes the lists is judged by the old ones), `ship` (`shipProtectedHits`: the union of
    `origin/main`'s and the branch's `protectedPaths` first, then `(outside agentPaths)` for a file
    outside the allowlist of either policy that has one, so a branch can narrow but never widen it
    for its own files), and the gate check `codeowners` (phase `static`), which requires
    `.github/CODEOWNERS` to equal the rendering of the judged tree's policy and names the first
    differing line; `node tools/gate/checks/codeowners.mjs --write` regenerates it. That check
    renders with a Stage 0 copy of `renderCodeowners` in `tools/gate/checks/codeowners.mjs`, not
    through the bundle: the merge decision it must agree with is Stage 0 code already (the
    workflow and `ship`), the judge then loads no PR code and needs no re-promote, and the shared
    fixtures hold both renderers to the same bytes. GitHub reads CODEOWNERS from the PR's base
    branch, so a PR cannot exempt itself by editing it. The file decides merges through the `main`
    ruleset's code-owner review (below).
  - **Code-owner enforcement (#129).** The `pull_request` rule of the `main` ruleset requires one
    approval (`required_approving_review_count: 1`), the code owner's review for every changed file
    that has one (`require_code_owner_review: true`) and dismisses approvals when the diff changes
    (`dismiss_stale_reviews_on_push: true`); `require_last_push_approval` stays false. The
    `protected-paths` job approves, as `github-actions[bot]`, every PR that needs no human. Every
    file that needs a human is owned by `@<codeOwner>` in the base branch's CODEOWNERS
    (`gate:codeowners`), and the bot is no code owner, so its approval only fills the count of a PR
    whose every file is unowned: the control is CODEOWNERS, the job only keeps agent-path PRs
    automatic. The exception is a case variant of a protected name inside `agentPaths`
    (`packages/x/Scripts/a`): it needs a human but is unowned (CODEOWNERS matches case-sensitively),
    so only the job's refusal and withdrawal hold it. Why one approval and not zero: whether
    code-owner review blocks anything with zero required approvals is undocumented, and one report
    saw code-owned PRs merge with zero
    ([Decepticon ADR 0012](https://github.com/BitterSecurity/Decepticon/blob/main/docs/adr/0012-retire-codeowners-merge-gate.md)).
    - **What gets approved.** The list step reads the PR once (`changed_files`, `head.sha`,
      `head.repo.full_name`, `base.ref`); the head must equal the event's
      `pull_request.head.sha` (the commit the check belongs to) before the listing and again after
      it, else the job is red ("the run for <sha> judges it"). The verdict is unchanged (base
      policy, Stage 0 `humanMergeFiles`, NUL count equal to the result line). Only after a clean
      verdict, only for a head repository equal to this repository, only when both the base the
      run was started for (`pull_request.base.ref` of the event, whose policy and `tools/` were
      checked out) and the PR's base now equal the default branch, so a PR retargeted to `main` is
      approved only by the run its `edited` event starts there, and only when no undismissed bot
      approval exists at that head, the Approve step posts
      `POST …/pulls/{n}/reviews` with `commit_id` = the checked head and `event=APPROVE`. A failed
      read or `POST` (422 while Actions may not approve) is a warning and a step-summary section
      naming `actions.can_approve_pull_request_reviews` and `node tools/setup/github.mjs --apply`;
      the check stays green because its conclusion is the verdict, and the missing approval keeps
      the PR unmerged. Runs of one PR share the concurrency group `protected-paths-<n>` without
      `cancel-in-progress`: a newer run waits for the running judge, and GitHub cancels a run still
      pending when a newer one queues, so an older run never approves after a newer one judged.
      `ship` skips cancelled `protected-paths` runs and takes the latest other one.
    - **Withdrawal.** On a human verdict the job dismisses every `APPROVED` review by
      `github-actions[bot]` (never another reviewer's) before it labels the PR and fails; a failed
      list or dismissal is an `::error::`, the label is still set, the check is red either way. A
      push or a retarget that changes the PR's diff (a new commit, a conflict resolved in a merge,
      another base) makes the ruleset dismiss every approval, the owner's included; a merge of
      `main` that leaves the diff unchanged ("Update branch", `ship`'s catch-up) keeps them: the
      owner's approval on #211 and the bot's on #271 and #311 moved to the update's head, as
      GitHub's
      [changelog 2023-06-06](https://github.blog/changelog/2023-06-06-security-enhancements-to-required-approvals-on-pull-requests/)
      says ("Facts"). The new run judges the new head, and a push that removes a protected change
      again gets a new bot approval and loses the label. `edited` (title, body, base) judges the
      same head again: no second approval, or the withdrawal. An error in the list or verdict step
      approves and withdraws nothing: a push that changed the diff already dismissed approvals of
      older heads, but a bot approval carried over by a merge of `main` stands; a file that the
      merged `main` newly protects is owned in `main`'s CODEOWNERS too (`gate:codeowners`), so the
      code-owner review still holds the PR (not the case variant above, which no CODEOWNERS line
      owns).
    - **Who can forge it.** A PR that edits the workflow, `.trellis/policy.json`, `tools/` or any
      `CODEOWNERS` is judged by `main`'s copies, is protected, and is owned in `main`'s CODEOWNERS:
      it cannot approve itself (a job test holds the verdict on exactly that list). Any workflow
      with `pull-requests: write` approves as the same bot once the setting is on, so whoever can
      push a workflow file to any branch can forge a bot approval; it fills only the count, which
      matters only for the case-variant exception (#141). Since #130 agents act as the App,
      which can neither merge past the review requirement, edit the ruleset or the Actions
      setting, nor approve a PR it authored. At tier convention the owner's token stays reachable
      to a session that bypasses the launcher on purpose ("Still exposed"): with it an agent can
      merge any PR through the admin bypass with the merge API (`gh pr merge` without `--auto`;
      the command guard is advisory), edit or delete the ruleset and the Actions setting, and
      approve the App's PRs as the code owner. #132's isolated tier closes that.
    - **Presets.** Solo (this repo, owner decision D4 on #29): the owner cannot approve his own PR
      ([required reviews](https://docs.github.com/en/pull-requests/how-tos/review-pull-requests/approving-a-pull-request-with-required-reviews):
      "Pull request authors cannot approve their own pull requests"), so the expected ruleset lists
      `{ "actor_type": "RepositoryRole", "actor_id": 5, "bypass_mode": "pull_request" }`: repository
      admins may bypass on pull requests only
      ([REST: rules](https://docs.github.com/en/rest/repos/rules), `bypass_actors`). An admin token
      can edit the ruleset anyway, so the bypass adds no power to a stolen owner token; the App is
      no admin. A community test found that a bypass actor's auto-merge never merges a PR that
      lacks an approval, only a direct merge does
      ([discussion 208718](https://github.com/orgs/community/discussions/208718)), so `ship`'s
      armed auto-merge never uses the owner's bypass. Team (several people, someone else reviews):
      `bypass_actors: []`.
    - **Facts.** Verified from GitHub's docs: code-owner review applies only to changed files with
      a code owner, and approvals must come from "reviewers with write permissions"
      ([available rules](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets),
      "Require a pull request before merging"); an approval is dismissed as stale "If the diff
      changes from this state (for example, because a contributor pushes new changes to the pull
      request branch or clicks **Update branch** …)" (same page), `dismiss_stale_reviews_on_push`
      reads "New, reviewable commits pushed will dismiss previous pull request review approvals"
      ([REST: rules](https://docs.github.com/en/rest/repos/rules)), and "Merge bases changing under
      a pull request will preserve approvals in most situations where no new changes are
      introduced"
      ([changelog 2023-06-06](https://github.blog/changelog/2023-06-06-security-enhancements-to-required-approvals-on-pull-requests/));
      the workflow token approves only with "Allow GitHub Actions to create and approve pull
      requests"
      ([Actions settings](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository));
      dismissing a review "on a protected branch" needs an admin or the dismissal list
      ([REST: reviews](https://docs.github.com/en/rest/pulls/reviews#dismiss-a-review-for-a-pull-request)).
      Measured on this repo (issue timelines and the reviews API, #317): the owner's approval on
      #211 survived his "Update branch" and moved to the update's head; the one
      `github-actions[bot]` approval on #271 and on #311 survived one and two update merges by the
      App (`PUT …/update-branch`, #157); the owner's approval on #225 survived his update merge and
      was dismissed by a later evidence commit of the agent, which changed the diff.
      Unverified: whether a `github-actions[bot]` approval counts toward the required count at all
      (the 2022 disclosures that made GitHub add the setting relied on it,
      [changelog](https://github.blog/changelog/2022-05-03-github-actions-prevent-github-actions-from-creating-and-approving-pull-requests/),
      [write-up](https://github.com/jeremylong/Bypassing-Required-Reviews); a December 2025 report
      says it did not count, [discussion 181487](https://github.com/orgs/community/discussions/181487));
      whether the workflow token may dismiss on `main`; the `actor_id` 5 of the admin role
      ([rest-api-description#4406](https://github.com/github/rest-api-description/issues/4406));
      whether it matters who performs an update (the docs do not say; an update by the App of a PR
      the code owner approved has not been observed yet).
    - **Transition.** (a) Merged, not applied: the live ruleset differs from the file, so `ship`
      takes the human path for every PR and the owner merges as before (zero approvals live); the
      job's approval fails with a warning while Actions may not approve; a scheduled
      `ruleset-drift` run may file an issue, which the owner closes after applying. (b) The owner
      runs `node tools/setup/github.mjs`, then `--apply`, in his own terminal right after the
      merge: one run writes the Actions setting before the ruleset. (c) Rollback, if bot approvals
      do not count or the job misbehaves: every PR then waits for an approval only the owner can
      give, and before #130 he authors them all, so he merges each through "Merge without waiting
      for requirements to be met (bypass rules)". The way back is a PR with
      `git revert <squash commit of #129>`, merged through the bypass, then
      `node tools/setup/github.mjs --apply`, which restores zero approvals, no code-owner review,
      no stale dismissal, no bypass actor and the Actions setting off.
    - **Post-merge probes** (recorded on #29): an unprotected PR gets the bot approval at its head
      and auto-merges with no human step; a protected PR gets none, shows the code-owner review
      requirement, `ship` ends in `awaiting human merge` with the `waiting for:` line, and only the
      bypass merges it; a push that adds a protected file to an approved PR loses the approval and
      the job's dismissal runs (record whether it may); `gh api repos/<repo>/codeowners/errors`
      returns no error; `node tools/setup/github.mjs` prints `setup: in sync`, and the ruleset UI
      shows "Repository admin" with "For pull requests only".
    - **`ship`.** It arms only on the expected ruleset (#99). The approval is posted before the
      `protected-paths` check completes, which `ship` waits for before it arms. While waiting for
      the merge it reads `reviewDecision`: `REVIEW_REQUIRED` 2 min after the checks went green
      ends in a refusal naming the job's summary and `can_approve_pull_request_reviews`
      (`mergeWaitDecision`, `tools/ticket/wait.mjs`). On the human path a `REVIEW_REQUIRED` PR
      gets the line `waiting for: an approving review by @<codeOwner> (code owner); …`
      (`humanMergeHint`).
    - **Cancelling auto-merge says so (#264).** `ship` (on a PR from an earlier ship, on the human
      path, after a refusal) and `start` (resuming a red or pending PR) cancel a pending auto-merge,
      the owner's included (#42, #317). `disarmAutoMerge` (`tools/ticket/disarm.mjs`) reads the
      PR's `autoMergeRequest` first: none pending costs that one read, no cancel call and no line.
      A cancellation prints one line (`autoMergeCancelLine`, `tools/ticket/plan.mjs`): the PR, who
      had enabled it (the code owner, the App, another login), the site's reason, and the next step
      (the code owner enables it again after approving the new head; `ship` re-arms the App's on a
      PR that may merge by itself). A read that fails is repeated for 30 s as in #190; still unread,
      the cancel runs blind as before and the line says
      `could not tell whether auto-merge was armed`. The catch-up path prints its own line and adds
      none.
    - **Catch-up (#157).** Only on the auto-merge path (native mode, armed by this `ship`). When
      the merge wait sees `mergeStateStatus: BEHIND` (another PR merged first and the strict
      ruleset keeps this one unmerged), `ship` fetches and compares offline the files
      `origin/main` changed since the merge base with `branchFiles` (`tools/lib/source-hash.mjs`).
      A file in common is checked with a trial merge (#263, `mergeKeepsKey` in
      `tools/lib/change-key.mjs`): `git merge-tree --write-tree HEAD origin/main` (git 2.38 or
      later; it writes objects only, never the working tree, the index or a ref) must be clean,
      the change key of its tree against `origin/main` must equal that of `HEAD` against its merge
      base, and every record (each run's `changeHash`, the review's `changedHash`) must hold that
      change key (a content-key record would go stale); then `ship` prints
      `ship: main changed <files> away from this branch's hunks; proofs and review stay current`.
      None in common, or a kept key: it calls
      `PUT repos/<repo>/pulls/<n>/update-branch` with `expected_head_sha` set to the head whose
      checks it watched, waits up to 2 min for GitHub's new head, fast-forwards the local branch to
      it, runs `node tools/gate/run.mjs --only evidence,review` there, waits for the checks of the
      new head, and goes on waiting for the merge with a fresh merge clock, printing
      `ship: main moved; updated PR #<n> to <sha7> (<k>/3)`. Auto-merge stays armed (GitHub
      disables it only when someone without write access pushes). The update is a push by the
      identity `ship` acts as (the App under `identity.agent: "app"`), so `gate`, `gate-exec`,
      `workflow-lint` and `protected-paths` (`synchronize`) run again; the merge leaves the PR's
      diff unchanged, so the approval carries over to the new head (#271, #311), and the
      `protected-paths` run judges the new head and adds no second approval. A file in common
      whose merge does not keep the key (a conflict, an edit inside or within 3 lines of a hunk, a
      content-key record): `ship` cancels auto-merge, merges `origin/main` locally (a conflict is
      aborted and named), re-runs and commits the proofs, runs the same two checks and stops
      without pushing,
      naming the files and, when `review` is red, the re-review round. After an update the local
      re-check alone decides: green keeps waiting; red (`main` moved again next to a hunk between
      the fetch and GitHub's merge, GitHub's merge tree differs from the trial merge's, or
      `main`'s change of a judging tool turned `evidence` or `review` red) stops, disarmed. A
      refused call stops with GitHub's line: `HTTP 422` "expected head sha" means someone pushed
      to the branch, `HTTP 403` a
      missing permission (until it is granted the owner clicks "Update branch"). While GitHub
      still reports the PR behind although `main` is already in its head, `ship` waits, within
      the merge deadline. At most `CATCH_UP_LIMIT` (3) updates per `ship`; each head keeps the
      usual deadlines (10 min for checks to start, 15 to finish, 15 from green to merge). At the
      limit `ship` exits 1 and leaves auto-merge armed and the ticket In review: the PR can merge
      only after a later push makes it up to date, which re-runs every required check, `evidence`
      and `review` included. Every other refusal disarms as before, except a read that failed
      until its deadline (below). `DIRTY`, `poll` mode and the
      human path are unchanged; the human path returns after the checks, so the owner clicks
      "Update branch" on his PRs. A later `ship` first fast-forwards to (or merges)
      `origin/<branch>` when GitHub changed it (`syncBranch`), so it never pushes the old head or
      merges `main` twice. A failed read is no failed check (#190): after every
      `gh pr checks --watch` call `ship` reads the check list (`--required` on the human path), and
      only a failed check there refuses and disarms. A watch or list call that failed without one,
      and a failed `gh pr view` (head wait, new-head wait, merge wait) or `gh api …/check-runs`
      (`protected-paths` wait), is repeated after 15 s within that wait's deadline, printing
      `ship: gh pr checks failed without a failed check (<error>); watching again` or
      `ship: gh pr view failed (<error>); reading PR #<n> again`; at the deadline `ship` exits 1
      with `could not read … within <limit>: …` and leaves the PR as it is (auto-merge armed when
      it armed it, ticket In review). The check waits are in `tools/ticket/checks.mjs`, the merge
      loop is `shipWait` in `tools/ticket/catch-up.mjs`, their decisions are in
      `tools/ticket/wait.mjs`. The call needs
      `Pull requests: Read and write`
      ([App permissions](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps))
      and write access to the head repository's contents
      ([REST](https://docs.github.com/en/rest/pulls/pulls#update-a-pull-request-branch)); whether
      a merge that brings in a workflow change also needs `Workflows` is undocumented (the App
      has it since 2026-11-21). Several armed PRs: each merge leaves the others behind, each
      `ship` updates its own PR and CI runs again, so they merge one after another; with three
      armed at once the second needs one update and the third up to two.
    - **Keep-current (#326).** The same catch-up for PRs that wait for the owner, whose `ship`
      returned after the checks. Who runs it: the orchestrator session, acting as the App, on the
      owner's word, in the background:
      `node tools/ticket.mjs keep-current [<PR>…]` (`--dry-run` only judges, #325). It works the
      PRs one at a time (oldest open PR first, or the given list), so no two updates are in flight
      (the up-to-date rule would waste the CI of all but one). For each PR it polls every 10 s
      (`tools/ticket/keep-current-run.mjs`): before every update it reads the selection of #325
      again (`qualify`: the code owner's approval at the head, auto-merge armed by him, threads,
      checks, no conflict, and the #263 trial merge from git objects), and a trusted `main-red`
      issue stops the run. A PR the selection leaves alone is skipped with its reason (without a
      list, one left alone at its first read is listed `left alone` and does not count toward the
      exit code); a behind PR where `main` changed lines next to its change (`agent`) is never
      updated, since its gate would turn red, and is skipped for its agent's re-ship; a qualifying
      behind PR gets
      `PUT repos/<repo>/pulls/<n>/update-branch` with `expected_head_sha`, at most 3 times. Then it
      waits for the new head's required checks (pending and `cancelled` checks are waited for, a
      failed one skips the PR) and for the owner's auto-merge; behind again goes back to the
      selection. What it can do: that one call, on a PR that qualified at that moment, plus
      `git fetch origin` and the trial merge. What it cannot do: approve, arm, merge, cancel
      auto-merge, push, label, comment, or edit a PR, an issue or the tracker; `ship` and `start`
      still cancel the owner's auto-merge when an agent re-ships (#42, #264), this command never
      does. Measured on 2026-11-23 with a shell prototype that updated as the owner (13 owner PRs
      merged through it): every update kept the owner's approval and armed auto-merge; GitHub reads
      `UNKNOWN` for up to a minute after a merge, then `BEHIND`; a PR can fall behind again while
      its checks run (#307: two updates); the old head's runs show `cancelled` right after an
      update; a conflicting PR (#306, #308) was skipped; one round takes 5 to 7 minutes of CI.
      Unmeasured: whether an update by the App keeps a code owner's approval and his arming (#271
      and #311 kept a `github-actions[bot]` approval). So after each of its updates it reads the PR
      again and stops the whole run when the approval or the arming is gone
      (`GitHub dismissed @<codeOwner>'s approval on PR #<n> after an update by <identity>; …: approve PR #<n> again`):
      once the new head's checks are green or red, or before the next update, but no earlier than
      2 min after the update (GitHub moves the approval to the new head on its own time), and in
      any case before the PR ends unmerged; a read that fails there is repeated, and at the end of
      a PR it stops the run.
      A `403` on the update stops the run too (a missing permission fails every PR); a `422`
      "expected head sha" skips the PR. Limits on the injected clock: 25 min for a head's checks,
      15 min from green to merge, 60 min per PR, 3 h per run; a failed read is repeated after 15 s
      within the PR's time (#190). `SIGINT` or `SIGTERM` ends its wait at once and stops the run.
      Each event is one line `keep-current: PR #<n>: <event>`; the run ends with
      `keep-current: <a> merged, <b> skipped, <c> still waiting, <d> left alone` and one line per
      PR, and exits 0 only when every PR it was given (without a list: every PR that qualified at
      its first read) merged.
- **Ruleset drift.** Native auto-merge merges as soon as GitHub finds the PR mergeable, so it is
  only as strong as the ruleset on `main`. `.github/ruleset-main.json` (protected) holds the
  expected ruleset as a readable, order-independent subset without ids or timestamps:
  `{ schema: 1, branch, bypass_actors, rules: { <rule type>: { <parameter>: <value> } } }`; today
  `deletion`, `non_fast_forward`, `required_linear_history`, `pull_request` (every parameter the
  API returns, squash only, review threads resolved, one approval, code-owner review, stale
  approvals dismissed) and `required_status_checks` (the three checks above, strict, enforced on
  create), with the admin bypass of the solo preset (see "Code-owner enforcement").
  `tools/lib/ruleset.mjs` compares it with the response of
  `GET /repos/{owner}/{repo}/rules/branches/main` (the active rules from
  every ruleset that applies): each expected rule type must exist with every listed parameter
  equal, arrays compared as sets; a required check counts only with its context and its
  `integration_id`. Extra rules and extra required checks are not drift (they only tighten); of
  several rules of one type (several rulesets), one that matches is enough. A response that is not
  a list of typed rules is a problem, never silence. Repo settings are not part of it: the
  `pull_request` rule's `allowed_merge_methods` decides the merge method, and
  `allow_auto_merge: false` only makes `gh pr merge --auto` fail, so `ship` refuses loudly.
  - **What a token sees.** GitHub lists both rules endpoints (`rules/branches/{branch}`,
    `rulesets/{id}`) under the "Metadata" repository permission (read), for user and installation
    access tokens
    ([REST: rules](https://docs.github.com/en/rest/repos/rules?apiVersion=2022-11-28);
    [permissions for GitHub Apps](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps#repository-permissions-for-metadata)),
    and the Actions `GITHUB_TOKEN` is an installation access token
    ([GITHUB_TOKEN](https://docs.github.com/en/actions/concepts/security/github_token)). The
    `permissions:` key has no `metadata` entry, so a workflow can neither grant nor withhold it,
    and the current docs do not say outright that the token carries it (GitHub's older App docs
    said metadata is read-only by default and forced on with any repository permission).
    Unverified here until the first run after merge; if the token lacks it, the call fails and
    the job files a `ruleset-drift` issue instead of passing. `bypass_actors` of a ruleset is
    returned only to a caller with write access to the ruleset (same REST page, "Get a repository
    ruleset"), that is the "Administration" permission, which is not among the permissions a
    workflow can grant `GITHUB_TOKEN`
    ([workflow syntax, `permissions`](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#permissions)).
    Merge-related repo settings (`allow_auto_merge`, merge methods, `delete_branch_on_merge`) are
    shown only with `contents: read` and `contents: write`
    ([REST: repositories](https://docs.github.com/en/rest/repos/repos?apiVersion=2022-11-28#get-a-repository));
    the job has `contents: read` only. So the scheduled job sees the active rules of `main` and
    nothing about bypass actors or repo settings, and says so in its output
    (`bypass actors: not checked …`). `ship` has the same limit under `identity.agent: "app"`
    (the App has no Administration permission); under `shared` (the owner's token, an admin) it
    also compares the bypass actors.
  - **Drift job.** `.github/workflows/ruleset-drift.yml` (job `ruleset-drift`, daily and on
    `workflow_dispatch`; `contents: read`, plus `issues: write` for the job) checks out `main`
    (also when dispatched on another ref), fetches the rules with the workflow token and runs
    `node tools/ci/ruleset-drift.mjs --live <file>`, which ends in `ruleset ok: <n> rules` or names
    every problem and exits 1. It fails closed: an API error, a non-zero exit or a missing result
    line fails the job, and any failure files one issue labelled `ruleset-drift` and `needs-human`
    (labels created when missing, never overwritten) unless an open `ruleset-drift` issue with the
    job's title, filed by the Actions bot, exists (as `trustedMainRed` counts `main-red`). It never
    uses `main-red`: only the owner can change repo settings, and `main-red` would stall `next`.
    Scheduled workflows run only from the default branch, so the job runs `main`'s code. The
    expected file must name `"branch": "main"`, the branch both the job and `ship` read.
  - **Ship precondition.** Only when the plan would arm or merge (no protected file,
    `autoMerge.enabled`, a green `protected-paths` check), `ship` reads the expected file from
    `refs/remotes/origin/main` (never the branch's copy) and the live rules (REST, no GraphQL),
    and arms only when nothing differs. What it compares depends on the identity it acts as
    (`rulesetVerdict` in `tools/ticket/plan.mjs`, #130): as the App it compares the rules and
    their parameters (required checks with `integration_id`, the `pull_request` parameters, the
    rest of the file), never asks for the bypass actors, and prints
    `ship: bypass actors not visible to the App token; checked by the owner with node tools/setup/github.mjs`;
    as the shared login (or with `TRELLIS_IDENTITY=shared`) it also reads each ruleset the rules
    come from, and a live bypass actor the file does not list is a difference. Otherwise, or when
    anything cannot be read, it prints and takes the human path with
    `ruleset on main differs from .github/ruleset-main.json: <problems>` or
    `ruleset on main could not be checked: <error>`, waiting for all checks rather than the
    required ones (the ruleset that names them is in doubt). The human path for any other reason
    reads nothing. The decision is `shipPlan` in `tools/ticket/plan.mjs`. **Limit:** the check
    runs once, before arming; a ruleset weakened while auto-merge is armed is caught only by the
    next daily run, and a bypass actor added live only by the owner's next
    `node tools/setup/github.mjs`: nothing automated covers the bypass list.
  - **Changing the ruleset on purpose.** `.github/ruleset-main.json` changes only in a
    human-merged PR, and the live ruleset is applied from it with `tools/setup/github.mjs --apply`
    (below), run from an up-to-date `main` after the merge, so the owner's admin token only ever
    runs merged code. Loosen: nothing turns red in between. A bypass actor added to the file is
    not drift for `ship`, and `--apply` adds it (the tool counts an expected actor missing live as
    a difference). A rule or check removed from the file is not drift either (extra live rules and
    checks only tighten), but the tool never removes live rules or checks: it lists them as
    `note:` lines, and the owner deletes them in the ruleset settings on GitHub after the merge.
    Tighten (a new rule, a new required check, a bypass actor removed) or change a parameter value:
    until the apply, the file asks more than the live ruleset, so `ship` takes the human path and
    a scheduled run may open a `ruleset-drift` issue; the owner applies right after the merge and
    closes the issue once a `workflow_dispatch` run is green. That window only sends PRs to a
    human, never arms more than the file allows.
  - **Applying the expected state.** `.github/repo-settings.json` (protected, `schema: 1`) holds
    the repository settings auto-merge depends on (`allow_auto_merge`, squash merges only,
    `delete_branch_on_merge`, squash commit title and message) and the Actions settings of the
    workflow token (`default_workflow_permissions`, `can_approve_pull_request_reviews`); every key
    is required and no other is allowed. `node tools/setup/github.mjs` (Stage 0, Node builtins;
    later `trellis setup github`) reads the live state over REST with the caller's `gh` login
    (`repos/{repo}`, `actions/permissions/workflow`, `rules/branches/main`, the rulesets) and
    prints one line per difference (`ruleset: …` from `tools/lib/ruleset.mjs`, plus each expected
    bypass actor missing live; `repository.<key>: …`, `actions.<key>: …`; hidden bypass actors
    count as one), ending in
    `setup: in sync` or `setup: <n> difference(s)`; extra live rules and checks are `note:` lines.
    With `--apply` it refuses before any write unless the token is a user token with admin rights
    on the repository that sees the bypass actors: the Actions token (`GITHUB_ACTIONS`), an
    installation token (`ghs_…` in `GH_TOKEN`/`GITHUB_TOKEN`, or no `permissions` in
    `GET repos/{repo}`) and a token without `admin` are refused by name. It then writes only the
    differing items: `PATCH` the repository keys, `PUT` the Actions settings, and `PUT` the ruleset
    named `main` with its live rules and conditions, the expected parameters (required checks: the
    live list plus the expected ones), extra rules kept, `enforcement: active` and exactly the
    expected bypass actors (`POST` a new one on the default branch when none is named `main`). A
    failed write stops the run, naming each item applied, failed or not applied (exit 1). Once
    every write succeeded it reads everything again and exits 1 unless in sync; in sync it writes
    nothing. A ruleset named `main` with another target, or an answer without the fields a write is
    built from, fails closed naming the call. `--offline-check`
    validates both files without network. The owner runs it in his own terminal (not an agent
    session), after every merge that changes either file and now and then: since the App cutover
    (#130) its diff is the only check of the bypass actors, which neither an App token nor the
    workflow token can see; nothing automated covers them. Agents may run the diff; the command
    guard denies them `--apply` (advisory), and the App has no Administration permission, so its
    token cannot write these settings anyway.
- **CI fails closed.** A CI step that runs a check also asserts the check's result line, so a
  check that exits 0 without doing anything (an old Node without `import.meta.main`, a stubbed
  script) turns the step red: the gate steps of `gate` and `gate-exec` require `gate: GREEN` as
  their last line. The `protected-paths` job requires one of two result lines: the line
  `no protected paths touched (<n> files checked)` with `<n>` equal to the listed paths, or
  `protected paths touched; …`. The evidence re-run and coverage steps below still trust the exit
  code alone until #61. CI installs with `--ignore-scripts`, so no lifecycle script from an
  unprotected `package.json` runs.
- **Evidence re-runs in CI.** Both jobs check out the PR head commit, not the merge ref.
  `gate-exec` runs `node tools/evidence.mjs rerun --check` (exit code and output, no hash);
  `gate` runs `ticket.mjs coverage --root pr` from the base's tools. **When a proof is current.**
  Each run records `changeHash` and the review record `changedHash`, both a key of the branch's
  own change (`branchKeys` in `tools/lib/change-key.mjs`, #263), and the `evidence` and `review`
  checks compare only that. The **change key** covers every file the branch changes against its
  merge base with origin/main (committed or not, untracked included, evidence folder excluded):
  a text file by the hunks of a blob-to-blob `git diff` of the merge base's version against the
  current one (the working-tree side written to the object database first, so it is what is on
  disk, whatever the index says) with 3 lines of context (`CONTEXT_LINES`), each hunk header
  reduced to `@@` and the number of the place in the merge base's version that holds the hunk's
  old lines (so moving an edit to another place with the same lines around it changes the key),
  every other line verbatim (whitespace included), plus its mode on both sides; an added file by
  its whole content, a deleted one by the merge base's version, a binary file (a NUL byte or a
  byte sequence that is not UTF-8 on either side, which a UTF-8 reader could not tell apart), a
  symlink or a type change by both sides whole. A blob-to-blob diff has no path, so no
  attribute shapes it; every diff option config could change is pinned (`DIFF_OPTIONS`), the
  user's and the system's attributes files are off, and `GIT_DIFF_OPTS` and `GIT_EXTERNAL_DIFF`
  are removed. Only the repo's own `.gitattributes` and a clone's `.git/info/attributes` still
  shape the blobs (line endings, filters), as they do for every commit; a difference there between
  a laptop and CI can only make a record stale, never current. Locally, before a merge of `main`,
  the base is the old fork point; in CI, after it, the merged `main` commit. Both diffs show the
  branch's hunks; they differ when `main` changed a line inside or within 3 lines of one, and
  rarely also further away (a deletion between two hunks that joins them, a new copy of a hunk's
  old lines above it), and are equal otherwise. So a run or a review goes stale on an edit on the
  branch, a change in the set of its files, a merge of `main` that changes a line inside or within
  3 lines of a hunk, a conflict resolved by hand, or a `main` change to a file the branch deletes,
  a binary file or a symlink. It stays current when `main` moves anywhere else, in other files or
  in other parts of the same file, merged cleanly or not merged yet, so "Update branch" keeps the
  gate green. Three lines are
  what a reviewer is handed (`git diff origin/main...HEAD`, GitHub's PR view): a `main` edit inside
  what the reviewer read asks for a new round, one outside it does not. On 2026-11-22 and 23,
  merges of `main` into ticket branches touched a file the branch also changed 28 times, and each
  made proofs and review stale; under the change key 22 stay current, and the 6 that do not are the
  3 conflicts and 3 edits within 3 lines (the "collisions" tests in
  `tools/lib/change-key.test.mjs` rebuild three of them).
  **What that gives up:** a proof or a review is not repeated when `main` changes another part of
  a file the PR changes, exactly as it is not repeated when `main` changes another file (#155). A
  proof that passed against an older `main` is not re-run by the `evidence` check when `main`
  changes something it depends on away from the branch's hunks, and no reviewer reads the merged
  file again. What still catches a bad combination: `gate-exec` re-runs every proof on the PR head,
  and the ruleset requires the branch to be up to date, so that head contains `main`'s tip and is
  the tree the squash merge produces; the push run on `main` runs only the static gate (#357), and
  a red run there opens a `main-red` issue; a conflict or an edit within 3 lines of a hunk still
  asks for a re-review. A bypass merge does not enforce "up to date": after one the owner runs
  `gh workflow run gate --ref main`, the tests and workflow lint on the merged tree.
  `sourceHash` (the whole tree) is still written and format-checked but
  compared by no Stage 0 check; `packages/core/src/evidence.ts` requires it and accepts an
  optional `changeHash`, which the product keeps as read (#192). `rerun` keeps a run
  byte-identical while its `changeHash` is current and the key a new record gets, its exit code
  and its `--expect-output` verdict match, and rewrites a run without `changeHash` once.
  **Transition (#263):** `gate` judges with `main`'s tools and `review.json` refuses unknown keys,
  so a record holds one key in its existing field. A recorded key is current when it equals the
  change key or the content key of #155 (`branchHash` in `tools/lib/source-hash.mjs`: path and
  blob id of every file the branch changes) computed now. New records (`evidence.mjs run` and
  `rerun`, `node tools/review.mjs hash`) get the change key once origin/main has
  `tools/lib/change-key.mjs`, the content key before, so #263's own PR met the judge it replaces;
  `rerun` rewrites a content-key run once the judge knows the change key. A PR open when #263
  merged keeps its content-key records current until one of its files changes, as before; its
  next `ship` merges `main`, `rerun` writes the change key, and a stale review needs one re-review
  round, recorded with the change key. #269 drops the content key once no open PR holds one.
  **Transition (#155):** a PR is judged by the base's tools, so the PR that introduced
  `changeHash` was judged by `sourceHash` and refreshed its evidence (`rerun --refresh`) right
  before its last `ship`; merged tickets' bundles are never judged again (the check reads only the
  bundle of the branch's issue). A branch started earlier fails the `evidence` check, locally and
  in CI once its next push is judged by the new tools, until its next `ship`, which merges `main`
  and rewrites every run without `changeHash`. Every proof command, local or
  in CI, runs in one normalised environment (`proofEnv` in `tools/evidence.mjs`): the caller's
  environment plus `NO_COLOR=1`, `FORCE_COLOR=0`, `CI=1`, `TRELLIS_EVIDENCE_RUN=1` and
  `TRELLIS_APP_CONFIG=/dev/null/trellis-agent-app.json` (a path that cannot exist, so no proof
  mints an App token, not even from the default config under `HOME`), minus `GH_TOKEN`,
  `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN` and `GITHUB_ENTERPRISE_TOKEN`; the CI checkout
  keeps no credentials (`persist-credentials: false`) and the re-run step gets no token. A run
  passes when its exit code matches and, if it has `expectOutput`, the regex matches its transcript
  without ANSI codes. The bundle layout and its validation live only in
  `tools/lib/evidence-bundle.mjs`; the evidence tool, the gate check and `ticket.mjs coverage` all
  read bundles through it. `GITHUB_HEAD_REF` names the branch only when `GITHUB_ACTIONS=true`.
- **Frozen proof criteria.** The agent that must meet the criteria may not change them silently.
  `ticket.mjs start` writes `.trellis/evidence/<N>/criteria.json` (`schema`, `issue`, `criteria`:
  the `## Proof criteria` section with LF endings, trailing spaces trimmed and boxes unticked;
  `hash`: its sha256; `frozenAt`; `changes`) and commits it; it never overwrites one. `coverage`
  (local, in `ship`, and in `gate` with the base's tools) refuses unless the live issue hashes to
  `hash` or to the last change; `ship --criteria-changed "<reason>"` appends
  `{ at, hash, reason }`, and the PR body's `## Proof criteria` section shows the frozen hash, each
  reason, and the lines removed and added since the freeze. The gate's `evidence` check validates
  the file. **Limit:** the agent can still rewrite the file by hand in a commit; the aim is that
  a change is visible in the PR, not that it is impossible. **Transition:** while the evidence
  module on origin/main does not name `criteria.json` (its allowlist would reject the file), `start`
  freezes nothing and `coverage` accepts a missing file; a branch started before then freezes on
  its next `start`.
- **Summary for the owner.** The owner merges most PRs by hand, so the PR body opens with what he
  needs: `Closes #N`, `## Summary`, `## What you need to do`, `## Changes`,
  `## Risks and deviations`, `## Untested until merge`, and only then the machine sections
  (`## Evidence` and `## Review` each fold their detail into a `<details>` block under a one-line
  count). The agent writes `.trellis/evidence/<N>/summary.md` (skill `work-ticket`, step "Summary
  for the owner"); `lintSummary` in `tools/ticket/summary.mjs` checks its five sections, order,
  sizes, placeholders, HTML comments and closing keywords, and the gate's `evidence` check runs
  it whenever the file exists and requires the file on a ticket branch that the `review` rule
  covers (a non-Markdown change outside `.trellis/evidence/`). `## What you need to do` is never
  the agent's text: `ownerTodos` derives it from `ship`'s plan (files that need a human, the
  ruleset comparison, `autoMerge.enabled`), who opened the PR against `codeOwner` (the author of
  an open PR, else the identity `ship` acts as: the shared login is the owner's own account, so he
  merges through the bypass; the App's bot opens PRs he can approve), the recorded criteria
  changes and the review findings not fixed, and appends the summary's `After merge` steps. A new
  PR gets the to-dos known before the `protected-paths` check and the ruleset are read, and one
  more edit only if the settled plan changes them; an open PR is edited once, after the plan
  settles. The file sits outside `branchHash` and `sourceHash`, so fixing it stales neither the
  review nor the proofs. **Transition:** while the evidence module on origin/main does not name
  `summary.md`, nothing requires it, `ship` refuses one (CI's allowlist would reject it) and
  writes a `## Summary` marked as generated instead.
- **Independent review.** On a ticket branch that changes a file outside `.trellis/evidence/` not
  ending in `.md`, the check `review` requires `.trellis/evidence/<N>/review.json`: a second agent
  (skill `review-pr`) reviewed the diff with `references/checklist.md` (protected since #344, so a
  PR cannot change the rules of its own review without the owner; a branch that changes the
  checklist and needs a review is reviewed with `origin/main`'s copy), and the author recorded its
  verdict and findings and resolved every `blocker` and `major` one (`fixed`, `ticket:#<n>` or
  `wontfix: <reason>`).
  `changedHash` is `branchHash` (`tools/lib/source-hash.mjs`), the value a proof run records as
  `changeHash`: only the branch's own changed files (sha256 over
  `path\0blob-oid\n`, `deleted` for removed files), so a later edit to them, or a merge of `main`
  that changed one of them, makes the review and the proofs stale, while a merge of `main` that
  touched other files does not. `tools/review.mjs` is the one implementation of the record
  (`hash`, `check`, validation, PR-body section). **Limit:** the check proves that
  a review took place on the current diff and that its findings were answered; it cannot prove
  that the review was good, that the reviewer was really a different agent, or that the author
  copied every finding. Those rest on the skill and the human reading the PR's `## Review` section.
- **Red main line.** A failing `gate` run on a push to `main`, a failing `gate`, `gate-exec` or
  `workflow-lint` in a `gate.yml` run dispatched on `main`, and a failing daily or dispatched
  `audit` of `main` (`audit.yml`) open
  a `main-red` issue; `node tools/ticket.mjs next` returns it before any other ticket. Only an
  issue the Actions bot filed counts (`trustedMainRed`): a `main-red` label set by anyone else
  lifts no `start` rule.
- **Harness guard.** `tools/hooks/command-guard.mjs` blocks force-pushes, `--no-verify`, pushes to
  `main`, `core.hooksPath` changes (also via `GIT_CONFIG_*`), ruleset, branch-protection, workflow
  and repository-settings changes, `tools/setup/github.mjs --apply` (the owner's step; also behind
  any runner or wrapper, with an expanded argument or under `xargs`), `gh auth token`, `login`,
  `logout`, `switch`, `setup-git` and `refresh` (also after auth's own value options, after
  options before the group as cobra reads them, or with the group or subcommand built at run
  time), assignments of `GH_CONFIG_DIR`, `TRELLIS_REAL_GH` and the
  GitHub token variables (prefix, also `+=`, `env`, `sudo`, `export`/`declare`; #126), and merges
  through `gh pr merge` or the API, also behind shell keywords, `gh` flags and
  `pnpm exec`/`npx`/`xargs`. It also denies running a
  credential helper by hand (`app-token.mjs git-credential` and `git credential fill`, also behind
  other runners, wrappers, `xargs`, case variants and expanded words where they are run), and
  lets `app-token.mjs exec` run only plain `gh api|issue|label|pr|release|repo|run|search|workflow`
  (no `--jq`, no `--` passing flags to git) and `git fetch|ls-remote|push` (no `--upload-pack`,
  `--receive-pack`, `--exec`), without variables, substitutions or expanded option words, with no
  variable assignment but `TRELLIS_APP_CONFIG`, checked by the same rules and never with a word
  naming `GH_TOKEN`: the child holds the token. Hook input it cannot read is denied. The guard is
  advisory: it runs from the working tree, so the agent it guards can edit it, and it sees only the
  command line: not the scripts a command runs (a quoted command handed to `with-copy.mjs` or
  `evidence.mjs run` is data to it; its parser drops quotes, so quoted text with whitespace counts
  as data, except a brace whose members make up a whole helper call or that opens an option word
  under `exec`; a quote-aware parser is #135), not git hooks or config, and not the
  environment (an editor, pager or ssh variable exported earlier still reaches the child of
  `exec`). The real controls are the base-branch CI checks above, the App identity agents act as
  (no Administration permission, never a bypass actor), the `main` ruleset, and
  `tools/setup/github.mjs`, through which only the owner changes that ruleset (#130).
- **Agent identity.** Agent sessions act as the GitHub App `trellis-ai-workflow-agent` (#29),
  installed on selected repositories only. `tools/identity/app-token.mjs` (Node builtins only)
  reads a config outside the repo (`$TRELLIS_APP_CONFIG`, default
  `~/.config/trellis/agent-app.json`: `appId`, absolute `privateKeyFile`, optional
  `installationId`). The private key is refused when it lies inside the repository or group or
  others can access it (`chmod 600`). It signs a 10-minute App JWT
  ([GitHub: generating a JWT](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app)),
  refuses an installation whose `repository_selection` is not `selected`, and mints an
  installation token narrowed to `policy.board.repo`. The token lives 1 hour
  ([GitHub: authenticating as an installation](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation));
  `tokenSource` caches it in memory only and mints a new one when fewer than 10 minutes remain.
  Nothing is written to disk, and neither key, JWT nor token is printed: `check` prints the App
  slug, installation, repository and expiry; `exec -- <cmd>` puts the token into the child's
  `GH_TOKEN` only; `git-credential get` answers git on a pipe for `https://github.com` alone and
  refuses a terminal; error messages name the endpoint and status. The installation must belong
  to the owner of `policy.board.repo`. `proofEnv` points `TRELLIS_APP_CONFIG` at a path that
  cannot exist, so proofs (local and in CI) cannot mint, and `gate:secrets` finds `ghs_` tokens
  and private-key headers in anything git would commit.
  **Workflows probe** (#130 step 0, recorded on #29): without the Workflows permission GitHub
  appears to judge a newly pushed branch by its tree against the default branch (inferred from
  these two pushes, not documented). As the App, a branch
  `probe/workflows-130` at the commit before #129's merge (no commit of its own, but an older
  `.github/workflows/protected-paths.yml` than `main`) was refused with
  `refusing to allow a GitHub App to create or update workflow … without workflows permission`;
  the same branch with a commit of its own and then `git merge origin/main` (a merge commit whose
  workflows equal `main`'s) was accepted. So a ticket branch cut from an up-to-date `main` that
  merges a newer `main` pushes fine as a new branch; one whose workflow files differ from
  `main`'s does not. Not probed: updating an already pushed branch with a merge that brings in a
  newer `main`'s workflow change (the catch-up's update-branch call, #157, is such an update). The
  owner then grants `Workflows: Read and write` (checklist on #29), after which workflow tickets
  ship as the App too.
- **Ticket tools' identity (#125).** `identity.agent` in `.trellis/policy.json` (`"shared"`, also
  when the key is absent, or `"app"`; both validators accept only these) selects who
  `tools/ticket.mjs` acts as on GitHub; `selectIdentity` in `tools/ticket/identity.mjs` decides per
  command. `TRELLIS_IDENTITY=shared` in the environment is the rollback lever: that one invocation
  acts as the ambient login and says so; any other value is refused. `coverage` always keeps the
  ambient credentials: it is read-only, and in CI only the workflow token exists, no App config.
  `start` and `ship` print `acting as <slug>[bot] (GitHub App <id>)` or
  `acting as the shared login (<reason>)`, and the PR body's `## Identity` section says who pushed
  and opened the PR and whether and by whom auto-merge is armed. Under `shared` every call is the
  one it was before. Under `app` (`tools/ticket/actor.mjs`): every `gh` call except the tracker's
  gets the installation token as `GH_TOKEN`, the other token variables removed; `git fetch`,
  `pull` and `push` get it as an HTTP header through `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_n`/
  `GIT_CONFIG_VALUE_n` (never argv, so neither `ps` nor an error message shows it): the
  credential-helper lists (`credential.helper`, and per URL for `https://github.com/` and each of
  origin's URLs) reset to empty, so no stored login answers a 401, and for the same URLs the extra
  headers reset and set to `AUTHORIZATION: basic <base64 of x-access-token:<token>>`; no prompt, no
  askpass program. git sends only the most specific `http.<url>.extraheader` list for the remote
  URL, and command-line config (`GIT_CONFIG_PARAMETERS`) comes after these entries, so before the
  first such call `git config --get-urlmatch http.extraheader` must show exactly the App's header
  for every origin URL; anything else is refused. Every fetch and push URL of `origin` (`--all`)
  must be an `https://github.com/` URL (an SSH remote would push with the owner's key). git
  subcommands get this by role, so no call site can forget it: `fetch`, `pull`, `push` carry the
  header, `commit` and `merge` name the bot user (`<id>+<slug>[bot]@users.noreply.github.com`,
  from `GET /users/<slug>[bot]`; `start`'s criteria freeze, `ship`'s evidence commit and its merge
  of `origin/main`). The merge call (`gh pr merge`, armed or, in `poll` mode, direct) names no
  author address under any identity (#188): GitHub's merge API takes an address
  (`authorEmail`, "the email address to associate with this merge",
  [GraphQL reference](https://docs.github.com/en/graphql/reference/pulls); `gh pr merge -A` passes
  it through unchanged, [cli/cli#8000](https://github.com/cli/cli/issues/8000)), its merge box offers
  only the merging account's verified addresses
  ([Merging a pull request](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/incorporating-changes-from-a-pull-request/merging-a-pull-request)),
  and on PR #187 it refused the bot's noreply address: "does not have a verified email, which is
  required to enable auto-merging". A squash commit is authored by whoever opened the pull
  request, with every other commit author as co-author
  ([changelog 2019-12-19](https://github.blog/changelog/2019-12-19-improved-attribution-when-squashing-commits/)),
  and the App opens the PRs, so the bot should author the squash commit without an address.
  Unverified until the first PR the App arms and GitHub merges after #188: that the squash
  author is the bot's noreply address, and that an App with no verified address may arm
  auto-merge at all. The tools are
  synchronous, so `tools/identity/sync-token.mjs` runs `appTokenSource`
  (`tools/identity/app-token.mjs`, still the only code that reads the key) in a worker thread and
  waits with `Atomics.wait`: the token stays in the process's memory, cached by `tokenSource` and
  minted anew once fewer than 20 minutes remain (the longest call, `gh pr checks --watch`, runs up
  to 15), and never enters `process.env`, so the gate and evidence runs `ship` starts cannot see
  it. git hands its environment to the pre-push hook, so `.githooks/pre-push` removes every
  `GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n` before it runs the gate. A call that must act as the App
  and cannot (no config, a refused mint, GitHub's 403 other than a rate limit, a 401 for an expired
  or revoked token) is a refusal naming the call and, for a 403, the App permission it needs;
  nothing is retried as the ambient login. Two things stay on the ambient login, stated in the
  output: the `github-project` tracker, because an App cannot use a user-owned Project (the
  `github-labels` tracker acts as the App; "Ticket tracker"), and `coverage`. `ship`'s ruleset
  precheck compares by identity: as the App it leaves out the bypass actors, which an App token
  cannot see, and says so ("Ruleset drift", "Ship precondition").
- **Agent sessions (#126).** `node tools/identity/agent-session.mjs -- omp` and
  `node tools/identity/agent-session.mjs -- claude` start the harness from the repository root;
  run `node tools/identity/agent-session.mjs --check` first (`--check -- <cmd>` starts `<cmd>`
  after a green check). The launcher is tier **convention** (owner decision D2 on #29): it
  prevents accidents, so that a skill's `gh` call, a commit or a push inside the session acts as
  the App, and a broken App path fails instead of falling back to the owner's login. It does not
  stop a process that deliberately runs the real `gh` by absolute path with the default config
  directory, reads the owner's keychain, sets its own git config (`git -c credential.helper=…`)
  or uses an SSH key: tier **isolated** (#132, below), a container with only the App's token
  source, closes that. At start the launcher mints one installation token to learn the App's slug and
  bot user and drops it; the session's environment never holds a token, because a session
  outlives the 1-hour token. The environment, variable by variable:
  - `PATH` starts with `tools/identity/bin`, once; its `gh` runs
    `app-token.mjs exec -- "$TRELLIS_REAL_GH"`, so every call gets a fresh token in its own child.
    `TRELLIS_REAL_GH` is the first `gh` on `PATH` outside that directory (none: the launcher
    refuses). Before anything is minted, the wrapper refuses every `gh auth` subcommand but
    `status`, `--show-token`, and a jq filter that reads the environment (`$ENV` or `env` as a
    word, in any `-q`/`--jq` form, short-flag bundles such as `-iq` included). It finds the group
    and subcommand as cobra does: before them, an option without `=` takes the next word
    (`gh --hostname github.com auth token`, `gh --secure-storage -- auth token`).
  - `GH_CONFIG_DIR` is `~/.config/trellis/gh-agent`, created with mode 700 when a harness starts;
    a `hosts.yml` in it (a stored login) is refused. Without an App config `gh` fails; it never
    finds a stored login.
  - Removed: every `GH_*TOKEN` and `GITHUB_*TOKEN` variable, `GIT_CONFIG_PARAMETERS` (git reads
    it after `GIT_CONFIG_COUNT`, so it could add a helper back) and `SSH_AUTH_SOCK`.
  - git config through `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n`, after the
    entries the environment already declares and never in a config file: `credential.helper` and
    `credential.https://github.com.helper` reset to empty, `http.<url>.extraheader` reset for
    `https://github.com/`, each of origin's URLs and every github.com URL that git's config files
    name in an extra-header key (listed by name, values never read), then the App's helper
    (`app-token.mjs git-credential`, run with the launcher's `node`) for `https://github.com`;
    `GIT_TERMINAL_PROMPT=0` and an empty `GIT_ASKPASS`. A test runs `git credential fill` with a
    home whose git config names owner helpers: none of them is called. git's curl also answers a
    401 from a netrc file before any helper, so a `machine github.com` or `default` entry in
    `$NETRC`, `~/.netrc` or `~/_netrc` is refused.
  - `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`, `GIT_COMMITTER_NAME`, `GIT_COMMITTER_EMAIL` name the bot
    user (`<id>+<slug>[bot]@users.noreply.github.com`); `TRELLIS_APP_CONFIG` is the config the
    launcher used; `TRELLIS_AGENT_SESSION=convention` marks the session for the doctor (below).
  - **SSH:** every fetch and push URL of `origin` (`insteadOf` expanded) must be an
    `https://github.com/` URL, or the launcher refuses and names `git remote set-url`: an SSH
    remote would push with the owner's key. Key files under `~/.ssh` are neither read nor
    blocked.

  `--check` prints one line per finding, never a secret, and creates nothing (not even the config
  directory): the tier and what it does not stop; whether an owner-capable credential is
  reachable by ordinary means (a stored `gh` login in the default config directory, by login and
  storage as `gh auth status` prints them, for example `keyring`; a git credential helper or
  github.com extra headers in git's config files, by scope; a netrc entry for github.com; an SSH
  agent socket; a token variable in the launcher's environment). A probe whose answer it does not
  recognise counts as reachable, never as absent. Then, inside the session, `gh api /user` must
  be refused as an integration, `gh api /installation/repositories` must list exactly
  `board.repo`, git's effective helper must be the App's, and `git ls-remote origin HEAD` must
  succeed. The last line ends `owner-capable credential reachable: yes` or `no`; a reachable
  credential is reported, not failed, because this tier allows it. **Not controlled**, in both
  harnesses: what does not run through the session's environment, such as MCP servers and
  plugins with credentials of their own configuration (a GitHub MCP server with a personal token
  acts as that token's user), and shell start-up files that a harness's shell tool sources
  (Claude Code's Bash tool replays a snapshot of the user's shell configuration): one that
  rebuilds `PATH` puts the real `gh` first, which then finds no login and fails, but one that
  exports `GH_TOKEN` acts as that token's owner. Inside a session `command -v gh` must name
  `tools/identity/bin/gh`. The App's own installation token stays readable to a process that asks
  the wrapped `gh` for it on purpose (a `gh` extension or a shell alias, which run with the call's
  environment): it is the App's, lives at most an hour, and the wrapper refuses the plain forms
  (`gh auth token`, `--show-token`, a jq filter reading the environment). `.claude/settings.json` and
  `.omp/hooks/pre/trellis.ts` need no change: both harnesses hand their shell tools the launched
  environment. Under `identity.agent: shared` the launcher warns that the ticket tools' board
  calls still need the owner's login (#127, #130); sessions started without it are unchanged.

- **Tier isolated (#132).** From a checkout the container cannot write (the primary one, on
  `main`), with a standalone clone beside it,
  `node tools/identity/agent-session.mjs --container --clone <dir> -- pnpm install --frozen-lockfile`
  once, then `node tools/identity/agent-session.mjs --container --clone <dir> -- omp` (or
  `-- claude`) runs the harness in a container (Docker CLI; `--dry-run` prints the `docker run`
  line and creates nothing, `--image <tag>` takes a local image). The image comes from the
  launcher checkout's `tools/identity/container/Dockerfile` (Node 24 base pinned by digest; `git`,
  `gh`, `pnpm` and both harnesses, pinned versions; no credential, no repository), tagged
  `trellis-agent:<hash of the Dockerfile>` and built when missing. The guarantee: the session's
  process tree reaches exactly one credential source, the App's installation token, and nothing
  of the owner's; nothing on the host is writable but the clone.
  - **The launcher never runs the clone.** The container writes the clone, so the host must not
    run anything from it: the launcher's code, `.trellis/policy.json` and Dockerfile come from the
    launcher's own checkout, it calls no git in the clone, and `--clone` is refused when it is or
    holds or lies in that checkout. Starting the launcher from inside the clone would run code the
    container wrote, with the owner's environment and the App key, at the next start.
  - **Mounts:** the clone read-write at its own host path (git's paths stay valid; also the
    working directory) and the token directory read-only at `/run/trellis`; tmpfs for
    `/home/agent` and `/tmp`; a read-only root filesystem, no capabilities,
    `no-new-privileges`, the host user's uid and gid (files in the clone stay the owner's). No home
    directory, `~/.config`, `~/.gitconfig`, `~/.ssh`, SSH agent socket, Docker socket, keychain or
    App key: macOS's keychain is not reachable from a Linux container at all.
  - **Standalone clone only** (owner decision on #132). A linked worktree's `.git` is a file that
    points into the primary checkout's `.git`; git there needs that directory writable, and a
    container that can write it can set `core.fsmonitor`, `core.sshCommand`, `credential.helper`,
    `core.hooksPath`, an alias or a hook that the next `git status` of the owner or of any host
    session runs with the owner's credentials. Nobody reviews `.git/config`, unlike `.githooks/` in
    a PR. So `--container` refuses a checkout whose `.git` is a file (and one with object
    alternates, whose objects lie outside the mount) and names the clone command. Rejected
    alternative: mounting the primary's `.git` with read-only overlays for `config` and `hooks`
    only; `info/`, `worktrees/<n>/config.worktree`, `objects/info/alternates` and other files git
    executes or follows stay writable, so the overlay list would be a deny-list that git's next
    feature outgrows. Cost: a clone and an install per session (`node_modules` is built inside,
    for Linux), no object store shared with the primary checkout, and the ticket flow there is
    `node tools/ticket.mjs start <N>` without `--worktree` (WIP, overlap and status live in the
    issue labels, so nothing needs the primary checkout). Treat the clone as the container's: run
    nothing from it on the host, git included (its `.git/config` may set `core.fsmonitor`).
  - **Token source:** the App key never enters the container. The launcher, on the host and the
    only process that reads the key (through `app-token.mjs`), mints an installation token and
    keeps it in `token.json` in a private directory under the OS temp dir (mode 700, the file 600,
    replaced in one rename), next to an App config `{ appId, tokenFile }` without a key path. It
    mints anew when the token reaches 30 minutes left (a deadline from `expiresAt`, not a poll;
    a failed mint is reported and tried again a minute later) and removes the directory when the
    container ends, also on failure. Inside, `TRELLIS_APP_CONFIG` names that config, and
    `app-token.mjs` reads the token from the file (`tokenFile` instead of `privateKeyFile`; exactly
    one of them), refusing one that expires within the caller's margin; so the `gh` wrapper, git's
    helper and the ticket tools work unchanged. The token is on the host's disk for the session's
    life, readable by the owner's user, which can read the key anyway. The launcher mints before it
    creates the directory; a launcher killed with `SIGKILL` or a crash mid-session leaves the
    directory behind (`trellis-agent-token-*` under the OS temp dir), with a token valid for at
    most an hour.
  - **Environment:** built by the launcher, never inherited: `TERM`, `COLORTERM`, `LANG`,
    `LC_ALL`, the image's `PATH` and the tmpfs home, then the convention session's variables for
    the image's paths (`/usr/local/bin/node`, `/usr/bin/gh`) with `TRELLIS_AGENT_SESSION=isolated`.
    The model providers' API key variables (`ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`,
    `OPENAI_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`) pass by name only, so their values
    never reach `docker`'s argv. No `--env-file`, no `TRELLIS_*` of the host. A harness's own
    stored login (in the owner's home) is not there: give it an API key variable.
  - **Harness inside:** the harness, its shell tool, the stop hook and the command guard all run
    in the container (`.claude/settings.json` and `.omp/hooks/pre/trellis.ts` call `node` on the
    clone's files). A harness outside with a shell inside would leave its own tools on the host.
  - **Not controlled:** the network. The container is on Docker's default bridge: it reaches
    GitHub and the package registry, and any other host, including services the host publishes
    (`host.docker.internal` under Docker Desktop). The Docker CLI cannot restrict egress to a list
    of hosts without a proxy (#354). Also not controlled: an MCP server or plugin the harness is
    configured with inside, and what the clone's files make a reviewer's machine do once a PR
    from it merges (reviewed in the PR as always).

- **Tier doctor (#132).** `node tools/identity/agent-session.mjs doctor` prints the claimed tier
  (`TRELLIS_AGENT_SESSION`: `isolated`, `convention`, else `none`) and one line per observation,
  each read-only and without a secret: container (`/.dockerenv`, `/run/.containerenv`); `gh` first
  on `PATH` is the session's wrapper; the App token source (the launcher's token file, or the key
  and whether it is readable); the git common dir inside the checkout; and the owner's sources:
  token variables other than an installation token (`ghs_`), by name; a stored `gh` login in the
  default config directory (`gh auth status` with `GH_CONFIG_DIR` and token variables unset, by
  login and storage); a readable `gh` `hosts.yml`; a macOS keychain item `gh:github.com`
  (`security find-generic-password` without `-w`, exit code only); git credential helpers and
  github.com extra headers in git's config files; a netrc entry for github.com; an SSH agent
  socket; readable files in `~/.ssh` other than public keys, `known_hosts`, `config` and
  `authorized_keys`, by name, never opened; a Docker daemon (`DOCKER_HOST`, or a socket at
  `/var/run/docker.sock`, `/run/docker.sock`, `~/.docker/run/docker.sock`), which can mount the
  host's files. The last line is
  `doctor: tier <tier>; owner-capable credential reachable: yes|no`, `<tier>` the highest the
  observations support: convention needs the wrapper first and no owner token variable; isolated
  needs that, a container, a readable token file as App source and no readable key, the common
  dir inside the checkout and no owner source. It exits 1, after a line naming every gap, when
  the claimed tier is higher than that; else 0. The verdict is a pure function (`classify` in
  `tools/identity/doctor.mjs`). `--check` stays the convention session's start check. The doctor
  reports from inside the session, whose process can set every variable it reads: it shows a
  session what it can reach, it does not attest the tier to anyone else.

- **Tiers and the levels (K-1, #23).** Proposal for the K-1 criteria, the owner's to confirm
  there: tier isolated is a criterion for auto-merge and for parallel agents (level 3), because
  only there a session cannot act as the owner; tier convention suffices for supervised work,
  where a human reads every PR before it merges. For a criterion, the tier must be attested from
  outside the session (by the launcher, for example in the PR's identity section), not by the
  doctor's own report.

- **Worktrees (#163).** A ticket can live in a linked git worktree of its own, so two sessions
  work two tickets on one machine without sharing a working tree, and the main checkout (the
  owner's) stays on `main` and clean. `node tools/ticket.mjs start <N> --worktree`, run in any
  checkout (normally the main one), uses `<parent>/<name>-worktrees/<N>` beside the main checkout
  (`~/Develop/trellis` → `~/Develop/trellis-worktrees/163`). It refuses, before the identity
  mints and before any network call, when #N's branch is checked out in another worktree (also
  the current checkout) or that directory belongs to something else (a plain directory, a
  worktree on another branch, a registered worktree whose directory is gone), naming it; a
  worktree there on #N's branch or detached is resumed. Then it runs `start`'s refusals but
  "working tree clean", fetches, adds the worktree detached at `origin/main`, runs
  `pnpm install --frozen-lockfile --prefer-offline` in it and the worktree's own
  `node tools/ticket.mjs start <N>` there (which checks out the branch as plain `start` does:
  local, remote, or new from `origin/main`), and prints `worktree: <dir>` and the session line,
  `next: cd <dir> && node tools/identity/agent-session.mjs -- <omp|claude>` (under `shared`, the
  harness alone). If the install or that `start` fails, a worktree it added is removed again
  (`git worktree remove`, never `--force`). Plain `start <N>` refuses too when #N's branch is
  checked out in another worktree, so the single-checkout flow keeps working beside it.
  - **Shared and not shared.** Repository config is shared: `core.hooksPath` is the relative
    `.githooks`, which git resolves in the root of the worktree a hook runs in, so each worktree
    runs its own `pre-push`. Per worktree: `node_modules` (without it every gate check that needs
    a tool is red with `<root>/node_modules/.bin/<tool> not found; run pnpm install in <root>`),
    `.trellis/.cache/` (the stop hook's `stop-state.json` and `blocked-<N>`; `block <N>` writes its
    marker into the worktree that holds #N's branch), and other ignored files. Every tool takes
    `ROOT` from its own file, so evidence, `with-copy.mjs`, the stop hook and the launcher act on
    the worktree they run from.
  - **`ship` in a linked worktree** never runs `git checkout main` (the main checkout has it).
    After `merged:` it removes its own worktree and then the local branch through the main
    checkout (`git -C <main> worktree remove <dir>`, `git -C <main> branch -D <branch>`), as its
    last step; git refuses a dirty or locked worktree, which stays with a line naming it and the
    commands that remove it. The session that ran `ship` there has lost its directory, and with it
    its stop hook and (in Claude Code, which runs it from `$CLAUDE_PROJECT_DIR`) its command
    guard: it ends there, and new work starts in a new session. On the human path the worktree
    stays on the ticket branch (the ticket may need another `ship`), so each stop of a session
    there runs the gate; after the merge, `ship` there again finds the merged PR, marks the
    ticket Done and removes the worktree. No path needs `git worktree prune`. Nothing updates the
    main checkout's local `main`: `start` branches from the fetched `origin/main`, and the owner
    pulls when he wants. In the main checkout `ship` behaves as before.
  - **Parallel work.** `wip.maxInProgress` in `.trellis/policy.json` decides how many tickets may
    be In progress at once: 5 (owner decision of 2026-11-22, #195), so a sixth `start` refuses.
    A ticket worked next to others is started with `start <N> --worktree`, and each session's
    working directory is its ticket's worktree; nothing forces that.
    - **Overlapping Scope (#160).** A ticket is in flight while its issue is open and its Status
      is `In progress` or `In review`: its PR changes its files until it merges, and an In-review
      PR waiting for the owner holds them for hours. `Ready`, `Backlog` (also a ticket parked with
      `block`) and closed tickets occupy nothing. `next` skips a Ready ticket with closed blockers
      whose `## Scope` overlaps a ticket in flight, one line each:
      ``skip #<c> <title>: Scope overlaps #<f> (<status>, <PR URL or "no PR">) on `<a>` ∩ `<b>`[, …][; #<f2> …]``,
      and when it skipped some and none is left it refuses with
      `every Ready ticket with closed blockers overlaps work in flight (skipped: #<c>, …)`; a
      trusted `main-red` issue still comes first, overlap or not. `start` on a Ready ticket that
      is no trusted `main-red` (never on a resume) refuses an overlap before it fetches, branches,
      writes a status or comments: `#<n>'s Scope overlaps work in flight:` and one line per ticket
      in flight, `  #<f> (<status>, <PR URL or "no PR">) on …`; the next step names waiting for
      those merges, `next`, and `start <n> --allow-overlap "<reason>"`. That flag is the only
      override (no environment variable): `start` posts and prints the issue comment
      ``Started with overlapping Scope: #<f> `<a>` ∩ `<b>`[; …]`` / `Reason: <reason>`, and `ship`
      turns the newest such comment by the code owner or by the login that runs `start` (the
      App's bot, or the ambient login under the shared identity) into an owner to-do (whichever
      PR merges second may need another `ship`). `start --worktree` checks in the main checkout
      and hands the flag on to the worktree's own `start`, which comments once.
    - **The overlap rule.** `globsOverlap` in `tools/ticket/scope.mjs`: two globs overlap when
      some path matches both. For the policy's glob subset this is decided by a search over pairs
      of positions in the two patterns, memoised: first over segments (a `**` segment matches zero
      or more segments), then over the characters of two segments (`*` matches zero or more, `?`
      exactly one character other than `/`), with case ignored the way `tools/lib/glob.mjs`'s `i`
      flag ignores it. It is exact except for one corner where it errs towards overlap: a trailing
      `**` also matches zero segments, so `a/**` overlaps `a`. `scopeOverlap` reports
      every overlapping pair of entries except two `shared:` ones: two tickets may append to one
      seam at once, at the price of a merge conflict or a stale review on the second PR, which
      `ship` reports (`merging origin/main failed`, a red `gate:review`). A missing or unparseable
      Scope (on 2026-11-22: prose in 35 of 76 open tickets, 4 of them Ready and 1 In progress;
      none in 20 Backlog tickets) counts as `**`, with a line
      `warning: #<n> has no machine-readable Scope (…); treated as overlapping everything. Rewrite it: gh issue edit <n> -R <repo> --body-file <file>`:
      such a ticket starts only while nothing is in flight, and while in flight it holds every
      other start back. The case table is `tools/ticket/scope.test.mjs`.
    - **Cost.** `next`: one `gh issue list --state open --json number,title,state,body` (the
      bodies of the Ready candidates and of the tickets in flight) instead of one `gh issue view`
      per candidate, and one `gh pr list` only when it skips a candidate. `start` on a Ready
      ticket: one `gh issue list` when another ticket is in flight (none otherwise) and one
      `gh pr list` only when it refuses; `--worktree` checks in both checkouts. `ship` adds
      `comments` to the issue view it makes anyway, plus one `gh api user` under the shared
      identity when an override comment exists. The issue list refuses at 1000 open issues,
      as the label tracker does.
    - **How the orchestrator picks parallel tickets.** Run `next`, start what it names with
      `start <N> --worktree`, and repeat until `next` refuses or the WIP limit does. A skipped
      ticket waits for the named one to merge; `--allow-overlap` only when the owner wants both
      now. A Ready ticket whose Scope is still prose waits for an empty board: rewrite it as
      bullets to run it beside others. With PRs awaiting the owner, run
      `node tools/ticket.mjs keep-current` once he has approved and armed them.
    - **Gates side by side (#200).** Each session runs the whole gate on its own: every stop, the
      pre-push hook, and up to three test-suite runs per `ship` (proof re-run, a whole-gate proof,
      the pre-push gate; #206 cuts that down). vitest alone starts cores − 1 workers per run, so
      outside CI the gate's `test` check passes `--maxWorkers` with half the cores, at least 2
      (`tools/gate/checks/test-workers.mjs`; 5 on the 10-core machine). CI is recognised by
      `GITHUB_ACTIONS=true`, as `tools/lib/git.mjs` does (`CI=true` is set in agent shells too);
      there vitest keeps its default. `TRELLIS_TEST_WORKERS=<n>`, a positive whole number,
      overrides the cap in and outside CI (a lone session on a quiet machine:
      `TRELLIS_TEST_WORKERS=9`); any other value turns `test` red before vitest starts.
      `vitest.config.ts` gives every test and hook 60 s (vitest's defaults: 5 s and 10 s), since
      many of them spawn `git` and `node`. Measured once on 2026-11-22 on the 10-core machine
      beside other agents (load average 10 to 75), each suite's time and the slowest test,
      uncapped → capped: alone 54–57 s → 75–82 s (about 40 % slower); two suites at once
      95 s → 107 s, slowest test 18 s → 10 s; three 128 s → 153–155 s, 23 s → 15 s; four
      197–199 s → 180–182 s, 36 s → 17 s. The other agents' load rose between the uncapped and the
      capped runs of two and three suites, which weighs against the cap there. So the cap trades
      suite time for headroom against timeouts and is faster only from four suites on. What one
      machine carries: four gates' test suites at once, with the slowest test at less than a
      third of its timeout; one fixed 5 s wait in `packages/cli/src/gate/run.test.ts` still fails
      under that load (#210).
      The stop hook's gate has a budget of 150 s (`budgetSeconds` in `.trellis/gate.json`); three
      capped suites at once took 153–155 s (128 s uncapped, at lower load), so a stop while two
      other gates run reports `test` as timed out and every check after it as not run (#209).
      Measured on 2026-11-23 on a ticket-branch copy, the whole hook, two runs each: Stage 0's
      77 s and 100 s, the product's 87 s and 113 s (load average 2 to 11); while the load average
      rose to 65 both used the 150 s, Stage 0's with no check result in its report, the product's
      with `format`, `lint` and `typecheck` green and the rest timed out or not run.
    - **Not yet controlled.** The Scope is the ticket's promise; nothing checks a PR against it
      (#196). A PR that falls behind `main` while `ship` waits is caught up by `ship` unless `main`
      changed one of its files ("Catch-up" under "Code-owner enforcement"), and sessions on one
      machine are not isolated from each other (#132).

- **Rollback.** If the App path breaks: set `TRELLIS_IDENTITY=shared` in the session and start
  sessions without the launcher. The ticket tools then use the ambient login again and say so,
  in their output (`acting as the shared login (TRELLIS_IDENTITY=shared overrides identity.agent "app")`)
  and in the PR body's `## Identity` section. Then the owner authors a PR that sets
  `identity.agent` back to `"shared"` and `tracker.adapter` back to `"github-project"` in
  `.trellis/policy.json` and merges it through the admin bypass ("Merge without waiting for
  requirements to be met"); the ruleset need not be relaxed. The label tracker never wrote the
  Project, so the board's Status of open items is as old as the cutover: set it on the board
  before the next `next`.

## Reference fixtures

V-1 (the `verify-<app>` skill generator) and the web driver (`trellis drive web`) are accepted on
three reference repos: Vite/React, Next.js and Electron (#13). Each lives in its own folder
`fixtures/reference/<name>/`; this section is the shape every one of them keeps, so a new stack
only adds a folder. The Vite/React fixture came first (#161); Electron (#168) and Next.js (#166)
followed.

- **One app, three stacks.** Every fixture is the same small app titled `Trellis reference app`,
  so V-1's results compare across stacks: a counter button (`Count: <n>`); a todo list (labelled
  input `New todo`; Enter or `Add` appends; an empty input shows `Enter a todo first` and adds
  nothing); a `Dark mode` checkbox stored in `localStorage` that survives a reload (the PRD's own
  example, J2 step 1); `console.info("reference app ready")` on start. No network, clock or
  randomness. Each stack adds one thing only it has (Next.js a route handler, Electron an IPC
  call); the Vite app has none.
- **No Trellis hints inside.** No `.agents/`, feature map or `AGENTS.md` in a fixture: V-1 must
  find everything itself. What this repo uses to drive a fixture (a `verify-trellis` driver and
  feature map, such as `reference-vite-react`, `reference-next` and `reference-electron`) lives in
  the skill, outside the fixture.
- **Outside the root workspace.** A fixture has its own `package.json` (private, exact versions,
  the root's `packageManager`), its own `pnpm-workspace.yaml` and its own `pnpm-lock.yaml`. The
  workspace file is what makes the folder its own workspace root: without it, `pnpm install` in
  the folder installs the root workspace instead. The root workspace (`packages/*`) and lockfile
  stay untouched, so fixtures add nothing to the root install, `gate` or `gate-exec`.
- **What needs the owner.** Fixture folders sit inside the agent path `fixtures/**`, but the files
  that decide what a fixture installs need the owner (#216): its manifest
  `fixtures/reference/*/package.json` (the file the `discover` job finds, with the `smoke` script,
  `packageManager` and dependencies), and at any depth every `pnpm-lock.yaml`,
  `pnpm-workspace.yaml` (it can name a pnpmfile and a registry), `.pnpmfile.*` (runs during
  `pnpm install` even with `--ignore-scripts`) and `.npmrc` (pnpm still reads the registry and
  auth from it). The app source, `index.html`, `vite.config.*`, `next.config.*` and `smoke.mjs`
  stay agent paths: the `fixtures` job runs them as PR code with a read-only token that no step
  gets, no secret and no cache, and they cannot change what is installed. No fixture holds another
  protected name (`tsconfig*.json`, `eslint.config.*`, `.gitattributes`, `AGENTS.md`, `CLAUDE.md`,
  `CODEOWNERS`, a folder named `scripts`), so the apps are JavaScript, with browser code and JSX in
  `.jsx` files (root ESLint lints `.js`, `.mjs` and `.cjs` as Node code and skips `.jsx`). Build
  output stays git-ignored, in a folder named `dist/`: the root `.gitignore`, `.prettierignore`
  and ESLint config skip it at any depth, while a `.gitignore` inside the fixture would hide other
  build output from git only (the gate's `format` reads the root `.prettierignore` alone, ESLint's
  flat config no `.gitignore`). A fixture's lockfile is audited by the `audit` job of
  `fixtures.yml`, not by `audit.yml`'s `audit` (see "CI job `audit`" below).
- **Root gate checks need no ignore entry.** `format` checks the fixture (its lockfile is ignored
  at any depth), `lint` sees only the fixture's `.js`, `.mjs` and `.cjs` files (`smoke.mjs`, the
  bundler config, the Next.js route handler, Electron's `main.js`, `preload.cjs` and
  `renderer.js`), `typecheck`, `test` and `boundaries` read only `packages/` and `tools/`,
  `secrets` scans the fixture like any committed file, and `map-drift` sees it through its feature
  map.
- **Install scripts.** The Vite/React fixture installs 20 packages, none with a `preinstall`,
  `install` or `postinstall` script; its native parts (rolldown, lightningcss, fsevents on macOS)
  are optional platform packages. So `pnpm install --frozen-lockfile --ignore-scripts` leaves
  nothing unbuilt. The Next.js fixture's lockfile holds 54 packages over all platforms (22 install
  on macOS), none with such a script or a `binding.gyp` at its root; `@next/swc-<platform>`,
  `@img/sharp-<platform>` and `@img/sharp-libvips-<platform>` are optional platform packages
  (sharp serves `next/image`, unused). A new fixture checks the same before it is added.
- **Next.js offline.** `next build` and `next start` must open no connection beyond the loopback
  interface. Next.js 16.4 makes two network calls by default: telemetry to
  `telemetry.nextjs.org` (off only with `NEXT_TELEMETRY_DISABLED=1`, no config key: `smoke.mjs`
  sets it for every Next.js process and the `fixtures` job sets it too) and a query of npm's
  security advisories on every `next build` (`experimental.agentUpgrade: false` in
  `next.config.mjs`). It also writes an `AGENTS.md` into the app when `next dev` detects a coding
  agent (`agentRules: false`; a protected name and a hint V-1 must not find). `distDir: "dist"`
  keeps the build output under the ignored name above. The fixture has no TypeScript file, so
  `next build` writes no `tsconfig.json` or `next-env.d.ts`. The `reference-next` driver checks the
  build and start part after a local build: no recorded connection, nothing new for git.
- **Smoke contract.** `pnpm --dir fixtures/reference/<name> run smoke` runs `smoke.mjs` at the
  fixture root (Node builtins only): builds if the stack has a build, starts the app on
  `127.0.0.1` on a free port (Vite: `vite preview --strictPort`; Next.js:
  `next start -H 127.0.0.1 -p <port>`), checks that `/` serves HTML containing
  `Trellis reference app` (Next.js: and that `/api/health` answers `{"ok":true}`), stops every
  process it started (also on failure, with a 60 s overall timeout), and prints `smoke ok: <name>`
  as its last line. Without the fixture's install it fails at once with `smoke failed: <name>: …`
  naming the install. It needs no browser. Electron serves no HTTP: its smoke checks the window
  over the Chrome DevTools Protocol instead (**Electron** below).
- **CI job `fixtures`** (`.github/workflows/fixtures.yml`, protected): on `pull_request` and push
  to `main` when `fixtures/reference/**` or the workflow changes, weekly and by hand (runner image
  drift). A `discover` job lists the folders (failing closed on a name that is not lower-case
  kebab-case); `fixtures` runs one matrix job per folder with `fail-fast: false`: checkout without
  persisted credentials, pnpm and Node pinned by the same SHAs as `gate.yml`, no dependency cache,
  `install --frozen-lockfile --ignore-scripts` with the network (pnpm's lockfile verification
  against its supply-chain policies runs there), then the smoke under `xvfb-run`; green only when
  the last line is `smoke ok: <name>`; 10 minutes. It runs PR code (the fixture's packages and
  `smoke.mjs`) and has nothing worth stealing: no secret, no cache, `contents: read` only, and no
  step gets the token. It is advisory, not a required check: a path-filtered workflow never
  reports on a PR that does not touch it, and a required check that never reports blocks the
  merge.
- **CI job `audit`** (`.github/workflows/fixtures.yml`, #266): one matrix job `audit (<name>)` per
  folder the `discover` job lists, so a new fixture is audited without an edit. It runs
  `pnpm --dir "fixtures/reference/$FIXTURE" audit --audit-level high` against the fixture's own
  lockfile, with the same triggers, pinned actions and read-only token (no step gets it) as
  `fixtures`, no dependency step and no cache; 10 minutes. Since #357 a second schedule,
  `cron: "27 5 * * 0,2-6"`, covers the six days the weekly one (`17 5 * * 1`) does not: the audits
  run daily, the smokes (`fixtures`, skipped on that cron by `github.event.schedule`) weekly as
  before; with three fixtures about 4 billed minutes a day. An advisory that does not apply is
  ignored in that fixture's protected `pnpm-workspace.yaml` (`auditConfig.ignoreGhsas`). It fails
  closed with an `::error::` line naming the fixture: a high or critical advisory (non-zero exit
  after pnpm's `Severity:` line) is red with the counts, pnpm's table above naming each package,
  advisory and GHSA link; a non-zero exit without `Severity:` (registry or audit endpoint
  unreachable: pnpm tries three times, up to about 4 minutes when the endpoint hangs, then prints
  `fetch failed`) is red and says there is no report, so no finding; exit 0 without a summary
  line is red. Advisory like `fixtures` and outside `main-red`: an agent PR that touches a fixture
  still sees a red `audit (<name>)` and `ship` stops on it (the merge path waits for every check),
  but only the owner can change what a fixture installs, and a fixture is never shipped, so its
  advisory must not stop the board. The daily runs show advisories published while no fixture
  changes, in the Actions tab only.
- **Proofs and the network.** CI re-runs a ticket's proofs in `gate-exec` without network and
  without a fixture install. So a fixture ticket's proofs check what needs only the root install:
  the lockfile against the manifest with
  `pnpm --dir fixtures/reference/<name> install --frozen-lockfile --lockfile-only --offline --config.trust-lockfile=true`
  (`trust-lockfile` skips the supply-chain re-verification, which needs registry metadata and
  fails offline with `ERR_PNPM_NO_OFFLINE_META`; the specifier check still runs), that the root
  workspace does not contain it, that of its files only the manifest, workspace file and lockfile
  are protected (so a fixture ticket ends with `awaiting human merge`), and that the smoke fails
  closed without an install. Install, build and smoke are proven by the `fixtures` job; the
  browser drives (`node .agents/skills/verify-trellis/scripts/drive.mjs reference-vite-react`,
  `… reference-next`) run locally after the fixture install and are recorded by their feature
  maps' `last_verified`.
- **Electron** (#168). `fixtures/reference/electron/` has no bundler and no build: `main.js` (ES
  module), `preload.cjs`, `index.html`, `renderer.js`, `styles.css`. The window runs with
  `contextIsolation: true`, `nodeIntegration: false` and `sandbox: true`, denies new windows,
  navigation and permission requests, and has a Content-Security-Policy; the page reaches the main
  process only through `window.app.version()` (preload, `ipcRenderer.invoke("app:version")`,
  answered only to the app's own page), its stack-only part.
  Browser code sits in `renderer.js`, so `lint` sees it as Node code: it takes `document` and
  `localStorage` from `globalThis`. Its 13 packages have no install script; Electron's binary is
  no package: `smoke.mjs` runs Electron's own installer when it is missing (the zip of the locked
  version from `github.com/electron/electron/releases`, checked against the `checksums.json` of
  the locked package, unpacked into `node_modules/electron/dist/`), so the download happens in the
  `fixtures` job's smoke step, and a failed download ends the smoke naming
  `pnpm --dir fixtures/reference/electron exec install-electron`. Its smoke serves no HTTP: it
  starts the app hidden (`--hidden`) with `--remote-debugging-port=0` and a temp profile, checks
  the reference behaviour and the IPC answer over the Chrome DevTools Protocol, quits through
  `window.close()` and checks with `ps` that no process of the app is left. No sandbox flag: the
  job's `sysctl kernel.apparmor_restrict_unprivileged_userns=0` step lets Chromium's namespace
  sandbox start on Ubuntu 24.04 and later. The driver `reference-electron` runs the smoke locally.

## Metrics

K-2 (#22). Every K-2 number is aggregated from one table: one row per merged change, read from
git alone by `trellis metrics changes [--ref <ref>] [--github <file>] [--format text|csv]` (core:
`packages/core/src/metrics.ts`, pure; git reads: `packages/cli/src/metrics/`). It works offline
and in any full clone. `trellis metrics summary` (below) aggregates it into daily rows;
`trellis metrics fetch` (below) writes the GitHub snapshot that `--github` reads (flake rate,
lead time and CI minutes, below). The workflow `metrics` runs them once a day on `main` and keeps
the CSVs as artifacts ("Daily metrics run" below).

- **Merged change**: every first-parent commit of `--ref` (default `main`) except the root, in
  merge order. A squash merge and a merge commit are both one first-parent commit whose diff
  against its first parent is the whole PR; a rebase merge counts each rebased commit. `pr`: the
  number of a subject ending in `(#<n>)` or starting with `Merge pull request #<n> from`, else
  empty. `kind`: `revert` when `isRevertCommit` holds (subject `Revert "…"` or a body line
  `This reverts commit <sha>`), else `change`. `merged_at`: the committer date in UTC
  (`YYYY-MM-DDTHH:MM:SSZ`); GitHub sets it to the merge time.
- **Revert target**, first rule that resolves: a body line `This reverts commit <sha>` naming an
  earlier first-parent commit (full SHA or unique prefix); a body line `Reverts <owner>/<repo>#<n>`
  (GitHub's Revert button), the latest earlier change with `pr` `<n>`; a subject `Revert "<s>"`
  (with an optional ` (#<n>)`), the latest earlier commit whose subject is exactly `<s>`. A revert
  none of these resolves is an **unresolved revert**. `reverted_by`: the earliest revert that
  targets the commit and is not itself reverted, so a revert of the revert re-lands it.
- **Evidence**: the bundles `.trellis/evidence/<N>/evidence.json` the commit adds or modifies
  against its first parent. `yes` when at least one, read at that commit, passes
  `parseEvidenceBundle` with its folder listing and every run's `exitCode` equals its
  `expectExit`; `invalid` when bundles changed but none passes; `no` when none changed.
  `evidence_issues`: the passing `N`, ascending, space-separated. `media_evidence`: `yes` when a
  passing bundle has a run artifact of kind `screenshot` or `video`.
- **Totals** (text output): changes, with evidence, with media evidence and reverted count `kind`
  `change` only; unresolved reverts count reverts.

CSV contract (RFC 4180: comma separator, LF line ends, a field quoted only when it holds a comma, a
quote or a line break; header first, rows in merge order). Columns are never renamed, reordered
or removed, only appended; an empty cell means "not measured", never zero:

    merged_at,commit,pr,kind,evidence,evidence_issues,media_evidence,reverted_by,started_at,opened_at,lead_time_hours,ci_runs,ci_flaky_runs,ci_minutes,tokens

Git cannot fill `started_at`, `opened_at`, `lead_time_hours`, `ci_runs`, `ci_flaky_runs` and
`ci_minutes`: they need the GitHub API (a squash merge leaves no branch commits on `main`; CI runs
exist only there); `tokens` has no data source (#256). They stay empty, and the text output ends
with a `not measured:` line saying so. With `--github <file>` a snapshot fills `ci_runs` and
`ci_flaky_runs` ("Flake rate" below), `started_at`, `opened_at`, `lead_time_hours` ("Lead time"
below) and `ci_minutes` ("CI minutes" below); the text then ends with
`not measured: tokens (no data source; see #256)`. Without it the output is as without a
snapshot.

Safety and determinism: the command runs only reading git commands (`rev-parse`, `config`, one
`log`, then one `ls-tree` and one `cat-file blob` per changed bundle) with the pager, replace
objects, signature display, external diff, textconv, fsmonitor and lazy fetch
(`GIT_NO_LAZY_FETCH=1`) off, so it stays offline and no config of the repository it reads can
start a program. Dates are UTC, independent of locale and time zone. A shallow clone is refused
(its history is cut off, so every count would be wrong), and so is a partial clone (reading a
bundle would fetch missing objects from its remote), an unknown ref and a directory outside a git
repository.

### Daily summary

`trellis metrics summary [--ref <ref>] [--until <YYYY-MM-DD>] [--window <days>] [--days <n>] [--min-sample <n>] [--github <file>] [--format text|csv|json]`
(core: `packages/core/src/metrics-summary.ts`, pure; reader: `readSummary` from
`packages/cli/src/metrics/index.ts`, the one function the command and `trellis level` (K-1, #23)
call, so both see the same numbers). Defaults: ref `main`, until today in UTC, window 30, days 1,
min-sample 1, format text.

- **Rows**: one per UTC day from `until − days + 1` to `until`, oldest first; every day has its
  row, also one without merges. The row for day `D` covers the merged changes whose `merged_at`
  lies from `D − window + 1` 00:00:00Z to `D` 23:59:59Z, both included; a change merged after
  `D` never counts for `D`.
- **Counts**: `changes` (`kind` `change`) in the window; `reverted`, those of them that stand
  reverted at the end of `D`: a revert of it merged on or before `D` that is not itself reverted
  by then (so a revert after `D` does not count for `D`, and a re-land after `D` does not undo
  it; `reverted_by` of the change table shows only the final state); `reverts_unresolved`,
  unresolved reverts merged in the window; `evidence_changes` and `media_evidence_changes`,
  changes with evidence `yes` and media evidence `yes`.
- **Rates**: `revert_rate`, `evidence_share`, `media_evidence_share` are the count over
  `changes`, rounded half up to four decimals from the exact fraction (computed in whole numbers).
  A rate whose denominator is below `--min-sample` is empty, never `0`; with the default 1 that
  is a window without changes. Later rates (`flake_rate`) apply the same minimum to their own
  denominator, and the lead-time percentiles to `lead_time_n`.
- **Options**: checked before git is read, each refusal naming the option: `--until` a real date
  from 1970-01-01 on; `--window` and `--days` whole numbers from 1 to 3660; `--min-sample` a whole
  number from 1 to 9007199254740991 (`Number.MAX_SAFE_INTEGER`); `--format` one of the three. Then
  the refusals of `metrics changes`.
- **Formats**, all rendered from the same computed rows: `csv` under the contract header below
  (rules as above; rates with exactly four decimals); `json`
  `{"schema": 1, "ref": "<full sha>", "min_sample": <n>, "rows": [...]}` with two-space indent,
  each row keyed by the CSV columns in their order, numbers as numbers, `null` for an empty cell;
  `text`, a block per day with each rate and its fraction, the reason of an empty rate, and one
  `not measured:` line per empty group.

CSV contract of the summary; columns are never renamed, reordered or removed, only appended:

    date,window_days,changes,reverted,reverts_unresolved,revert_rate,evidence_changes,evidence_share,media_evidence_changes,media_evidence_share,ci_runs,ci_flaky_runs,flake_rate,lead_time_n,lead_time_p50_hours,lead_time_p90_hours,ci_minutes,ci_minutes_per_change,tokens_per_change

The groups from `ci_runs` on are empty until a GitHub snapshot fills them: flake rate (`ci_runs`,
`ci_flaky_runs`, `flake_rate`; "Flake rate" below), lead time (`lead_time_n`,
`lead_time_p50_hours`, `lead_time_p90_hours`; "Lead time" below) and CI minutes (`ci_minutes`,
`ci_minutes_per_change`; "CI minutes" below), each filled with `--github`; `tokens_per_change`
has no data source (#256). A ticket that fills a group sets its columns in `summaryRows`, its
decimals in `SUMMARY_DECIMALS`, and its text line in place of the `not measured:` line
(`SNAPSHOT_LINES` for a group a snapshot fills).

### GitHub snapshot

`trellis metrics fetch [--repo <owner/name>] --since <YYYY-MM-DD> [--out <file>] [--api-url <url>]`
(core: `packages/core/src/github-snapshot.ts`, the schema, and `github-snapshot-api.ts`, the
mapping of API responses, both pure; HTTP: the client in `packages/cli/src/github/`, the only
product code that talks to the network). Flake rate, lead time and CI minutes need data git does
not have: a squash merge leaves no branch commits on `main`, and CI runs exist only in the
GitHub API. This command copies that data into one file; every computation reads the file, so
the numbers stay reproducible offline and in proofs.

- **Token**: `GITHUB_TOKEN`, else `GH_TOKEN`, from the environment, with read access to pull
  requests, Actions and contents (in a workflow:
  `permissions: { contents: read, pull-requests: read, actions: read }`). The CLI never creates
  or looks one up, never runs `gh`, never prints or writes it, and sends it only in the
  `Authorization` header to the origin of `--api-url` (default `https://api.github.com`): fetch
  follows no redirect itself; the command follows one on the same origin (at most 3 in a row) and
  refuses one, or a `Link` next page, on another origin. `--api-url` must be https, or plain http
  on `127.0.0.1`, `localhost` or `[::1]` (a local stub); anything else is refused before the
  token is read.
- **Calls**, one at a time: GraphQL `pullRequests(states: MERGED)` by update time, newest first,
  100 per page, until a page's last PR was updated before `--since` (a merge updates a PR);
  `GET /repos/{o}/{r}/actions/runs?created=>=<since>T00:00:00Z&per_page=100` paged by the `Link`
  header, and when GitHub counts more than 1000 (its cap per query) one listing per UTC day from
  the fetch's own day back to `--since` (a single day above 1000 is refused, naming it);
  `GET …/actions/runs/{id}/attempts/{k}` for every earlier attempt of a re-run; then
  `GET …/actions/runs/{id}/jobs?filter=all&per_page=100` (paged by `Link`) for every finished run
  (every attempt has a conclusion) without jobs yet, newest run first: one call per run, the bulk
  of a fetch. This repository on 2026-11-23, since 2026-11-17: 82 merged PRs and 398 runs, two
  re-run: 1 + 4 + 2 = 7 calls before the jobs, 398 jobs calls, 405 in all. A first fetch over 30
  days at about 70 runs a day (2100 runs, so one listing per day): about 5 GraphQL pages + 32
  listings + some 10 to 20 attempts + 2100 jobs calls, about 2150, more than the 1000 requests an
  hour the Actions `GITHUB_TOKEN` gets per repository (5000 for a user token): it takes three
  runs of the command an hour apart. A daily fetch into the same file then needs 5 + 32 + about
  70 jobs calls (computed from these counts, not measured).
  Known limit: a merged PR on a later page that is updated while the pages are read (a comment,
  its branch deleted) moves to the first page and is missed by that fetch; the next fetch has it.
  A single page (up to 100 PRs updated since `--since`) cannot miss one.
- **Reuse**: when `--out` already holds a valid snapshot of the same repository (names compared
  case-insensitively), a run finished there with jobs that the listing names at the same latest
  attempt, finished, is taken from there with its attempts and jobs, without a call: a finished
  run's jobs never change. Fetched again: a new run, a run unfinished there (its jobs still
  change), a run without jobs there (an older snapshot, or a rate limit), a run re-run since (a
  later attempt). A file at `--out` that is not JSON, breaks the schema or is of another
  repository is not reused and is replaced; the output says `reused <n> runs` and why.
- **Errors** exit 1 with `metrics fetch: <METHOD> <path>: <status> <message>` (on 401 and 403
  also the access needed), name the call and key path of a response without the expected fields,
  and leave an existing snapshot as it was. A **rate limit** (429; 403 with no requests left or a
  `retry-after`; GraphQL `RATE_LIMITED`) on the PR list, a runs listing or an attempt stops the
  command at once, without retry, naming the reset time. When the PR list and whole UTC days of
  runs were complete (per-day mode only), it writes them with `since` set to the oldest complete
  day and says to run again after the reset for the full range; otherwise it writes nothing. A
  single listing proves no day complete before it ends: GitHub does not document the order of the
  run list. A rate limit on a **jobs** call stops only the jobs calls, never retried: the snapshot
  is written with every run, those not reached without `jobs`, the command prints
  `rate limit reached: <n> runs without jobs; fetch again after <reset, UTC>` and exits 0; the
  next fetch into the same file reuses what it got and continues. A job listing that is not final
  (a job without a start or end, a job of an attempt the listing did not name) adds no jobs to
  that run at all; a job listed again with the same name, start and end (one a "re-run failed
  jobs" attempt took over) is kept once, at its first attempt. Any other error of a jobs call (a
  5xx, a 404 for a run deleted after it was listed) exits 1 and writes nothing, like every other
  call, so the calls made so far are spent for nothing.
- **Snapshot**, schema 1, validated on read by `parseGithubSnapshot` (strict: an unknown key, a
  missing one and a wrong value are named by key path):

      { schema: 1, repo: "<owner>/<name>", since: "YYYY-MM-DD", fetchedAt: "<UTC instant>",
        pulls: [{ number, headRefName, headSha, createdAt, mergedAt, mergeCommit, firstCommitAt }],
        runs: [{ id, workflow, event, headSha, headBranch, createdAt,
                 attempts: [{ attempt, conclusion, startedAt,
                              jobs?: [{ name, startedAt, completedAt }] }] }] }

  `pulls` holds every PR merged from `since` 00:00Z to `fetchedAt`, sorted by `number`;
  `headSha` is the PR's head commit at merge, `mergeCommit` the commit on the base branch (null
  if GitHub has none), `firstCommitAt` the author date of the PR's first commit (null without
  one). `runs` holds every workflow run created in that range, sorted by `id`; `workflow` is the
  workflow file's path, `headBranch` null for a run without a branch; `attempts` are 1 to n in
  order, `conclusion` null while one runs. `jobs` is optional, so the schema stays 1 and a
  snapshot written before jobs were fetched still parses; a run has it on every attempt or on
  none (`runs.<i>.attempts: must have jobs on every attempt or on none`), and only when every
  attempt has finished; a job's `startedAt` and `completedAt` are timestamps (a wrong one is
  named by its path, `runs.0.attempts.0.jobs.0.completedAt`). Schema 2 was not needed: no key
  changed meaning, and an old reader of schema 1 would refuse the new key rather than misread it.
  Keys are written in this order with two-space indent, jobs by start, then end, then name, so two
  fetches of the same data differ only in `fetchedAt`; the file is written to a temp file and
  renamed. GitHub clears a run's `pull_requests` once the branch is deleted, so readers match runs
  to PRs by `headBranch`/`headSha` and the PR's `headRefName`/`headSha` and time range, never by
  that field.

- **Personal data**: no logins, names or e-mail addresses are requested or stored. The file does
  hold branch names, commit SHAs and when commits and runs happened, so by default it is written
  to `.trellis/.cache/metrics/github.json` at the repository root, which git ignores; share or
  commit it only on purpose.

### Flake rate

`--github <file>` on `metrics changes` and `metrics summary` (core:
`packages/core/src/metrics-ci.ts`, pure; reading and checking the file:
`packages/cli/src/metrics/snapshot.ts`). PRD: re-runs that turn green without a code change,
divided by all runs; above 2 % it blocks promotion (level 2, "Maturity levels").

- **Reading**: the file (a path from the working directory) is parsed by `parseGithubSnapshot`
  before git is read. A missing or unreadable file, invalid JSON or a schema violation exits 1
  with nothing on stdout (a violation: one line per problem, key path first). A snapshot whose
  `repo` differs from the GitHub repository of the `origin` remote (compared case-insensitively)
  exits 1 naming both; without such a remote it is accepted. Text output starts with
  `github snapshot: <repo> from <since>, fetched <fetchedAt>` (plus
  `; not compared: no GitHub origin remote`). Offline: the command never calls GitHub.
- **Counted attempt**: an attempt with conclusion `success` or `failure` of a run whose `event`
  is `push`, `pull_request` or `merge_group` (`CI_EVENTS`). Cancelled, skipped, timed-out and
  unfinished attempts are not counted; `pull_request_target` runs are left out (they run the base
  branch's workflow; here `protected-paths`, red by design whenever a PR touches a protected
  path), and so are `schedule`, `workflow_dispatch` and the like (they belong to no change).
  Since #357 a push to `main` runs only the static `gate` job of `gate.yml`, and `audit` runs in
  its own path-filtered workflow: a flaky test or proof shows only in pull-request attempts, and
  a push attempt, still counted, can flake only in the static checks. The sample of flake-prone
  attempts gets smaller (on 2026-11-23, 84 of the 126 successful `gate.yml` attempts ran the
  tests), not the count of attempts.
- **Flaky attempt**: the counted attempts of the runs with the same `workflow`, `event` and
  `headSha` are put in the order they ran (run `createdAt`, run `id`, attempt number); a
  `success` right after a `failure` in that order is flaky: a re-run attempt of the run, or a
  later run of the same commit. Uncounted attempts in between are skipped, so failure, cancelled,
  success is one flake; failure, success, success is one, not two.
- **Day** of an attempt: the UTC day of its `startedAt`, the run's `createdAt` when null.
- **Summary**: `ci_runs` = counted attempts in the window, `ci_flaky_runs` = the flaky ones,
  `flake_rate` = `ci_flaky_runs / ci_runs` (four decimals; empty below `--min-sample` counted
  attempts, always for none). A window that starts before the snapshot's `since` or ends after
  the UTC day of its `fetchedAt` leaves all three empty, and the text says
  `not measured: flake rate (the snapshot starts <since>)` or `(the snapshot ends <day>)`. Text
  prints `flake rate 0.2857 (2 of 7 CI attempts)` or `-` with why.
- **Changes**: a change's PR is the snapshot PR whose `mergeCommit` is its commit, else the one
  whose `number` is its `pr` (`pullOfChange`). Its runs are those on the PR's `headRefName`
  created from the PR's `createdAt` to its `mergedAt`, both included (`pullRuns`): GitHub empties
  a run's `pull_requests` once the branch is deleted, so branch and time are the link, and the
  window keeps out runs of an earlier PR from a reused branch; push runs on `main` after the
  merge (`headSha` = `mergeCommit`) are not among them. `ci_runs` and `ci_flaky_runs` count their
  counted and flaky attempts; a change without a PR, or whose PR was created before the
  snapshot's `since` (its early runs are missing; `pullCovered`), stays empty. Text appends
  `ci_runs=<n> ci_flaky_runs=<n>` (`-` when empty) to each line.
- **Known limits**: a failure nobody re-runs is no flake by this definition (a red run fixed by a
  new commit is invisible), nor is a flaky test that passed the first time; a flake whose failed
  attempt lies before the snapshot's `since` is missed; local gate runs (stop hook, pre-push) are
  recorded nowhere, so only CI flakes count.
- **For lead time and CI minutes**: `ciData` digests a snapshot once; `pullOfChange`, `pullRuns`
  and `pullCovered` are the matching every per-change number uses, and `ciGap` the coverage rule
  of every summary window.

### Lead time

`--github <file>` on `metrics changes` and `metrics summary` (core:
`packages/core/src/metrics-lead-time.ts`, pure). PRD: "Durchlaufzeit", from the start of the work
on a change to its merge.

- **Start**: the author date of the first commit of the change's PR (`firstCommitAt` of the
  snapshot), or the PR's `createdAt` when that is earlier: a first commit dated after the PR
  opened means its history was rewritten after opening (a force-push), and the work existed when
  it opened. In this repository the first commit is the one `ticket.mjs start` makes
  (`chore(evidence): #<N> freeze proof criteria`), so the start of the ticket. Git alone cannot
  give it: a squash merge leaves no branch commit on `main`.
- **Changes**: a change (`kind` `change`; reverts count for neither table) with a snapshot PR
  matched as for the flake rate (`pullOfChange`; no `since` rule: the PR's own dates are all it
  needs). `opened_at` is the PR's `createdAt`, `started_at` the start, and `lead_time_hours`
  `merged_at − started_at`: whole seconds (a fraction of a second is dropped), then hours rounded
  half up to one decimal in whole numbers (`⌊(s + 180) / 360⌋ / 10`), so every platform prints the
  same digits. Empty without a PR or a `firstCommitAt`; a negative value (a start after the
  change's `merged_at`: a PR matched by number to an older commit, or clock skew) is left empty
  and counted as skipped. Text appends `lead_time_hours=<h>` (`-` when empty) and the line
  `lead time: <m> of <n> changes; <p> without a snapshot PR, <f> without a first commit, <s> skipped (started after the merge)`.
- **Summary**: `lead_time_n` counts the changes of the window (by the UTC day of `merged_at`, as
  every other column) that have a lead time; `lead_time_p50_hours` and `lead_time_p90_hours` are
  nearest-rank percentiles of their lead times: the value at rank ⌈p·n/100⌉ (at least 1) of the
  values sorted ascending, never an interpolation, so p50 of two values is the lower one and p50
  of four the second; one decimal. Both are empty when `lead_time_n` is below `--min-sample`
  (always for 0). A window the snapshot does not cover (`ciGap`) leaves all three empty, and the
  text says `not measured: lead time (the snapshot starts <since>)` or `(the snapshot ends <day>)`.
  Text prints `lead time p50 16.2 h, p90 21.5 h (2 of 3 changes)` (changes with a lead time of
  all changes) or `-` with why.
- **Known limits**: the author date is set by the client and survives rebases, so a branch built
  on an old commit looks older than it is; the time a ticket waits in the backlog is not lead
  time. Measured from the API on 2026-11-22 (orientation): first commit to merge over 71 PRs p50
  0.8 h, p90 8.8 h; PR opened to merged p50 0.3 h, p90 8.3 h (`ship` opens the PR at the end, so
  the owner's merge wait makes up most of p90).

### CI minutes

`--github <file>` on `metrics changes` and `metrics summary` (core:
`packages/core/src/metrics-ci.ts`, pure; the jobs come from `metrics fetch`,
`packages/cli/src/metrics/jobs.ts`). PRD: cost per merged PR is "tokens plus compute"; this is the
compute part, and only the compute that ran on GitHub Actions. Tokens have no data source (#256):
`tokens` and `tokens_per_change` stay empty.

- **CI minute**: runner time, not billed time. A job counts `completedAt − startedAt` in whole
  seconds (a fraction of a second is dropped; a job that completed before it started counts 0);
  the seconds are summed over every job of every attempt of the runs counted, then turned into
  minutes rounded half up to one decimal in whole numbers: `⌊(2s + 6) / 12⌋ / 10`, and per change
  `⌊(2s + 6n) / 12n⌋ / 10` for `n` changes. Jobs of one run that run in parallel all count, so
  runner time can exceed a run's wall-clock time; the time a job waits for a runner does not
  count. These are not GitHub's billed minutes: GitHub bills private repositories per job rounded
  up to the whole minute and weighted by the runner's operating system, and the jobs listing
  carries no billed figure, so billed minutes are not available from this data.
- **Changes**: `ci_minutes` of a change sums the jobs of the runs of its PR, matched as for the
  flake rate (`pullOfChange`, `pullRuns`, `pullCovered`), but every event and workflow counts: a
  `pull_request_target` run (here `protected-paths`, red by design) still costs compute. The push
  run on `main` after the merge (`headSha` = `mergeCommit`) is not among the PR's runs and not
  added: the ticket defines a change's runs as #253 matches them, and that run checks `main`, not
  the PR; it counts in the summary's `ci_minutes` of its day. Empty when `ci_runs` is (no PR, or
  one created before `since`), when the snapshot holds no job data at all, and when one of the
  PR's runs lacks job data (unfinished, or not fetched before a rate limit): never a part. Text
  appends `ci_minutes=<m>` and the line
  `ci minutes: <m> of <n> changes; <p> without their runs in the snapshot, <j> with a run without job data`;
  for a snapshot without any job data
  ``not measured: ci_minutes (the snapshot holds no job data; write it again with `trellis metrics fetch`)``.
- **Summary**: `ci_minutes` sums every job of the snapshot that started in the window (by the UTC
  day of its `startedAt`), whatever its branch, event or workflow, so the compute of PRs that
  were never merged, of `main` and of scheduled runs is part of the cost; `ci_minutes_per_change`
  divides it by `changes` (empty below `--min-sample` changes, always for none). Both are empty
  when the snapshot does not cover the window (`ciGap`), holds no job data at all, or has a run
  without job data with an attempt that started in the window or the day before it (the day of
  its `startedAt`, else the run's `createdAt`; jobs start after their attempt, so a run started
  late the day before can have jobs in the window): an undercount would look like a saving. Text
  prints
  `CI minutes 53.1, per change 53.1 (1 changes)`, `per change -` with why, or
  `not measured: CI minutes (<why>)` (`ciMinutesGap`).
- **Known limits**: a job is counted on the day it started, so one that started on `since` of a
  run created the day before is missing; a run without job data whose jobs start more than a day
  after its attempt (a job waiting for an approval) can leave a later window a partial sum; local
  gate runs (stop hook, pre-push) and self-hosted machines outside Actions are recorded nowhere.
  Orientation from 2026-11-22, run wall-clock
  times rather than job times: p50 5.4 min, p90 14.7 min of workflow time per merged PR, 460 min
  in all.

### Daily metrics run

`.github/workflows/metrics.yml` (job `metrics`, protected) is PRD K-2's daily update with CSV
export for this repository. Once a day (`cron: "37 5 * * *"`, after `ruleset-drift`) and by hand
(`gh workflow run metrics`) it writes the K-2 CSVs of `main` and keeps them as the run's artifact.
Nothing is committed: a daily commit to `main` would need a PR and a merge every day, or a bypass.

- **Only merged code**: triggers `schedule` and `workflow_dispatch` only (scheduled runs come from
  the default branch); the job runs only when `github.ref` is `refs/heads/main` (a run dispatched
  on another branch is skipped), checks out `main` with `fetch-depth: 0` (the metrics read the
  whole first-parent history) and `persist-credentials: false`, installs with
  `pnpm install --frozen-lockfile --ignore-scripts`, and runs every command from that checkout's
  source CLI (`node packages/cli/src/bin.ts metrics …`). Actions pinned by commit SHA, no
  dependency cache, `timeout-minutes: 15`, concurrency group `metrics` without cancelling.
- **Token**: permissions `contents: read`, `actions: read`, `pull-requests: read`, what
  `metrics fetch` needs, nothing that writes. Of the commands, only the fetch step's get the token
  (in its `env`); the CSVs are computed offline afterwards. The actions use it as their default
  input (`actions/checkout` clones with it and does not keep it).
- **Output**: `summary.csv` and `summary.json` (`metrics summary --window 30 --days 30`) and
  `changes.csv` (`metrics changes`, every change up to the run), with `--github` when a snapshot
  exists. The rows end with the last day the snapshot holds completely, which the wrapper below
  writes as the fetch step's output `until`: the day before the snapshot's `fetchedAt`, and never
  later than yesterday. After a fetch today that is yesterday (the run's own day is not over, and
  the run itself is a run of that day without job data, which would empty the CI minutes of every
  window holding it); when a rate limit left an older snapshot, the day before that one was
  fetched, since it holds its own day only up to the fetch and `ciGap` would count the day as
  covered; without a snapshot, yesterday. The CSVs are uploaded as artifact `metrics-<run day>`
  with `retention-days: 90` (the repository's artifact retention setting caps it). Actions keeps
  run records and logs only for a limited time, so these artifacts are the history. A step
  compares the first line of each CSV with its contract header above, and checks that
  `summary.json` holds 30 rows, and fails the run on a difference. The owner sees the run under
  Actions → metrics: the job summary shows any rate-limit note and, after the upload, the latest
  row (the 30 days ending with `until`, `metrics summary --window 30`, text); the CSVs are under
  the run's Artifacts.
- **State from day to day**: the snapshot (`$RUNNER_TEMP/metrics/github.json`) is restored with
  `actions/cache/restore` (key `metrics-snapshot-<run id>-<attempt>`, restore key
  `metrics-snapshot-`: the newest entry of `main`'s cache scope) and saved with
  `actions/cache/save` right after the fetch whenever the file exists, also when a later step
  fails. So each fetch reuses the finished runs of the day before and fetches only new jobs
  ("GitHub snapshot", reuse). The snapshot is not uploaded: it holds no logins, but branch names,
  SHAs and timestamps, which anyone with read access can already list; any workflow run of the
  repository can restore the cache entry. Cold start, and after GitHub evicted the entry (unused
  for 7 days, or the oldest beyond the repository's cache limit): no file, so the fetch starts
  over from `--since`, 60 days back so each of the 30 rows has its whole window.
- **Rate limit**: the fetch step runs `tools/ci/metrics-fetch.mjs -- <fetch command>`, which
  passes the output through and judges it. A complete fetch, and one GitHub's rate limit stopped
  (jobs calls: exit 0 with `rate limit reached: …`; PR list or a runs listing: exit 1 whose first
  line says `rate limit reached after`), keep the step green; the latter print a `::warning::`
  and add a note to the job summary that says what the next run does: fetch the missing jobs,
  fetch the rest of a shortened snapshot, fetch again, or start over when there is no snapshot. A
  stop in a day's listing (more than 1000 runs since `--since`) writes a snapshot of only the
  newest complete days; when the restored one starts earlier and was fetched less than two days
  before, the wrapper puts that one back, so the cache does not trade it for fewer days and the
  next fetch still reuses its jobs; an older one gives way, so repeated stops still move the
  snapshot forward. Columns the snapshot does not cover, or whose runs lack job data, stay empty
  meanwhile. Any other failure, or exit 0 without the `fetched` line, fails the step. The Actions
  token gets 1000 REST requests an hour per repository: a fetch here since 2026-11-17 (about 500
  runs) fits into one run; a cold start once 60 days hold about 4200 runs (70 a day) needs about
  4300 calls, so about five daily runs, after which a daily fetch needs about 140 (5 GraphQL
  pages, 60 day listings, about 70 jobs calls; computed, not measured).
- **Known limit**: that budget is shared with every workflow of the repository. A cold start
  spends the whole hour, so `protected-paths` (REST with the workflow token) can fail on a pull
  request in that hour; re-run it after the reset. #288 adds a call budget to the fetch.
- **Tests**: `tools/ci/metrics-fetch.test.mjs` runs the wrapper around the real CLI against a
  local API stub (complete, rate limit in the jobs calls, in the PR list with and without a
  snapshot, in a day's listing with and without a longer snapshot, 401, exit 0 without its
  `fetched` line); `tools/ci/metrics-workflow.test.mjs` reads the workflow file and
  checks the triggers, both permission blocks, the pinned actions, that the token appears once
  and only in the fetch step's `env`, the checkout, concurrency, time limit, cache keys and the
  artifact, and runs the check step's script on good and on wrong files. The workflow runs only
  after merge, so these are how a change to it is judged.

## Maturity levels

Assumed, confirm in K-1. Derived from the PRD text; the PRD's level graphic is not in this repo.

| Level | Name     | Criteria                                                                          | Unlocks                                         |
| ----- | -------- | --------------------------------------------------------------------------------- | ----------------------------------------------- |
| 0     | Verified | the verify skill ran end to end; first PR with evidence merged                    | –                                               |
| 1     | Guarded  | presets in baseline mode; stop gate and required checks active                    | –                                               |
| 2     | Proven   | evidence share ≥ 90 %; ≥ 1 correction class enforced as a check; flake rate < 2 % | –                                               |
| 3     | Parallel | revert rate ≤ 2 % over 30 days                                                    | auto-merge on a path allowlist, parallel agents |
| 4     | Factory  | –                                                                                 | signal automations, release fuzzing             |

- **Promotion:** Trellis proposes it once all criteria hold over the stated period; the tech lead
  confirms.
- **Demotion:** back to level 2 when the revert rate over 30 days exceeds the threshold or the flake
  rate rises above 2 %. Auto-merge switches off immediately.
- **Override:** admins only, recorded in the audit log, expires after 14 days. This repo records an
  override as an entry of `overrides` in `.trellis/policy.json`: `rule` (what it overrides),
  `grantedBy`, `grantedAt`, `until`, `reason` and `see` (where the procedure that replaces the rule
  is written). Both policy readers (`parsePolicy` in `core/src/policy.ts` and Stage 0's
  `tools/lib/policy.mjs`, pinned together by `fixtures/policy/cases/`) refuse an entry without
  `until`, one that ends on or before `grantedAt`, and one that ends more than 14 days after it. No
  check fails once `until` has passed: a verdict that depends on the date would turn the same
  commit red with the calendar; a ticket removes the entry. `autoMerge.override` predates the list
  and does not expire ("This repo vs. the product").
- **Scope:** the level applies per repo. Protected paths stay with humans at every level.

## This repo vs. the product

This repo runs Trellis on itself, with six deliberate differences; the last one is temporary.

- **Auto-merge override.** This repo auto-merges PRs without protected paths from day 1 instead of
  from level 3; the override in `.trellis/policy.json` (`autoMerge.override`) does not expire.
  Turn it off with `autoMerge.enabled: false`. Revisited by the ticket "K-1 `trellis level` with
  criteria and measured values", which measures this repo's actual level.
- **Solo preset with an admin bypass.** Agents act as the App `trellis-ai-workflow-agent[bot]`
  through the `github-labels` tracker (#130; the tools no longer write the board `AlxBiermann/1`,
  only its built-in "Item closed → Done" still runs). The `main` ruleset requires one approval and the
  code owner's review (#129): the `protected-paths` job's bot approval fills the count for PRs
  that need no human, the owner approves the App's protected PRs as code owner and merges them,
  and he merges protected PRs he authored himself through the pull-request-only admin bypass.
  Such a merge may be behind `main` or skip failed checks, and a push to `main` runs only the
  static `gate` (#357), so after it he runs `gh workflow run gate --ref main` (the full set on
  the merged tree; a red run opens a `main-red` issue). A
  team keeps `bypass_actors: []`. Until the owner's token is out of the sessions' reach (#132), an
  agent that bypasses the launcher on purpose can still use it ("Still exposed").
- **Stage 0 tools.** The gate and evidence tooling are hand-written scripts in `tools/`, not the
  product CLI. Superseded step by step by the ticket "Self-host: replace Stage 0 scripts with
  promoted CLI" (#25), which removes `tools/gate` and `tools/evidence.mjs` in human-merged PRs.
  The stop hooks already run the product's `trellis hook stop` from the vendored bundle (#246);
  `tools/hooks/stop.mjs` stays only as their entry.
- **Protected instruction surface.** On the owner's decision of 2026-11-18 (#55), the files that
  instruct every later agent session and the lockfile that decides what the gate's tools are need a
  human merge: `AGENTS.md`, `.agents/skills/*/SKILL.md`, every `**/scripts/**` folder (skill
  helpers, package scripts), and `pnpm-lock.yaml`, so every dependency change. Skill references and
  feature maps stay unprotected: they instruct, they do not judge. The one exception is the
  reviewer's checklist, `.agents/skills/review-pr/references/**` (#344): the review that judges a
  PR applies it, so a PR must not rewrite it alone. Workspace `packages/*/package.json` files stay
  unprotected until the separate agent identity (#29): with `--frozen-lockfile` a dependency change
  in them also changes the protected lockfile, and CI no longer runs their scripts (#45). Since #216
  every `pnpm-lock.yaml`, `pnpm-workspace.yaml` and `.pnpmfile.*` at any depth is protected, and
  so is each reference fixture's `fixtures/reference/*/package.json`: a fixture is its own pnpm
  workspace, and the `fixtures` job (#161) installs it and runs its `smoke` script. The fixture's
  source, `vite.config.*` and `smoke.mjs` stay agent paths: that job runs them as PR code with a
  read-only token and no secret.
- **Required checks bound to GitHub Actions.** The `main` ruleset binds the required check `gate`
  to the GitHub Actions app (integration id 15368), set by the orchestrator on the owner's decision
  of 2026-11-18 (#55); `gate-exec` and `workflow-lint` are bound the same way. A commit status with
  one of these names from any other source does not satisfy it. `.github/ruleset-main.json` pins
  the binding (see "Ruleset drift").
- **Actions out of minutes: merges by the owner's bypass after a local gate run, from 2026-11-23
  until 2026-12-01.** Since about 19:38Z on 2026-11-23 GitHub Actions starts no job for this
  repository; each job ends within seconds with the annotation "The job was not started because
  recent account payments have failed or your spending limit needs to be increased". The month's
  included minutes are used up: about 630 workflow runs in November, 247 of them on 2026-11-23,
  and a `gate` run bills about 10 minutes. The owner decided the same evening not to raise the
  budget. Until the minutes reset on 2026-12-01, `gate`, `gate-exec` and `workflow-lint` fail on
  every PR without running a step, and so do `protected-paths` and the other jobs (`audit` too,
  where a lockfile PR or its daily schedule starts it, #357). No PR
  merges by itself: the App is no bypass actor, and the `protected-paths` bot approval is an
  Actions job. The owner merges each PR through the pull-request-only admin bypass instead, after
  the local verification below. That is the override in `overrides` of `.trellis/policy.json`
  (granted by `AlxBiermann` on 2026-11-23, `until` 2026-12-01; recorded by #356), and it is why
  the history shows squash merges with failed checks. The first four were #355, #360, #359 and
  #358, merged on 2026-11-24 between 09:42:01Z and 09:42:16Z (`1c86dee` to `509e3cc`), each with
  the verification's result lines as a PR comment.
  - **Procedure, per PR.** The agent ships as usual: `node tools/ticket.mjs ship` merges
    `origin/main`, re-runs the proofs, pushes and opens the PR, and exits 1 when the checks fail
    without running (`a required check failed` on the human path, `a check failed (log above)`
    with auto-merge armed). The orchestrator then runs a script it keeps outside the repository,
    unreviewed (#363 turns it into a tool in `tools/ci/`), which checks in this order:
    1. Preconditions: the ticket's worktree is at the PR's head, the primary checkout is clean and
       at `origin/main` after a fetch, the worktree is clean and contains `origin/main`. It also
       counts the protected files the PR changes.
    2. `gate`: from the primary checkout on `main`,
       `CI=true node tools/gate/run.mjs --phase static --root <worktree>`, the default branch's
       judge against the PR's tree, the same call as CI's
       `node base/tools/gate/run.mjs --phase static --root pr` but on the worktree's existing
       install (see below).
    3. Proof coverage: `node tools/ticket.mjs coverage --root <worktree>` from the same checkout,
       with `GITHUB_HEAD_REF` set to the PR's branch.
    4. `gate-exec`: in the worktree, with `GH_TOKEN` and `GITHUB_TOKEN` removed and `CI=true`,
       `pnpm gate --phase exec`, then `node tools/evidence.mjs rerun --check`; afterwards the
       worktree must still be clean.
    5. `workflow-lint`: only when the PR changes `.github/workflows/`, and then only `actionlint`
       if it is installed; zizmor does not run.

    The script prints one line per step and a verdict (`Result: all local checks pass.` or
    `Result: NOT verified, see ✖ above.`); the orchestrator posts them as a PR comment. The owner
    reads it, approves and merges with the bypass. After each round of merges the full `pnpm gate`
    runs on `main` locally, in place of the `main-red` job.

  - **Not covered meanwhile.** The Linux runner: tests and proofs run on macOS with other tools
    installed (a proof that uses `rg` passes here and fails on Ubuntu), with the tokens removed from
    the environment but with network, unlike `gate-exec`. No fresh install: CI runs
    `pnpm install --frozen-lockfile --ignore-scripts` on the PR's tree in `gate` and `gate-exec`,
    the script uses the `node_modules` that `start` installed in the worktree, so a manifest that
    no longer matches the lockfile (for example in an unprotected `packages/*/package.json`) goes
    unnoticed. zizmor (`workflow-lint`) does not run; a PR that changes a workflow gets at most
    `actionlint`. `audit`, `fixtures`, `ruleset-drift` and `protected-paths` do not run (no label,
    no bot approval; the script only counts protected files). No `main-red` issue is filed: a red
    `main` shows only in the local gate run after a round. The PRs of one round are each verified
    against the same `main` and merged one after the other; the local gate on `main` after the
    round is the first run on their combined tree. The judge is not independent: the checks run on
    the owner's machine, in the orchestrator's session, with the owner's login, so the side being
    checked runs its own checks.
  - **How it ends.** On or after 2026-12-01 the first PR runs CI again. #362 removes the entry from
    `overrides` once `main` has one green `gate` and `gate-exec` run on a commit merged after that
    date (since #357 a push to `main` runs only `gate`, so that run is the one
    `gh workflow run gate --ref main` starts, the check for any bypass merge: "Gate architecture",
    "Which event runs which job"), and lists the commits merged under the override so that their
    first CI run is looked at.
    The entry's `until` makes no check fail by itself ("Maturity levels", Override).
