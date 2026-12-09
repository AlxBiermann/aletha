## Summary

Ticket #931 asked that `aletha init --local` stop printing the hook commands for the user to copy and instead write them into each harness's user-level files, together with a pointer skill that tells an agent where the repository's skills are. After this change, `aletha init --local [--harness claude,cursor,codex,omp]` writes each harness's user-level hooks file and an `aletha-local` skill, all or nothing with the local folder, and the repository stays untouched. Without `--harness` it wires the harnesses whose user-level folder exists on the machine.

## Changes

- Core gets `planUserHook` and `userHookCommands` in `packages/core/src/init-hooks.ts`. They plan the user-level file with the `--local` stop entry, plus the edit entry for Claude Code and omp, using the merge rules and refusals of the project files. An entry without `--local` is never rewritten.
- The user-level files are, each read on its documentation page on 2026-12-09: Claude Code `<CLAUDE_CONFIG_DIR or ~/.claude>/settings.json` and `skills/`. Cursor `~/.cursor/hooks.json` and `~/.cursor/skills/`. Codex `<CODEX_HOME or ~/.codex>/hooks.json` and `~/.agents/skills/`. omp `<PI_CODING_AGENT_DIR or ~/.omp/agent>/hooks/pre/aletha-local.ts` and `skills/`.
- `init --local` plans the user-level paths together with the local folder's paths. A hooks file that is no JSON object, a symlink on the way, or a file where the skill's folder is needed each print `init: <absolute path>: <problem and fix>`; a relative `CLAUDE_CONFIG_DIR`, `CODEX_HOME` or `PI_CODING_AGENT_DIR` of a harness being wired prints `init: <variable> must be an absolute path, …`. In each case nothing is written anywhere.
- The output reports the user-level paths as absolute paths and prints one `hooks:` line per wired harness. A second repository reports the shared files as `kept`.
- The next steps keep the commands to add by hand only for a harness that was not wired. For each wired harness they name the sandbox setting that lets it write `ALETHA_HOME` (Claude Code, Cursor, Codex). For Codex they add the `/hooks` trust step.
- The pointer skill `aletha-local` is built in code (`packages/cli/src/init/local/pointer.ts`): run `<cli> local path`, stop on exit 1, else read the needed skill under `<path>/.agents/skills/`. Its `SKILL.md` is kept when unchanged and updated after a run with another `--cli`.
- Docs: `local-mode.md` gets the "User-level files (#931)" section with page, section and date per harness, plus its "Built so far" line. `init-hooks.md` gets the user-level table and the untested parts. `init.md` now describes `--harness` with `--local`.

## After merge

none

## Risks and deviations

- The Cursor user-level command is `cd "$CURSOR_PROJECT_DIR" && <cli> hook stop --harness cursor --local`, not the bare command the ticket names. Cursor's page says user hooks run from `~/.cursor/`, where the bare command would see no git work tree and stay silent. The entry still ends with the `--local` command, so a later run recognises it.
- No harness lacks a documented user-level hooks file or skills folder. So the ticket's fallback line (`hooks: <name>: no user-level hook file is documented; …`) has no case and is not built.
- Outside the Scope: `packages/core/src/init-hooks-omp.ts`, where `ompModule` gets its user-level variant (`--local` commands, no start handlers), and `docs/architecture/init.md`, whose `init --local` section said `--harness` was refused. The Scope allows only a `last_verified` change in the feature maps `init.md` and `init-detect.md`, but their text changed too (one sentence each on `--local --harness`): the `map-drift` gate requires a map change when `packages/cli/src/init/index.ts` changes, and `last_verified` already had today's date.
- The pointer skill is built in code instead of a template folder under `packages/cli/src/verify-skill/template/aletha-local/`, which the ticket allows ("built in code or copied").
- The user-level files get no `SessionStart` or start entry: `aletha hook start` writes into the work tree, which local mode leaves alone.
- A named omp profile and `PI_CONFIG_DIR` are not followed.

## Untested until merge

Nobody has run a live harness session against the user-level files. That each harness loads its file from these folders, that Cursor sets `CURSOR_PROJECT_DIR` for a user hook, and that Codex runs a trusted user hook in an untrusted project all rest on the pages read on 2026-12-09. The tests run each written stop command through the shell.
