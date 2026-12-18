## Summary

Review the two Angular ESLint dev dependencies and their lockfile entries. In Angular repositories, `aletha init` and `aletha init --local` now configure the ratchet to check templates on full runs and individual edits. Existing comments count against the component or HTML file; a new comment above that file's baseline turns the row red.

## Changes

- Apply the Angular source rules alongside every other matching stack's rules, even when Angular is not the first match.
- Parse external HTML and inline templates with the same `node` rules, attributing inline findings to the TypeScript component. A template comment containing `@ts-expect-error` still counts.
- List `typescript-eslint`, `@angular-eslint/template-parser` and `@angular-eslint/eslint-plugin-template` before baseline creation. Local setup also names them in the install command and the row's fix.
- Include HTML in the edit filter and local source search only for Angular. `aletha update` uses the same filter when it renders a new gate.
- Set up the local ratchet even when an Angular template is the only lintable file. Local setup still installs `review-task` and keeps the `review` check after `evidence`.
- Pin both Angular template packages to `22.8.0` for the real ESLint tests. The dependency audit on the updated PR passed.

## After merge

none

## Risks and deviations

- Angular enables TypeScript parsing even if the workspace root does not list TypeScript or have a `tsconfig.json`. Every non-ignored `.html` file in that repository is treated as an Angular template.
- The Angular ESLint processor skips inline templates when the `Component` decorator is aliased or the `template` property name is quoted. Use `@Component({ template: ... })` or an external template.
- Review extended scope to the `no-comments` rule and its feature map: the template parser presents HTML comments as block comments, but TypeScript directives only apply in scripts. The same P4 command now checks both ordinary and directive-like comments.
- Scope was extended to keep the local caller, its test and the local and update maps consistent, and to split gate input validation and its tests at the file limits. Sharing the configured-tool assertions lowered only `packages/cli/src/init/setup/run.test.ts` from 1,172 to 1,163 measured lines in the baseline.

## Untested until merge

none
