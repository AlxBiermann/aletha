# Gotchas

What no tool tells you, by the step of `SKILL.md` where it bites.

## Scope

- `## Scope` is a list of bullets, one backticked glob each plus an optional note. List every file
  the goal needs: tests, fixtures, drivers, and each feature map under
  `.agents/skills/verify-trellis/features/` whose `covers` match a file you change. Such a map
  changes with that file even when the ticket forgets it: update it, drive the feature again
  (`node .agents/skills/verify-trellis/scripts/drive.mjs <feature>`) and set `last_verified`;
  `gate:map-drift` fails until you do.
- List nothing as a precaution: while your ticket is in flight, `start` refuses every ticket whose
  Scope overlaps yours, for hours when your PR waits for the owner. Drop a line for a file you will
  not change with `gh issue edit <N> --body-file <file>`, then `node tools/ticket.mjs lint <N>`.
- A file the goal needs and Scope misses: add it the same way, before `start` if you can, and say
  so in `summary.md`. A protected path among them means `ship` ends with `awaiting human merge`.

## Overlap

`start` refused because your Scope overlaps a ticket in flight. Its message offers
`--allow-overlap "<reason>"`: that is the owner's call, not yours. Drop the overlapping Scope line
if you will not change that file and start again, or wait until the named ticket merges, or tell
whoever gave you the ticket.

## Gate

- On a fresh ticket branch `pnpm gate --phase static` is red on `evidence` (no proof and, beyond
  Markdown, no `summary.md` yet) and, once you change more than Markdown, on `review` (no review
  recorded). That is expected until steps 5 to 7; do not work around it.
- A pipe hides the exit code: `pnpm gate | tail` exits with `tail`'s status, green or red. Run the
  gate, `ship`, and every command whose exit code you act on without a pipe; the gate's last line
  is `gate: GREEN` or `gate: RED (<ids>)`.
- Lint under `strictTypeChecked`: `@typescript-eslint/no-unused-vars` flags
  `const { x: _omitted, ...rest } = value`, underscore or not. Drop a key with
  `Object.fromEntries(Object.entries(value).filter(([key]) => key !== "x"))`, or with
  `Reflect.deleteProperty(copy, "x")` on a `structuredClone`. Changing the rule's options is an
  `eslint.config.js` ticket.

## Proofs

- A proof runs with colour off, `CI=1` and no GitHub token, and again in CI without one, so it must
  not need the network: no `gh`, no `rg` (use `grep`). A proof that writes files or needs its own
  git branch runs in a scratch copy:
  `node .agents/skills/verify-trellis/scripts/with-copy.mjs [--git] -- '<command>'`, never in a
  copy you build by hand (a `pnpm` command there rewrites this repo's install, #102).
- Several words after `--` are quoted and joined; a single argument is run by bash as written. Pass
  a compound command (`&&`, `|`, `$`, quotes) as one argument; when it holds single quotes, through
  a quoted heredoc, so its quotes and `$` survive:

  ```
  node tools/evidence.mjs run P2 "<claim>" --expect-output '<regex>' -- "$(cat <<'EOF'
  out=$(…); echo "$out" | grep -c '…'
  EOF
  )"
  ```

- `--expect-output` (multiline, colour stripped) must match a value the command measured: a count,
  a check id with its verdict (`^✔ skills$`), an error that names the input. A line the command
  always prints proves nothing.
- Tests: `pnpm exec vitest run --config vitest.config.ts <path> -t "<name>"` with
  `--expect-output 'Tests +[1-9][0-9]* passed'`. A `-t` filter that matches nothing exits 0, so the
  pass count is the proof.

## Ship

- `.trellis/evidence/<N>/` may be committed with your work or left to `ship`, which commits what is
  left as `chore(evidence): #<N>`. A proof that changes any other file makes `ship` refuse.
- `ship` merges `origin/main` first and stops on a conflict: resolve it by hand, keeping both
  sides' content in shared files, commit the merge, do a re-review round (`review-pr` skill: the
  merge's diff, and which hunks came from `main`), then `ship` again.
- While it waits on an armed PR, `ship` stops when `main` changed lines in or next to your hunks.
  After a conflict it tells you to merge `origin/main` yourself: go on as above. After a clean
  merge, do what its message names (usually a re-review round), then `ship` again.
