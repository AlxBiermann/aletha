## Summary

Ticket #449 asked to rename Trellis to Aletha everywhere in the repository in one PR. A script with one ordered table rewrote 671 files and moved 1,698 paths (`.trellis/` is now `.aletha/`, `verify-trellis` is `verify-aletha`, the packages are `@aletha/core`, `@aletha/cli`, `@aletha/eslint-plugin`, the CLI and its bundle are `aletha` and `tools/vendor/aletha.mjs`, environment variables start with `ALETHA_`). The App's login `trellis-ai-workflow-agent` stays. The policy now names the repository `AlxBiermann/aletha`, so this PR could only be opened after you renamed the repository on GitHub. This PR touches protected paths in almost every folder, so you merge it.

## Changes

- Commit `225df23` is only the script's output: every tracked text file went through the table, every path with the old name moved, `tools/vendor/trellis.mjs` was deleted, then `prettier --write`, `pnpm install` and `pnpm promote` ran. The script, the table and a checker are kept outside the repository in `/tmp/groom-rename/` (`table.py`, `rename.py`, `apply.sh`, `verify-rerun.sh`). `/tmp/groom-rename/verify-rerun.sh ~/Develop/trellis-worktrees/449 d27a2a2 225df23` applies the script again to the commit before it and prints `rerun: identical to 225df23`.
- Evidence records under `.aletha/evidence/` moved with their folder and keep their text. Only the `"transcript"` pointer in each `evidence.json` changed, because both readers require it to name the record's own path. Both readers accept all 158 records (P3, P4).
- `.aletha/corrections.jsonl` and `docs/prd.md` went through the table, as you decided.
- Commit `317a960` holds the hand edits. `EVIDENCE_ROOTS` in `packages/core/src/evidence.ts` now lists `.trellis/evidence/` as the former root, so `metrics` and `correct collect` still find the evidence of merges before the rename: 157 merges count as with evidence (P6). The CLI bundle was promoted again from these sources.
- `AGENTS.md` has a two-line note: Trellis is the former name, and where an old ticket, commit or record says `trellis`, read the new name.
- `packages/cli/src/correct/propose.test.ts` expects `.aletha` before `.gitignore` (sort order).
- Two sha256 pins in `tools/lib/bundle-callers.test.mjs` were set to the values the test printed: the head of `tools/hooks/stop.mjs` and the `BUILTINS` table in `packages/core/src/gate-config.ts`. Only names in comments, keys and `fix` texts changed there; no built-in's arguments changed and none runs `verify`.
- 24 lines that read "a `aletha`" or "a Aletha" after the script now read "an" (comments, feature maps, two skill descriptions, one doc line).

## After merge

- In the primary checkout, right after `git pull --ff-only` and before anything else runs there: `mkdir -p .aletha/.cache && mv .trellis/.cache/* .aletha/.cache/ && rm -rf .trellis` (the old folder keeps only ignored leftovers: the marker `blocked-23` and a `.DS_Store`; without this step `git status` there shows `.trellis/` as untracked).
- Then the tracker's step 7 in the primary checkout: `pnpm install`, `pnpm gate --phase static`, `node tools/identity/agent-session.mjs doctor`, and `gh api repos/AlxBiermann/aletha/rulesets --jq '.[].id'` still lists 27491537.
- Then the open-issue pass (tracker #447, step 8) with the same table: `/tmp/groom-rename/issues.py`.

## Risks and deviations

- Verification differs for this one PR, as you accepted on #449: `main`'s judge cannot read `.aletha/`, so it runs only the ten path-independent checks, and this tree judges itself with its own `pnpm gate` for the rest.
- P1 changed after start (the issue was edited; `ship --criteria-changed` records it): its allow-list has one more entry, the line `const EVIDENCE_ROOTS = [EVIDENCE_ROOT, ".trellis/evidence/"];` in `tools/vendor/aletha.mjs`. The bundle is built from `packages/core/src/evidence.ts`, so the former root's literal is in both. The ticket had not counted the built copy.
- The allow-list of P1, complete: the App's login `trellis-ai-workflow-agent` (12 files: tests, docs, `AGENTS.md`, `tools/hooks/command-guard.mjs`); the two note lines in `AGENTS.md`; the `EVIDENCE_ROOTS` line in `packages/core/src/evidence.ts`; the same line in `tools/vendor/aletha.mjs`. Everything under `.aletha/evidence/` is outside the check: records are what ran.
- The script never rewrites those hand-edited lines when it runs again (the two `AGENTS.md` lines with "former name" or "new name", the `EVIDENCE_ROOTS` line): run on this branch's head it changes 0 files and moves 0 paths.
- The key `trellis` of a verify run record (#451: the CLI version in `features/*.run.json`) is now `aletha`, through the table like every other identifier. No run record is committed here. The schema is strict, so a record an older CLI wrote in another repository is refused until `aletha verify drive` with `--record` writes it again.
- The script moved files with a plain rename and staged them with `git add -A` instead of `git mv`; git records the same renames.
- Every commit on this branch was made through the launcher of the primary checkout (`node tools/identity/agent-session.mjs -- git -C ~/Develop/trellis-worktrees/449 …`), because this tree's own launcher reads `~/.config/aletha` and asks for a token for `AlxBiermann/aletha`, which did not exist yet.
- The 24 article fixes were not on the ticket's list of hand edits. They change no behaviour.
- The feature maps changed only through the table and the article fixes; their `last_verified` dates were not touched. All 29 drivers of `verify-aletha` and its `doctor` were run by hand on this tree and ended with exit 0; no proof captures them.
- If `main` moves before the merge: merge `main`, run `/tmp/groom-rename/apply.sh` in this worktree again, commit, run `node tools/evidence.mjs rerun` (P6 fails if a re-run lost the former root), then a re-review round.
- Recorded fixtures outside the evidence records went through the table too: the walkthrough proposals under `fixtures/corrections/walkthrough/` now cite `.aletha/…` paths at commits where the path was `.trellis/…`. They still parse; the reviewer noted it.
- The marker of the evidence comment on a PR is now `aletha:evidence-page`. A PR that already has a comment with the old marker (#34 is the only open one) would get a second comment instead of an update.

## Untested until merge

- Everything that talks to GitHub through this tree's tools: `ship` (push, PR, labels), the launcher, `app-token.mjs check`, the `gh` wrapper with `ALETHA_REAL_GH`. They need the repository to be called `AlxBiermann/aletha` and the App config under `~/.config/aletha`.
- The workflows under `.github/workflows/` with the new names (`ALETHA_…` variables, `.aletha/` paths): no Actions job runs before 2026-12-01.
- The Linux runner: the suite and the proofs ran on macOS only. The suite was run by hand once with `CI=true` and without `GH_TOKEN` and `GITHUB_TOKEN` (148 files, 4,463 tests passed); no proof captures it, the exec gate runs it.
