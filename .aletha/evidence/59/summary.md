## Summary

The command guard that agent sessions run before every shell command still let seven listed commands through (#59, with #75 folded in). It now also denies API writes to the repository's settings, showing the token through `gh auth status`, defining `gh` aliases, merges and force-pushes behind `npm exec`, `bunx`, `pnpm <program>`, a runner's `-c` shell string or `timeout -s KILL 5`, and any such command handed to `node tools/evidence.mjs run … --` or `with-copy.mjs --`. It stops denying `git commit -Skey`, a signed commit that has nothing to do with `--no-verify`. Harmless commands that only mention the same words (commit messages, `grep` patterns, `pnpm gate` inside a proof) stay allowed.

## Changes

- `gh api` with a write method (`-X PATCH`, `DELETE`, or the POST that `-f`/`-F`/`--input` imply) on `repos/<owner>/<repo>` itself is denied like `gh repo edit`; reads, and writes to issues, pulls and other sub-resources, stay allowed.
- `gh auth status -t` / `--show-token` is denied; the reason points to `gh auth status` without the flag.
- `gh alias set` and `gh alias import` are denied, because a later `gh mm 12` cannot be recognised; `gh alias list` and `delete` stay allowed.
- `npm exec`, `npm x`, `bunx`, `bun x` and `pnpm <program>` are unwrapped like `pnpm exec` and `npx` already were, and the shell strings of `npx -c|--call`, `npm exec -c` and `pnpm exec|dlx -c` are checked like `bash -c`.
- `timeout`'s value options (`-s KILL`, `--signal`, `-k 5`, `--kill-after`) no longer hide the command after them.
- The command after `--` of `node tools/evidence.mjs run` and `with-copy.mjs` is checked, one word as written and several joined the way `evidence.mjs` joins them, nested wrappers included.
- `git commit -S` takes only an attached key id, so `-Snkey` and `-Sn` are allowed while `-S -n` stays denied.
- The new rules and their tables live in the new file `tools/hooks/command-guard-rules.mjs`; the guard got shorter (684 to 670 code lines) and `resolveProgram` simpler, and `.aletha/baseline.json` is lowered to match. The omp adapter test copies the new file into its scratch repo (one added line in its file list).

## After merge

none

## Risks and deviations

- The guard stays advisory. Not covered: a gh alias defined before this change, an alias written into gh's config file by other means (`gh config set aliases.mm …`), an alias subcommand built at run time (`gh alias $S …`), runner options before the subcommand (`npm --prefix /tmp exec gh …`, `pnpm -C dir gh …`, pnpm's `pnpm -c exec '…'`), and the token, alias and settings rules under options before the `gh` group as cobra reads them (`gh --flag x auth status -t`).
- Item 1 covers only the repository endpoint itself (`repos/o/r`, `repositories/<id>`); other settings endpoints under it (`actions/permissions`, `hooks`, `collaborators`, `environments`) and a GraphQL `updateRepository` mutation are not denied.
- The words after `--` are recognised by the file names `evidence.mjs` (followed by `run`) and `with-copy.mjs`, and a runner's `-c` string by the runner's name, anywhere in a command; data that spells them (`echo npx -c 'gh pr merge 1'`) is denied as well: a false denial at worst, no false allow.
- A dynamic `gh api -X "$M" repos/o/r` is denied, since its method is unknown.
- The guard keeps its own copy of the 5-line `shellJoin` of `tools/evidence.mjs`: importing `evidence.mjs` would load its whole module graph into a hook that runs before every shell command.

## Untested until merge

- The tests and proofs ran on macOS only; the Linux runner (`gate-exec`) has not run them, because Actions starts no jobs until 2026-12-01.
