## Summary

The ticket asked `aletha init` to run Aletha's own rules (`aletha rules`, #809) in the gate it
writes on a root with a build tool other than JavaScript's (Cargo, Maven, Gradle, Python,
Composer, Go). Such a root now gets one SARIF step `aletha-rules` in its `ratchet` row, so a new
comment, sleep or skipped test in Python, Go, Java, Rust or PHP turns the gate red, while the
existing ones go into the first baseline. A root with only `package.json` is unchanged: its gate
config is byte for byte what it was.

## Changes

- `ratchetSteps` in `packages/cli/src/init/setup/render.ts`: the lint presets' steps, then on a
  root with any build tool one step
  `{ id: "aletha-rules", run: "<cli> rules --out {reports}aletha-rules.sarif", phase: "static", admission: [".aletha/gate.json"] }`,
  one per root however many build tools it has. `<cli>` is the line `init` resolved
  (`npx --yes aletha@<version>` without `package.json`).
- The gate input, the baseline next step and the gate step (`steps.ts`), and the ratchet rules of
  `AGENTS.md` (`agents-text.ts`) all read `ratchetSteps`, so the printed baseline command runs the
  step and the first baseline holds its findings. On a Cargo root the next step reads
  `1. Create the baseline and commit .aletha/baseline.json:` (nothing to install), and the gate
  step names `ratchet` red until it exists.
- `AGENTS.md` names `aletha` among what an upgrade brings rules with, and `.aletha/gate.json`
  among the paths that admit them; without ESLint and a lint preset it names no config to turn a
  rule on in.
- Tests: a Cargo root and a Cargo-plus-Go root (step once, after golangci-lint), a
  JavaScript-only root (gate config equal to the one without the step), and a Cargo root with a
  Python script: the baseline command `init` prints, then the gate's `ratchet` row green, and red
  (`no-imperative-timers 2 > 1 allowed`) after a second `time.sleep(1)`.
- The `init` driver and map: the Cargo, uv and Go roots' rows, baseline commands and `AGENTS.md`
  text carry the step. `docs/architecture/init-gate.md` (section "Aletha's own rules"),
  `docs/architecture/stack-packs.md` and the `update` map describe it.

## After merge

- Publish an aletha release that carries the `rules` command and its rules (#975) before anyone
  runs `init` with this change on a build-tool root. The published `aletha@0.1.0` has no `rules`
  command (`npx --yes aletha@0.1.0 rules --out x.sarif` prints `error: unknown command 'rules'`),
  and `init` from this checkout pins `npx --yes aletha@0.1.0`, so that root's `ratchet` row stays
  red until the pin names a release with the rules.

## Risks and deviations

- Scope lines added openly: `steps.ts` and `agents-text.ts` (the baseline command and
  `AGENTS.md` must run and name the same steps as the gate, or the first baseline would miss the
  rules' findings and the row would be red right after it), `run.test.ts` (its build-tool roots'
  expectations gain the step) and the `update` map (its `covers` names `render.ts`). The Goal's
  `{reports}/aletha-rules.sarif` is written `{reports}aletha-rules.sarif`: `{reports}` already
  ends in a slash (`init-gate.md`), and the driver expects the single-slash path.
- Network: on its first run on a machine the step's inner `npx` fetches `@ast-grep/cli@0.51.3`
  from the registry (with the user's `~/.npmrc`), as the outer `npx --yes aletha@<version>`
  fetches the CLI. The stop hook and the PR workflow's static judge need the registry once.
- `aletha rules` reads no repository config: its `sgconfig.yml` by absolute path, every ignore
  file off, `npm_config_*` dropped, `--prefix` at its own rules folder. The outer
  `npx aletha@<version>` of the CLI line itself runs in the root and reads the root's `.npmrc`,
  as every row with the CLI line already does; `**/.npmrc` is a protected path of the policy
  `init` writes.
- On a root with `package.json` and a build tool, the version that brings new rules is pinned in
  `package.json` and the lockfile, which the ESLint admission paths already list next to
  `.aletha/gate.json`.
- A root whose lockfiles are rivals still gets the step: the rules need no build tool of their
  own.

## Untested until merge

- The step through the real nested `npx` (`npx --yes aletha@<release>` running `npx` for
  ast-grep): no published release carries the rules yet. The test runs the real CLI with an `npx`
  stand-in that checks it was asked for `@ast-grep/cli@0.51.3` and runs the workspace's install
  of that release.
