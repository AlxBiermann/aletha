## Summary

Local mode keeps a repository's Aletha files in its local folder (`~/.aletha/<repo>/`), not in
the repository. Until now `aletha gate run` only looked for `.aletha/gate.json` in the working
directory, so a repository in local mode had no gate. Now `aletha gate run`, started anywhere in
such a repository, uses the local folder's gate config and checks the repository's files. A
repository with its own `.aletha/policy.json`, and every run with `--root` or `--config`, behaves
exactly as before.

## Changes

- `aletha gate run` without `--root` and `--config` in a repository in local mode: the local folder
  judges (its gate config and policy), the checks run in the repository's top folder, and they get
  `ALETHA_GATE_JUDGE` (local folder) and `ALETHA_GATE_ROOT` (repository).
- `--fix` works in local mode; it stays refused with an explicit `--root`.
- The built-in rows `corrections`, `skills` and `feature-map` check the local folder's correction
  queue, skills and feature maps, and name those files by their full path.
- `aletha map lint` gets `--root <dir>`: lint the feature maps under another folder.
- `aletha map drift` refuses local mode with one line that says why (the maps are not in git), so
  a `map-drift` row in a local gate config is red with that line.
- A relative `ALETHA_HOME` is refused by `gate run` with one line before anything runs, for a run
  without `--root` and `--config` in every git work tree without its own `.aletha/policy.json` (it
  cannot tell whether a local folder exists).

## After merge

none

## Risks and deviations

- Two files outside the ticket's Scope changed; the first is protected (`tools/**`), which is why
  this PR waits for you: `tools/lib/bundle-callers.test.mjs` pins the gate's built-in command
  lines so that none of them runs `aletha verify`; the `map-lint`, `corrections` and `skills`
  rows now take the local folder, so their pins and the table's hash are updated (none of them
  runs `verify`). `.aletha/baseline.json` loses the entry of `packages/cli/src/gate/run.ts` for
  `aletha/no-swallowed-catch`: the swallowed `catch` moved to `run-judge.ts` and now catches only
  the "no directory" errors, so the count went down (`ratchet update`).
- The ticket names no driver change for `map lint --root` and the `map drift` refusal (only
  `gate-run.mjs` is in Scope); both are covered by the new tests in
  `packages/cli/src/map/local.test.ts`, and the `map-lint` and `map-drift` feature maps describe
  them.
- In local mode the `skills` row runs `skills lint` without `--root` (its local-mode default from
  #927, which reads the local folder and prints absolute paths) rather than
  `skills lint --root <local folder>`, which would print paths that look like the repository's.
- `gate run` without `--config` and `--root` now asks git for the work tree's top folder and the
  local folder's key (2 to 4 short `git rev-parse` calls per run, since the CLI looks once before
  it reads its flags and once in the run), to find out whether the repository is in local mode.
- A work tree that holds only `.aletha/gate.json` (no `.aletha/policy.json`) while its repository
  has a local folder now runs the local folder's config: the state root rule counts the policy
  only.
- `gate run --record pre-push` (this repo's pre-push hook) is not adapted to local mode: there it
  records nothing and prints `gate: rounds not recorded: .aletha/policy.json is missing`, as for
  any work tree without a policy. Recording rounds of a local task belongs to the hook ticket of
  #918, #926 (`hook stop --local`).

## Untested until merge

none
