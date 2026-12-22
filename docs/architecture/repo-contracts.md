# Repo contracts

Each contract file has one owning module and one zod schema in `core`. The CLI is promoted
(`tools/vendor/aletha.mjs`, #92), but this repo's gate and workflows still run Stage 0 (#25):
until they run the bundle, a Stage 0 script under `tools/` validates the file.

| File                                               | Owning module                   | Schema                               | Stage 0 check                                                                                   |
| -------------------------------------------------- | ------------------------------- | ------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `.agents/skills/verify-<app>/`                     | Verify (`cli/src/verify-skill`) | `core/src/verify-skill.ts`           | none (`aletha verify lint`; contract in `verify-skill.md`)                                      |
| `.agents/skills/verify-<app>/features/*.md`        | Verify (`cli/src/map`)          | `core/src/feature-map.ts`            | `gate:feature-map`, `gate:map-drift`: built-ins `aletha/map-*` (#392)                           |
| `.agents/skills/verify-<app>/features/*.run.json`  | Verify (`cli/src/verify-skill`) | `core/src/verify-skill-record.ts`    | none (`aletha verify lint`; written by `verify drive --record`)                                 |
| `.github/CODEOWNERS`                               | Gates (`cli/src/gate`)          | rendered by `core/src/codeowners.ts` | `gate:codeowners`                                                                               |
| `.github/repo-settings.json`                       | Gates (`cli/src/gate`)          | none yet (Stage 0 only)              | `tools/setup/github.mjs`                                                                        |
| `.github/ruleset-main.json`                        | Gates (`cli/src/gate`)          | none yet (Stage 0 only)              | `tools/lib/ruleset.mjs`                                                                         |
| `.aletha/.cache/cockpit/open.json` (git-ignored)   | Cockpit (`cli/src/cockpit`)     | `core/src/cockpit-snapshot.ts`       | none (written by `aletha cockpit fetch`)                                                        |
| `.aletha/.cache/corrections/github.json`           | Loop (`cli/src/correct`)        | `core/src/correction-github.ts`      | none (git-ignored; by `correct fetch`)                                                          |
| `.aletha/.cache/metrics/github.json` (git-ignored) | Cockpit (`cli/src/metrics`)     | `core/src/github-snapshot.ts`        | none (written by `aletha metrics fetch`)                                                        |
| `.aletha/baseline.json`                            | Guardrails (`cli/src/ratchet`)  | `core/src/baseline.ts`               | Stage 1: `gate:ratchet`                                                                         |
| `.aletha/corrections.jsonl`                        | Loop (`cli/src/correct`)        | `core/src/correction.ts`             | `gate:corrections`                                                                              |
| `.aletha/evidence/<issue>/evidence.json`           | Verify (`cli/src/evidence`)     | `core/src/evidence.ts`               | `gate:evidence` (built-in `aletha/evidence`, #400, #403); this repo's rules: `gate:proof-rules` |
| `.aletha/evidence/<issue>/review.json`             | Gates (`cli/src/gate`)          | `core/src/review.ts`                 | `gate:review` (`tools/review.mjs`)                                                              |
| `.aletha/gate.json`                                | Gates (`cli/src/gate`)          | `core/src/gate-config.ts`            | `tools/gate/gate-json.test.mjs` pins every row (`PINNED`); stop hooks read it (#246)            |
| `.aletha/policy.json`                              | Gates (`cli/src/gate`)          | `core/src/policy.ts`                 | `tools/lib/policy.mjs`                                                                          |
| `.aletha/proposals/<class>.json`                   | Loop (`cli/src/correct`)        | `core/src/correction-proposal.ts`    | none (`aletha correct propose`; outside `agentPaths`)                                           |
| `.aletha/ratchet-upgrade.json` (optional)          | Guardrails (`cli/src/ratchet`)  | `core/src/baseline-upgrade.ts`       | none (`ratchet plan-upgrade` prints a proposal only)                                            |
| `.aletha/samples.jsonl`                            | Cockpit (`cli/src/cockpit`)     | `core/src/sample-draw.ts`            | none (`aletha cockpit sample record`; outside `agentPaths`)                                     |
| `AGENTS.md` (rule table)                           | Loop (`cli/src/correct`)        | none yet (Stage 0 only)              | `gate:agents-md` (`tools/gate/checks/agents-md.mjs`)                                            |

JSON contracts carry a `schema` version; a breaking change raises it.

**Review records.** `core/src/review.ts` (`parseReviewRecord(input, issue)`, #293) holds the
structure rules of Stage 0's `validateReview`: the same keys, verdicts, severities and resolution
forms, a blocker or major finding needs a resolution, `changes-requested` needs findings, and an
unknown key is an error in both. Whether `changedHash` matches the branch's change is IO and stays
with Stage 0, which the gate check `review` and `ship` still run. `fixtures/review/cases.json`
drives both validators in `cli/src/correct/review-cases.test.ts`, which asserts the same named
keys on every case and that both accept every `review.json` in this repository; a change to
either side (#186, #249) changes the cases with it. Today `aletha correct collect` is the only
product reader.

**Evidence artifacts.** A run's optional `artifacts[]` in `evidence.json` (`kind`: `screenshot`,
`video` or `trace`, and a repo-relative `path`; `chapter` is reserved and stays unset) is filled
only by `aletha evidence artifacts <P-id>` (V-5, #239), from the `artifact: <kind> <path>` lines
of that run's transcript, exactly as written at column 0; `evidence run` registers nothing and a
new `run` of the same id drops the list. A proof of `aletha verify drive <feature>` names its
artifacts at column 0 too: the runner re-emits the lines of the `drive web screenshot`,
`video stop` and `trace stop` calls it ran before its verdict, while all other output of the skill
stays behind `| ` (#766, `docs/architecture/verify-skill.md`). Both writers keep the key:
Stage 0's reader ignores it and `rerun` of either writer carries the stored run over. The paths
point into git-ignored files inside the repository (by default
`.aletha/.cache/drive/<session>/` of `aletha drive web`; the command does not check the
ignore rules), never into `.aletha/evidence/`, whose folder allowlist holds no media: no binary
is committed, and the proof writes the files again at the same paths on every re-run, including
`gate-exec`'s, which is why auto-numbered names are refused. At registration each path
is a regular file of at most 25 MiB (`ARTIFACT_MAX_BYTES`) with the kind's extension (`.png`,
`.webm`, `.zip`); a video has a valid chapter file `<stem>.chapters.json` beside it that names
it. `aletha evidence page` (#240) reads the list and checks every one of these guarantees again
(plus each kind's first bytes and 50 MiB of raw bytes per page), because it runs later and possibly
on another machine: a reader of `artifacts[]` must expect a missing file until the proof has run
in its checkout. The page is one self-contained HTML file under
`.aletha/.cache/evidence/<N>/evidence-<N>.html` with the media as `data:` URIs, no script and a
CSP that allows nothing else; it is never committed.

**Merging the correction queue.** Parallel PRs append to the end of `.aletha/corrections.jsonl`,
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
