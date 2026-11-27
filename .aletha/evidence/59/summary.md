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

- The guard stays advisory: a gh alias defined before this change, an alias written into gh's config file by other means, `gh config set` of alias keys, pnpm with options before the program (`pnpm -C dir gh …`), and the token or settings rules under options before the `gh` group as cobra reads them (`gh --flag x auth status -t`) are not covered.
- Item 1 covers only the repository endpoint itself; other settings endpoints under it (`actions/permissions`, `hooks`, `collaborators`, `environments`) are not denied.
- The words after `--` are recognised by the file names `evidence.mjs` (followed by `run`) and `with-copy.mjs` anywhere in a command; another program that takes those file names and a `--` would have its later words checked too (a false denial at worst, no false allow).
- A dynamic `gh api -X "$M" repos/o/r` is denied, since its method is unknown.

## Untested until merge

- The tests and proofs ran on macOS only; the Linux runner (`gate-exec`) has not run them, because Actions starts no jobs until 2026-12-01.
