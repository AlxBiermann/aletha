## Summary

Reference fixtures (#161) are their own small pnpm projects under `fixtures/reference/<name>/`, with their own manifest, lockfile and workspace file, and the `fixtures` CI job installs and starts them. `fixtures/` is an agent path, so until now an agent could change a fixture's dependencies, or add a `.pnpmfile.cjs` that pnpm runs during install even with `--ignore-scripts`, in a PR that merges without you. After this PR, every pnpm lockfile, workspace file and pnpmfile at any depth, and each reference fixture's `package.json`, needs your merge, exactly like the root ones. Fixture source code and test data stay agent paths.

## Changes

- `.trellis/policy.json`: `pnpm-lock.yaml`, `pnpm-workspace.yaml` and `.pnpmfile.*` now match at any depth (`**/…`), and `fixtures/reference/*/package.json` is new. It uses the existing "agent path, except these protected names" rule, the same one that keeps `docs/prd.md` yours inside `docs/`.
- `.github/CODEOWNERS` is regenerated from the policy, so GitHub asks for your review on the same files.
- `.npmrc` at any depth was already protected; pnpm 11.25.0 still reads the registry and login settings from a project-level `.npmrc` (checked on this machine), so it stays that way. A fixture case now pins it.
- The case files both matchers share (the product's and the Stage 0 scripts') pin the new verdicts: a fixture's `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `.pnpmfile.cjs`/`.mjs`, `.npmrc` and a nested `packages/foo/pnpm-lock.yaml` need you; `packages/cli/package.json`, fixture source (`src/App.jsx`, `src/App.tsx`), `vite.config.js`, `smoke.mjs` and `fixtures/policy/valid.json` do not.
- `AGENTS.md` ("Protected paths") and `docs/architecture.md` ("Protected instruction surface") say so.

## After merge

none

## Risks and deviations

- What stays an agent path in a fixture folder, and why that is acceptable: the fixture's source, `index.html`, `vite.config.*` and `smoke.mjs`. The `fixtures` job runs them as PR code anyway, with a read-only token that no step gets, no secret and no cache, so changing them cannot reach anything worth stealing; they cannot change what gets installed. A `package.json` deeper inside a fixture (a workspace package of the fixture) also stays an agent path: the install uses `--frozen-lockfile`, so any dependency change there also changes the fixture's protected lockfile, and the job only runs the fixture root's `smoke` script.
- pnpm refuses a workspace file named `pnpm-workspace.yml` (checked with pnpm 11.25.0), so only the `.yaml` name is protected. The workspace file can name a pnpmfile at any path and a registry; it is protected, so that cannot be used to get around this.
- `fixtures/reference/*/package.json` covers exactly the manifests the `fixtures` job discovers. A fixture placed at another depth would not be discovered by that job.
- Besides the shared case files, the policy-floor test in `tools/gate/checks/protected-paths.test.mjs` had to change: it pinned the old root-only `pnpm-lock.yaml` pattern and now pins `**/pnpm-lock.yaml`, plus the fixture files.
- I also updated `docs/architecture.md`: the "Protected instruction surface" paragraph, which is not named in the ticket's original Scope (I added the file to the Scope), and, now that #161 has merged, two bullets of its "Reference fixtures" section: "Agent paths, for now" is rewritten as "What needs the owner" (which fixture files need you and which stay agent paths), and "Proofs and the network" no longer asks a new fixture to prove that none of its files is protected.
- Checked against the real fixture now on `main`: of the nine files in `fixtures/reference/vite-react/`, `package.json`, `pnpm-lock.yaml` and `pnpm-workspace.yaml` need you; `index.html`, `smoke.mjs`, `vite.config.js` and `src/` stay agent paths. `.github/CODEOWNERS` regenerates unchanged after the merge of `main`.
- #161's proof P4 ("no fixture file is a protected path", in `.trellis/evidence/161/`) no longer holds after this PR: three of the fixture's files are now protected. That is the intent of this ticket; proofs of a merged ticket are never re-run, so nothing goes red. A new fixture's PR now always waits for your merge.

## Untested until merge

- The `protected-paths` CI job judges each PR with the policy on `main`, so the new protection applies to PRs checked after this one merges, not to this PR.
