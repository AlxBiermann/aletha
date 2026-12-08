## Summary

The ticket asked `aletha init` to recognise an Angular repository, the first slice of the Angular
stack (#689). `aletha init detect` and `aletha init` now print `stack: angular (dependency
@angular/core)` for a repository with the dependency `@angular/core`, where they printed
`stack: node` before. The ratchet config and the ratchet row's edit filter that `init` writes skip
Angular's build cache `.angular/`, and the first policy protects `angular.json`. Angular still gets
the `node` preset: the Angular preset is a later ticket of #689.

## Changes

- `aletha init detect` names a repository with `@angular/core` in `dependencies` or
  `devDependencies` stack `angular`; Electron next to Angular stays `electron`, Angular next to
  `vite` and `react` is `angular`.
- The `node` fallback's fact names every stack row, built from the table:
  `no dependency electron, next, @angular/core, or vite with react`.
- The `eslint.config.ratchet.mjs` that `init` writes ignores `**/.angular/**`, and the ratchet
  row's edit command skips `.angular/` files.
- The `.aletha/policy.json` that `init` writes protects `**/angular.json`.
- A detection fixture `fixtures/init/detect/angular/`, a new case in the `init-detect` driver and
  map, and the facts in `docs/architecture/init.md`, `init-gate.md`, `init-policy.md` and
  `stack-packs.md`.

## After merge

none

## Risks and deviations

- A root with `@angular/core` next to `vite` and `react` (for example an Nx monorepo with Angular
  and React apps) used to be `vite-react` with the `react` preset and is now `angular`, which gets
  only the `node` preset until the Angular preset lands (#800/#805): its React code loses the
  react rules until then. The row order is what the ticket asks; such mixed roots are rare.
- Repositories already set up with `aletha init` keep their old policy and ratchet config; only a
  new `init` writes `**/angular.json` and `**/.angular/**`.
- The example output in `docs/site/cli.html` (protected) and `tools/vendor/aletha.mjs` keep the old
  fallback text until the next promote, as the ticket says.

## Untested until merge

none
