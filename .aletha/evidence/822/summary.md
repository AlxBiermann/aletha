## Summary

The ticket asked `aletha init` to recognise Nuxt and Vue repositories, the first slice of the
Vue/Nuxt stacks (#688). `aletha init detect` and `aletha init` now print
`stack: nuxt (dependency nuxt)` for a repository with the dependency `nuxt`, and
`stack: vue (dependency vue)` for one with `vue` and no `nuxt`, where they printed `stack: node`
before. The ratchet config and the ratchet row's edit filter that `init` writes skip Nuxt's
generated folders `.nuxt/` and `.output/`. Both stacks still get the `node` preset: the preset is a
later ticket of #688.

## Changes

- `aletha init detect` names a repository with `nuxt` in `dependencies` or `devDependencies` stack
  `nuxt` (also next to `vue`), and one with `vue` and no `nuxt` stack `vue`, also a Vite app with
  Vue; Electron next to either stays `electron`.
- The `node` fallback's fact names the new rows:
  `no dependency electron, next, @angular/core, nuxt, vue, or vite with react`.
- The `eslint.config.ratchet.mjs` that `init` writes ignores `**/.nuxt/**` and `**/.output/**`, and
  the ratchet row's edit command skips files below `.nuxt/` and `.output/`.
- Detection fixtures `fixtures/init/detect/nuxt/` and `fixtures/init/detect/vue/`, new cases in the
  `init-detect` driver and map, and the facts in `docs/architecture/init.md` and `init-gate.md`.

## After merge

none

## Risks and deviations

- A root with `vue` next to `vite` and `react` (for example a monorepo with a Vue app and a React
  app) used to be `vite-react` with the `react` preset and is now `vue`, which gets only the `node`
  preset until the Vue preset lands (#688): its React code loses the react rules until then. The
  same holds for `nuxt` next to `vite` and `react`. The row order is what the ticket asks (first
  match wins; Vue and Nuxt rows before `vite-react`); such mixed roots are rare.
- `.output` is ignored for every stack, not only Nuxt: a repository whose own source lives in a
  folder named `.output` would leave the ratchet. The name is Nitro's build output by convention.
- Repositories already set up with `aletha init` keep their old ratchet config; only a new `init`
  writes `**/.nuxt/**` and `**/.output/**`.
- `tools/vendor/aletha.mjs` and the example output in `docs/site/cli.html` keep the old fallback
  text until the next promote.

## Untested until merge

none
