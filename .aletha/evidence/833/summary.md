## Summary

The ticket asked `aletha init` to recognise Solid repositories, the first slice of the Solid stack
(#690). `aletha init detect` and `aletha init` now print `stack: solid (dependency solid-js)` for a
repository with the dependency `solid-js` (a SolidStart app depends on it too), where they printed
`stack: node` before. The ratchet config and the ratchet row's edit filter that `init` writes also
skip `.vinxi/`, the build folder of SolidStart 1. The stack still gets the `node` preset: the
preset is a later ticket of #690.

## Changes

- `aletha init detect` names a repository with `solid-js` in `dependencies` or `devDependencies`
  stack `solid`, also a Vite app with Solid; Electron next to it stays `electron`.
- The `node` fallback's fact names the new row:
  `no dependency electron, next, @angular/core, nuxt, vue, solid-js, or vite with react`.
- The `eslint.config.ratchet.mjs` that `init` writes ignores `**/.vinxi/**`, and the ratchet row's
  edit command skips files below `.vinxi/`; `.output/` was ignored already (#822).
- A detection fixture `fixtures/init/detect/solid/` (`@solidjs/start` and `solid-js`), a new case
  in the `init-detect` driver (the Vue case and it now share one helper) and map, and the facts in
  `docs/architecture/init.md` and `init-gate.md`.

## After merge

none

## Risks and deviations

- The ticket said `@solidjs/start` 2.2 peers on `@vinxi/*`; it does not. SolidStart 1.x runs on
  Vinxi and writes `.vinxi/` and `.output/`; SolidStart 2 (2.2.5 on npm) builds with Vite into
  `dist/` and Nitro's `.output/`, both ignored already. `.vinxi` is still added, for SolidStart 1
  apps; the issue's goal text now says so.
- A root with `solid-js` next to `vite` and `react` (for example a monorepo with a Solid app and a
  React app) used to be `vite-react` with the `react` preset and is now `solid`, which gets only
  the `node` preset until the Solid preset lands (#690). The row order is what the ticket asks
  (first match wins; the Solid row before `vite-react`); such mixed roots are rare.
- `.vinxi` is ignored for every stack: a repository whose own source lives in a folder named
  `.vinxi` would leave the ratchet. The name is Vinxi's build output by convention.
- Repositories already set up with `aletha init` keep their old ratchet config; only a new `init`
  writes `**/.vinxi/**`.
- `tools/vendor/aletha.mjs` and the example output in `docs/site/cli.html` keep the old fallback
  text until the next promote (#891).

## Untested until merge

none
