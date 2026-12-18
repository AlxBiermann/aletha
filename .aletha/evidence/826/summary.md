## Summary

Vue and Nuxt projects need Aletha to check component scripts, not just standalone JavaScript and TypeScript files. `aletha init` now includes `.vue` files in the baseline, full gate and edit checks, and tells adopters which parser to install. This also works in local mode when a component is the only lintable file.

## Changes

- Apply the Vue preset once, even when both Vue and Nuxt are detected, alongside every other matching preset.
- Check regular and setup scripts with `node` and the stack rules. Keep JSX and TSX render functions working alongside plain TypeScript assertions. A watcher that only writes derived state counts as `aletha/no-derived-watch`.
- List `vue-eslint-parser` after the Aletha plugin or, for TypeScript, after `typescript-eslint`. Init changes no adopter manifest.
- Pin `vue-eslint-parser` 10.5.1 as a CLI development dependency for the real ESLint tests. No Vue plugin or runtime dependency was added.
- Exercise both script languages, full and one-file failures, local Nuxt and mixed Angular, React and Vue projects. The CLI drive checks the Vue and Nuxt installation steps.

## After merge

none

## Risks and deviations

The protected root lockfile changes. `pnpm audit --audit-level high` passed with one low advisory. The checks cover component scripts, not Vue template markup. The issue Scope now includes the shared gate-plan fixture and its CLI testing entry to stay under the test line limit, the local mixed-stack test and the `init-local` and `init-detect` maps. The baseline is unchanged.

## Untested until merge

none
