## Summary

After every edit, an agent in this repo now sees the format, lint and ratchet findings of the files it just edited. Before, it saw them only at stop. Claude Code runs the new launcher `tools/hooks/edit.mjs` as a `PostToolUse` hook. omp runs it from a `tool_result` handler for `edit` and `write`. The launcher runs the vendored `aletha hook edit` (#623), and that runs the new `edit` commands of `.aletha/gate.json` over the edited files. It never blocks: when the bundle is missing, fails or takes longer than 25 s, the agent gets no context and stderr gets one line.

## Changes

- `pnpm promote`: the vendored bundle now has `gate run --edited` (#621), `ratchet check --files` (#622) and `hook edit` (#623).
- `.aletha/gate.json`: new `edit` commands. `format` runs Prettier `--check --ignore-unknown {files}`. `lint` runs ESLint `--max-warnings 0 --no-warn-ignored {files}`. `ratchet` runs `ratchet.mjs check --root "$ALETHA_GATE_ROOT" --files {files}`.
- `tools/gate/gate-json.test.mjs`: pins the three `edit` commands. It also holds every `edit` to the safe form of a `run`, with `{files}` last. New rejecting cases: a chained command, a path that leaves the judge, `{files}` not last, and an `edit` on a row that is not pinned to have one.
- `tools/gate/checks/ratchet.mjs`: new mode `check --root <dir> --files <path…>` (`checkFiles`). It runs ESLint with the threshold config over the edited source files under `packages/` and `tools/` (not `tools/vendor/`, with `--no-warn-ignored`). Then it runs the bundle's `ratchet check --files` on the files ESLint reported. The base comparison and the slack check stay in the whole-tree row.
- `tools/hooks/edit.mjs`: the new launcher, modelled on `stop.mjs`. Its bundle timeout is 25 s: above the bundle's 20 s budget, below both harnesses' 30 s. It always exits 0. When the bundle fails, stderr gets the end of the bundle's output. A SIGINT, SIGTERM or SIGHUP is passed on to the bundle, as in `stop.mjs`, so no checks are left running. It has its own `script` entry in `dead-code.json`.
- Harness wiring: `.claude/settings.json` gets a `PostToolUse` entry for `Write|Edit|MultiEdit|NotebookEdit` with timeout 30. `.omp/hooks/pre/aletha.ts` gets a synchronous `tool_result` handler for `edit` and `write` (spawnSync, 30 s), which resolves `path` and `paths` against the session's working directory and returns the launcher's `additionalContext`.
- Pin tests: `tools/lib/bundle-callers.test.mjs` puts `hook edit` on its allow-list and lists the two new bundle calls (both pass an array literal, so the test can read their subcommand). `tools/gate/checks/agents-md-hooks.test.mjs` now expects both harness files to name `tools/hooks/edit.mjs`.
- `AGENTS.md`: a new rule with the enforcers `hook:edit`, `.aletha/gate.json` and `tools/gate/gate-json.test.mjs`. `docs/architecture/self-hosting.md` has a new section "Per edit" with the measured times.

## After merge

- Every Claude Code and omp session in this repo gets the hook from its next start. A red edit adds an `aletha: format and lint on the files you just edited` block to the agent's context.

## Risks and deviations

- Each edit takes longer, as measured on an Apple M4 (whole hook):

  | Edited file | Time |
  |---|---|
  | `.ts` | 2.4–3.1 s |
  | `.mjs` | 1.2–1.6 s |
  | Markdown | 0.6–0.9 s |

  A session with many small edits pays this every time.
- The ticket body named `ast_edit` for omp. The handler leaves it out because `ast_edit` only previews and writes nothing, as decided in #623.
- Four files were not in the ticket's Scope, and I added them to the issue: `tools/lib/bundle-callers.test.mjs` and `tools/gate/checks/agents-md-hooks.test.mjs` (they pin every bundle caller and every hook script), `tools/gate/checks/dead-code.json` (the launcher runs on its own) and `docs/architecture.md` (index line).
- The omp handler runs synchronously, as the ticket asks: omp waits for each edit's hook (0.6–3 s).
- `.claude/settings.json` was not driven in a live Claude Code session. Only the launcher was run with Claude's `PostToolUse` payload.

## Untested until merge

- A live Claude Code session picking up the new `PostToolUse` entry.
