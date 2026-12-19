# Ruff upgrade recordings

Run from the Aletha repository root with Node 24, `uvx` (recorded with uv 0.13.7),
`jq` and the workspace tools installed. Only recording needs the pinned Ruff binaries;
the consumer tests replay SARIF offline. Use a fresh directory, never the live checkout.

```sh
set -eu
fixtures=$PWD/fixtures/sarif/ruff
work=$(mktemp -d)
work=$(cd "$work" && pwd -P)
node --input-type=module -e '
  import { initScratchGit } from "./fixtures/git/scratch.ts";
  for (const target of ["coverage", "pin"]) {
    const env = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
    initScratchGit({ cwd: process.argv[1], env, target, quiet: true });
  }' "$work"
record() {
  printf 'ruff==%s\n' "$1" >requirements.txt
  uvx "ruff@$1" check --config .aletha/ratchet/ruff.toml --ignore-noqa \
    --output-format sarif --output-file "../$2.sarif" --exit-zero .
}
```

## Exclusions, fixed Ruff 0.17.6

`before.toml` is `fixtures/sarif/ruff/ruff.toml` from the parent of `e39fbc2604d6`
(before #904). Run both configs over the same tracked files, including the ignored probe
and the nested and root copies. `probe-grown.py` is not used.

```sh
(
  cd "$work/coverage"
  mkdir -p .aletha/ratchet
  cp "$fixtures/probe.py" .
  printf 'probe.py\n' >.gitignore
  cp .gitignore .ignore
  for d in src/build src/dist src/out build/lib dist out node_modules/pkg src/node_modules/pkg; do
    mkdir -p "$d"
    cp "$fixtures/package.py" "$d/"
  done
  cp "$fixtures/upgrade/before.toml" .aletha/ratchet/ruff.toml
  git add -f .
  record 0.17.6 before
  cp "$fixtures/ruff.toml" .aletha/ratchet/ruff.toml
  record 0.17.6 after
)
node_modules/.bin/prettier --parser json "$work/before.sarif" >"$work/formatted-before.sarif"
```

The first report is `before.sarif` (Prettier layout). The second already exists as
`../base.sarif`: the fresh run matched its parsed JSON after relocating the root.
Only the three nested copies add results. Neither dependencies nor root outputs enter.

## Pin only, fixed PLR0913 config

```sh
(
  cd "$work/pin"
  mkdir -p .aletha/ratchet
  cp "$fixtures/package.py" "$fixtures/upgrade/probe.ipynb" .
  cp "$fixtures/upgrade/pin.toml" .aletha/ratchet/ruff.toml
  git add -f .
  record 0.5.7 0.5.7
  record 0.6.0 0.6.0
)
for v in 0.5.7 0.6.0; do
  jq -e 'if all(.runs[].results[]; .ruleId == "PLR0913" and (has("ruleIndex") | not))
    then .runs[].tool.driver.rules |= map(select(.id == "PLR0913"))
    else error("unexpected rule references") end' \
    "$work/$v.sarif" >"$work/recorded-$v.sarif"
done
```

Ruff 0.5.7 reports the module; 0.6.0 also finds the notebook cell. Both old releases
include their entire rule catalog, even disabled rules. The committed `0.5.7.sarif`
and `0.6.0.sarif` omit only unreferenced catalog entries (about 1.3 MB per log).
No results, driver versions or locations are edited.

The recorded absolute roots were `file:///private/tmp/aletha-ruff-upgrade-1060/coverage/`,
`file:///private/tmp/aletha-ruff-upgrade-1060/pin/` and, for the existing after log,
`file:///private/tmp/aletha-ruff-probe/`. Compare JSON after replacing just those prefixes
in scratch copies with the corresponding fresh `file:` URIs. The tests do that relocation
per checkout. Recorded output demonstrates what the pinned runs found, not which binary a
consumer actually invoked, whether all its tools ran or whether its host enforces review.
