## Summary

The ticket asked for the second rule of the `node` preset of `@trellis/eslint-plugin`: PRD G-1's "keine Kommentare". The plugin now has the rule `trellis/no-comments`, and the `node` preset turns it on as `error` next to `no-imperative-timers`. It reports every comment once, with a message that says where the knowledge goes instead, and lets through only two of the directives TypeScript reads. This repo's own lint still does not load the plugin: #171 turns the preset on with `no-comments` off until you decide on #16.

## Changes

- New rule `trellis/no-comments` (no options, no autofix, no suggestion): one report per line or block comment, JSDoc included, located at the whole comment; comments inside JSX and inside a template literal's `${}` count, while strings, template text, regular expressions and JSX text that only look like comments do not, and a shebang is never reported.
- Two exemptions, each only where TypeScript reads it: a `/// <reference …/>` before the first token of the file (after code it is reported), and a `@ts-expect-error` comment, with or without a description.
- Everything else is reported, because the PRD names no exception and each has a home outside the file: `eslint-` directives, `@ts-ignore`, `@ts-nocheck`, `@ts-check`, `// @vitest-environment`, `/*! … */` licence headers and JSDoc on exports. A repo that needs them sets the rule `off` for those files in its config.
- Its message: "Comments drift from the code they describe. Fix: say it in code (a clearer name, an extracted function, a type, or a test that pins the behaviour); put a tool setting in the tool's config; record the reason for a decision in the commit message or the architecture doc."
- The `node` preset sets `trellis/no-comments` to `error`; the plugin tests hold it there and hold the message to the `. Fix: ` contract.
- A new fixture `fixtures/eslint-plugin/node/comments.ts`, linted by the `eslint-node-preset` driver with its exact three reports; the feature map describes the rule.

## After merge

none

## Risks and deviations

- The ticket was tightened before start: the exact exemption forms (triple-slash reference only before the first token, as TypeScript reads it; `@ts-expect-error` by TypeScript's own patterns, description optional), the list of comment forms that stay reported, no autofix or suggestion, one report per comment so the ratchet counts comments per file, the extra rule test cases, a driver proof (P5), and one message clause, "put a tool setting in the tool's config", for directive comments.
- Licence headers and JSDoc on exported declarations are reported (narrow reading of "every comment"). Turning the rule on for a codebase with many comments needs the ratchet's baseline (#169, #171) or a config entry that turns it off for some files.
- `@ts-expect-error` is matched exactly as TypeScript's scanner does, so `// @ts-expect-errorx` also passes, as TypeScript also treats it as the directive.
- The bundle of #170 holds this rule only once it is promoted after this merge.

## Untested until merge

none
