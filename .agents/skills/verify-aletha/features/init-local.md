---
covers:
  - "packages/cli/src/init/local/**"
  - "packages/cli/src/verify-skill/template/groom-task/**"
  - "packages/cli/src/verify-skill/template/work-task/**"
  - "packages/cli/src/verify-skill/template/review-task/**"
  - "packages/cli/src/verify-skill/skill-commands.test.ts"
  - "packages/core/src/init-local*"
last_verified: 2026-12-22
status: verified
---

# init --local

## Sub-features

- `aletha init --local [--root DIR] [--base REF] [--cli COMMAND-LINE] [--harness NAMES]` sets a repository up in its
  local folder (`ALETHA_HOME` or `~/.aletha`, then `<name>-<8 hex>`, the folder `aletha local path`
  names; `docs/architecture/local-mode.md`) and leaves the work tree and `.git/config` byte for
  byte as they were (PRD H-4, J5).
- It prints the six detection lines of `init detect` first, then `local folder:` and the absolute
  path, one `created:` or `kept:` line per path relative to the local folder, the counts
  `init: A created, 0 updated, C kept`, `next:` and the numbered next steps. Exit 0.
- The paths, in the order of the report: `.agents/skills/correct` (the correction
  skill, #1205); `.agents/skills/create-verification-skill` (the generator skill);
  `.agents/skills/groom-task` (slice a requirement into Ready tasks);
  `.agents/skills/work-task` (verify one task using its feature, bugfix or chore playbook);
  `.agents/skills/review-task` (independent review and checklist);
  `.aletha/policy.json` (core's `localPolicy`: `tracker.adapter` `local`, no `board`, the
  `base`, and from `initialPolicy` the branch prefix, one task in progress, the protected paths
  and auto-merge off); `.aletha/gate.json` (core's `localGateConfig`: a row per `lint`,
  `typecheck` and `test` script of the root `package.json`, then `ratchet`, `skills`, `corrections`,
  `feature-map`, `evidence` and `review`; `stop.next` and `stop.handoff` name `<cli> task block {issue}`
  for human decisions and the last red round, and `stop.reflect` 60 minutes; no build tool rows, no `map-drift`);
  `eslint.config.ratchet.mjs` with every matching stack's presets once, in `init`'s order;
  an empty `.aletha/corrections.jsonl`.
  No hook file, no `.claude/skills` link, no `AGENTS.md`, no `.gitignore` line, no workflow,
  no `.aletha/installed.json`.
- The static `ratchet` row runs the local folder's ESLint with its config against the work tree.
  The report is temporary under the local `.aletha/.cache/`, the baseline `.aletha/baseline.json`
  there is outside git (no `--base`). `gate run --edited` judges only edited source files.
  While there is no baseline, step 1 prints `npm install --prefix "<local folder>" eslint eslint-plugin-aletha`
  (also `typescript-eslint` for TypeScript) and the command to lint and `ratchet update --init`.
  Angular includes TypeScript plus `@angular-eslint/template-parser` and
  `@angular-eslint/eslint-plugin-template`. Its `.html` files qualify as sources on their own,
  and the edit command judges them as well as inline templates in `.ts` files.
  Vue or Nuxt adds `vue-eslint-parser` to the local install. A `.vue` component alone qualifies
  as a source, and its script is judged by the full row and the edit command.
  Init itself installs nothing. The red row explains setup and how to lower counts. The work
  tree's `eslint-suppressions.json` cannot hide findings. A root without `package.json` or
  without an eligible source gets no ESLint config, ratchet row or baseline step (Go with and
  without a tooling manifest in `local.test.ts`).
- `init`'s rules, the local folder as root: every path is planned first, nothing that exists is
  overwritten, a symlink on the way is refused, a new file is created exclusively. A policy or
  gate config the product's reader accepts is kept; one it refuses stops the run before any
  write, naming the file's absolute path. The local folder and `ALETHA_HOME` are created when
  missing. An existing skill folder is kept as a whole, including edited playbooks. A second
  run reports `0 created` and changes nothing.
- Inputs: `cli` is `--cli`, else `aletha` (a global install: the repository's manifest is not
  changed). `base` is `--base`, else the ref the local symbolic ref `refs/remotes/origin/HEAD`
  points to when it resolves to a commit, else `refs/heads/` and the current branch; nothing is
  fetched.
- Refused after the detection lines, one `init:` line each, then `init: nothing was written`,
  exit 1, with nothing created, `ALETHA_HOME` included: a work tree that holds
  `.aletha/policy.json` (it keeps its Aletha files in its work tree); `--repo`; a `--harness` name
  outside `STOP_HOOK_HARNESSES`; a user-level path that cannot be written (below); a
  `--cli` `isCliLine` refuses; a `--root` that is not the top folder of a git work tree, or not in
  one; a relative `ALETHA_HOME`; an `ALETHA_HOME` that puts the local folder inside the work tree; a `--base` that is no full ref name; a detached `HEAD` without
  `origin/HEAD` (naming `--base`). What the detection refuses is refused before, without
  detection lines. `--base` without `--local` is refused.
- User level (#931): for each harness `--harness` names (comma-separated; default: those whose
  user-level folder exists: `CLAUDE_CONFIG_DIR` or `~/.claude`, `~/.cursor`, `CODEX_HOME` or
  `~/.codex`, `PI_CODING_AGENT_DIR` or `~/.omp/agent`), its user-level hooks file (core's
  `planUserHook`: `hook stop --harness NAME --local` and `hook edit --harness NAME --local`;
  Cursor's behind `cd "$CURSOR_PROJECT_DIR" &&`) and the pointer skill
  folder `aletha-local` in its user-level skills folder, reported by absolute path after the
  local folder's paths, then one `hooks:` line per wired harness. Planned with the local folder's
  paths: a hooks file that is no JSON object, a symlink on the way, a file where the skill's
  folder is needed or a relative folder variable of a harness being wired is refused, naming the
  absolute path, and nothing is written anywhere. A second repository reports the user-level files
  as `kept`; a run with another `--cli` reports them `updated`.
- After baseline setup: for each harness not wired, the command lines to add to its user-level hooks by
  hand; for each wired Claude Code, Cursor or Codex, the sandbox setting that lets it write
  `ALETHA_HOME`; for a wired Codex, trusting the hook in `/hooks`; the generator skill at its
  absolute path in the local folder, then `verify lint` on the local folder's `verify-` skill with
  `--require-verified`; `gate run`.

## How to get to it (user POV)

In the top folder of a git work tree without `.aletha/`, run `aletha init --local`. During
development the command is `node packages/cli/src/bin.ts init --local --cli "node <checkout>/packages/cli/src/bin.ts"`.
The user sees the detection, the local folder, nine `created:` lines with a ratchet and what to do next;
`git status` shows nothing new.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs init-local`. Every run gets a temp `HOME`
and none of `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `PI_CODING_AGENT_DIR`, so no real user-level file is
read or written. For each reference fixture
(`vite-react`, `next`, `electron`) it makes a temp git repository of the fixture without
`node_modules`, `dist` and `.next` (one commit on `main`, no remote) and a temp `ALETHA_HOME`, and
asserts: before the run `local path` names no local folder (exit 1, naming the folder);
`init --local --cli "node BIN"` prints `local folder:` with the folder the key rule names,
the nine `created:` lines and `init: 9 created, 0 updated, 0 kept`, and the baseline, hook and gate next
steps; `git status --porcelain` stays empty and `.git/config` unchanged; the policy is the local
tracker on `refs/heads/main` without `board`; both stop steps use `node BIN task block` with
the question or round report; `local path` now prints the folder (exit 0); the local `correct`, `groom-task`,
`work-task` and `review-task` folders each hold their `SKILL.md`, the review checklist is present
and `skills lint` reports `skills ok: 5 skill(s)` (exit 0). The review row follows evidence;
`gate run --only skills,corrections,review` is green in the work tree; `gate run --only feature-map`
is red with the row's fix naming the `create-verification-skill` skill. In `vite-react`, `ratchet`
is red without the install. Link this checkout's ESLint and plugin in the local folder and run
the printed command: the local baseline is created and the row passes. Commit a new React effect
with a matching entry in the work tree's `eslint-suppressions.json`:
the full and edit checks fail with its location and fix, and git status stays empty. A second init
omits the baseline step there and reports nine `kept:` lines and `init: 0 created, 0 updated, 9 kept`
on each fixture. Then the user level:
`init --local --harness claude,cursor,codex,omp` under one temp home prints the eight `created:`
user-level paths, the four `hooks:` lines, `init: 17 created, 0 updated, 0 kept`, the sandbox step
and the Codex trust step, leaves the repository untouched, and each written file runs
`hook stop --harness NAME --local`, `hook edit --harness NAME --local` and no `hook start`; a second repository reports the eight
`kept:` paths and `init: 9 created, 0 updated, 8 kept`; `skills lint` passes the pointer skill.
The Vue + Solid case (both presets, no React rules for Vite alone), a Nuxt `.vue` file as the
only ESLint input (the baseline passes, then full and edit runs reject a derived watcher),
the refusals, the three base cases and the kept files are pinned in
`packages/cli/src/init/local/local.test.ts`; the user-level merge, the all-or-nothing refusals
and each written stop command run through the shell (blocked on a red task branch of a repository
with a local folder, silent in one without) in `user.test.ts`.

## Gotchas

- The reference fixtures have no `lint`, `typecheck` or `test` script, so their local gate config
  holds the ratchet and five built-ins; the script rows are pinned in `packages/core/src/init-local.test.ts`.
- The key's hex digits come from the real path of the common dir: on macOS a temp folder under
  `/var` is `/private/var`, so the driver computes it from `realpath`.
- `gate run` in the work tree judges with the local folder's gate config only because the work
  tree holds no `.aletha/policy.json` (#924); the corrections and skills rows read the local
  folder's files.
- The `local` policy is valid only for this repository's product reader; the ticket tools of this
  repository refuse a `local` tracker, so never copy the file into a repository that runs them.
