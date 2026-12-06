## Summary

A tag `v<version>` on `main` now publishes the npm packages `aletha` and `eslint-plugin-aletha` from GitHub Actions with npm Trusted Publishing and provenance, so the repository holds no npm token. Before anything is built, the workflow refuses a tag that differs from the CLI's version and a commit that is not on `main`. The README and the website's install page now name `npx aletha init` as the install command from `v0.1.0` on, and keep the checkout as the path until then.

## Changes

- New workflow `.github/workflows/release.yml`: runs only for `v*` tags, has only `contents: read` and `id-token: write`, pins its actions to the SHAs `gate.yml` uses, uses no dependency cache, and runs `npm publish --provenance --access public` for both packages after the pack tests pass.
- New `tools/ci/release-version.mjs`: exits 1 with `::error::release: …` when the tag differs from `packages/cli/package.json`'s version (it names both versions), when the tagged commit is not on `origin/main` (which it fetches first), or when npm is older than 11.5.1.
- New `tools/ci/release-workflow.test.mjs`: checks the workflow's trigger, permissions, missing token, pins and step order, and runs `release-version.mjs` in a scratch git repository with an `origin`.
- `docs/architecture/release.md` describes the release and the owner steps; `README.md` gets an Install section and `docs/site/install.html` a "From npm" section, both with `npx aletha init`.
- `tools/gate/checks/dead-code.json`: an entry for `release-version.mjs`.

## After merge

- On npmjs.com, for the package `aletha`: Settings, Trusted Publisher, GitHub Actions, with organization or user `AlxBiermann`, repository `aletha`, workflow filename `release.yml`, environment name left empty, and under Allowed actions tick `npm publish` (a configuration created after 2026-09-03 otherwise allows only `npm stage publish`, and the workflow runs `npm publish`).
- Do the same for the package `eslint-plugin-aletha`, again with `npm publish` ticked under Allowed actions.
- Within 2 days of registering (npm expires a new trusted publisher configuration without a successful publish in 2 days), on an up-to-date `main` whose `packages/cli/package.json` says `0.1.0`, run `git tag v0.1.0 && git push origin v0.1.0`, then watch the `release` run in the Actions tab.
- Check `npm view aletha version` and `npm view eslint-plugin-aletha version`: each should print `0.1.0`.

## Risks and deviations

- The packages publish one after the other. If the second publish fails, the first stays on npm: fix the cause, bump the version and tag again.
- The README and the install page add the dev dependencies `init` prints in its next steps (`pnpm add -D aletha eslint eslint-plugin-aletha typescript-eslint`) after `npx aletha init`, because `init` writes `pnpm exec aletha` into hooks and CI and changes no manifest. The ticket asked only for `npx aletha init`.
- The install page now shows `0.1.0`, the current version, as its version and in the `--version` example (it said `0.0.0`).

## Untested until merge

- Nothing here could publish to npm. The OIDC exchange, provenance, and the trusted-publisher registration first run with the `v0.1.0` tag.
- Whether the runner's Node 24 ships npm 11.5.1 or newer: the refusal step stops the run before building if it does not.
- zizmor 1.32.0 ran locally (`--offline --no-config .github`) with no findings; CI's `workflow-lint` runs it again.
