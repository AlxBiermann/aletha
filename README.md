# Aletha

Aletha is the trust layer between a coding harness and the merge button: verification and
deterministic gates first, autonomy second. This repo is built by agents under the process it
ships.

## Where to look next

- [Product spec](docs/prd.md) (`docs/prd.md`): what Aletha is for and what it must do.
- [Architecture](docs/architecture.md) (`docs/architecture.md`): packages, contracts, and gates.
- [Agent workflow](AGENTS.md) (`AGENTS.md`): how work moves from ticket to merged PR in this repo.
- [Project board](https://github.com/users/AlxBiermann/projects/1): the tickets in flight.
- [Local usage](#local-usage): run the unpublished CLI from this checkout in any repository.

## Local usage

No package is published yet ([#30](https://github.com/AlxBiermann/aletha/issues/30)); a checkout
of this repository gives you an `aletha` command in every directory. It needs `pnpm install` run
once in the checkout and Node 24 or newer (`.nvmrc`, `engines`): it runs the TypeScript sources.

Save this file as `aletha` in a directory on your `PATH` (here `~/.local/bin`), with
`/path/to/aletha` replaced by the path of your checkout:

```sh
#!/bin/sh
# Runs the Aletha CLI from the sources of a checkout; set ALETHA_HOME to use another one.
ALETHA_HOME="${ALETHA_HOME:-/path/to/aletha}"
BIN="$ALETHA_HOME/packages/cli/src/bin.ts"
if [ ! -f "$BIN" ]; then
  echo "aletha: no CLI at $BIN (set ALETHA_HOME to an Aletha checkout)" >&2
  exit 127
fi
exec node "$BIN" "$@"
```

Make it executable and check that your shell finds it (no output: add `~/.local/bin` to `PATH`):

```sh
chmod +x ~/.local/bin/aletha
command -v aletha
```

In another repository, `aletha --version` prints `0.0.0` today, and `aletha init detect` prints
five lines and writes nothing: `stack:`, `package manager:`, `typescript:`, `harness:` and `ci:`,
each with its value and the fact it rests on, such as
`package manager: pnpm (packageManager pnpm@11.25.0)`.

Why not the bundle `tools/vendor/aletha.mjs`: it has no `template/` beside it, so its `init` in
another repository stops with `no template at …/tools/vendor/template/create-verification-skill`
and writes nothing; from the sources `init` finds the template. Limits, until #30 ends them:

- `aletha` is whatever the checkout's current branch is; switch or pull, and it changes.
- `aletha init` writes into hooks and `.aletha/gate.json` how the repository calls the CLI, by
  default the package manager's form (`pnpm exec aletha`), which needs a package. `--cli aletha`
  writes `aletha` instead (stop hook `aletha hook stop --harness claude`); those hooks and checks
  then work only on machines with this launcher, not in CI.
- `@aletha/eslint-plugin` cannot be installed elsewhere without a package, so the guardrail
  presets, and the `ratchet` check `init` sets up with them, do not run there.
