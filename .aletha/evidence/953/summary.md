## Summary

The ticket asked `aletha rules` to stop looking `npx` up on `PATH`, where under `npm run` a
repository could plant its own `npx` or `node`. It now runs the `npx` installed next to the
running Node and puts that Node's folder first on the child's `PATH`. `pnpm promote`'s bundle
guard refused this use of `process.execPath` in #809; it now admits that one line, so this PR
touches `tools/promote-code.mjs` and waits for your merge.

## Changes

- Without `--ast-grep`, `aletha rules` runs `<folder of the running Node>/npx --yes --prefix <rules dir> --package=@ast-grep/cli@0.51.3 ast-grep scan …`;
  `--prefix` and dropping every `npm_config_*` variable stay as they were.
- The child's `PATH` starts with that folder, so the `#!/usr/bin/env node` of `npx` and of
  ast-grep's launcher finds the running Node. No empty `PATH` entry is added (one would mean the
  scanned root).
- `ADMITTED_CODE` in `tools/promote-code.mjs` admits one more line,
  `const NPX = join(dirname(process.execPath), "npx");` from `packages/cli/src/rules/run.ts`: it
  names the program, so a later use of the Node folder for another program is refused by the
  guard.
- No `npx` next to the running Node (a distribution's `nodejs` without npm, Bun): exit 1 with
  `rules: cannot run <folder>/npx: … ENOENT. Fix: install npm next to the Node in <folder>, or pass --ast-grep <path> to an ast-grep executable`;
  the `npx` on `PATH` never runs.
- Tests run the CLI as a process with a preload that sets `process.execPath` into a temp folder,
  with a planted `npx` first on `PATH` that must not run: with a fake `npx` in that folder (full
  argument list, working directory, that folder first on `PATH`, no `npm_config_*`), without one
  (the refusal above), and with an empty `PATH` (the child's `PATH` is that folder alone).
- `--ast-grep`'s help says the default runs through the npx next to the running Node.
- `docs/architecture/stack-packs.md`, `docs/architecture/promote.md` (now 8 admitted lines) and
  the `rules` feature map describe this.

## After merge

none

## Risks and deviations

- The ticket's Goal named two admitted lines; the code reads `process.execPath` on one line that
  the `npx` path and `PATH` both use, so one line is admitted. Goal edited openly; the proof
  criteria are unchanged.
- Proof criterion P4 added openly (issue edited): the refusal test, the one that fails when the
  `npx` is looked up on `PATH` again, is a captured proof.
- Scope lines added openly: `docs/architecture/promote.md`, which counts and names the admitted
  lines, and `packages/cli/src/rules/index.ts`, the `--ast-grep` help text.
- A Node installed without `npx` beside it now exits 1 (with the fix above) instead of using an
  `npx` from `PATH`.
- Windows (`npx.cmd`) is still not handled, as #809 documented: the child is spawned without a
  shell.

## Untested until merge

- The default line against the real `npx` and the network: tests and the driver use a fake `npx`
  or `--ast-grep`, as before.
