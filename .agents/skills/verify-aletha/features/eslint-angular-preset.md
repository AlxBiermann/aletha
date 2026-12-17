---
covers:
  - "packages/eslint-plugin/src/rules/no-unmanaged-subscribe*"
  - "packages/eslint-plugin/src/rules/no-derived-state-effect*"
  - "fixtures/eslint-plugin/angular/**"
  - "fixtures/eslint-plugin/angular-preset.config.mjs"
last_verified: 2026-12-17
status: verified
---

# eslint-angular-preset

## Sub-features

- `configs.angular` of `@aletha/eslint-plugin` (`packages/eslint-plugin/src/index.ts`) is a flat
  config named `aletha/angular` that registers the plugin as `aletha` and sets
  `aletha/no-unmanaged-subscribe` and `aletha/no-derived-state-effect` to `error`.
  Like `configs.node` it has no `files` and no
  `ignores`, and it stacks with the other presets: all register the same plugin object. The
  plugin's `index.ts`, `message-contract.ts` and `plugin.test.ts` belong to feature
  `eslint-node-preset`; `messageContract` checks every preset, `angular` included.
- `aletha/no-derived-state-effect` (no options or autofix) reports an Angular `effect()` at
  the call when its arrow or function expression does nothing but call `.set()` or `.update()`.
  It names the first target's last member and recommends `computed(() => …)` or, for writable
  state, `linkedSignal()`.
- The same rule reports the instance method `ngOnChanges` at its key on a `Component` or
  `Directive` when it only assigns `this.field = …`, including assignments in `if` branches.
  It names the first field and recommends `input()` and `computed(() => …)`.
- Both checks resolve `@angular/core` imports by scope, including aliases and namespace members.
  Empty bodies, other statements, shadowed names, type-only imports and other modules pass.
  The checks are syntactic: they do not prove a `.set()` receiver is a signal or inspect the
  right side of an assignment for side effects.
- `aletha/no-unmanaged-subscribe` (`meta.type: "problem"`, no options, no autofix, no suggestion:
  which teardown fits is the author's call) reports every call `<receiver>.subscribe(…)`, also
  `<receiver>["subscribe"](…)` and a template-literal key, at the call, inside a class decorated
  with `Component` or `Directive` imported by name from `@angular/core` (also renamed,
  `@Component({…})` or bare `@Component`), in the code that runs when an instance is set up or on
  every change-detection pass: the constructor, instance field initializers (also an `accessor`
  field), and the instance methods `ngOnInit`, `ngOnChanges`, `ngDoCheck`, `ngAfterContentInit`,
  `ngAfterContentChecked`, `ngAfterViewInit` and `ngAfterViewChecked`, functions nested in them
  included. TypeScript's `as`, `!` and `satisfies` around the receiver change nothing.
- Not reported: a receiver `<source>.pipe(…)` whose last argument is a call of
  `takeUntilDestroyed` imported by name from `@angular/core/rxjs-interop` (also renamed), with an
  argument (`takeUntilDestroyed(this.destroyRef)`) anywhere, without one only directly in the
  constructor and field initializers, Angular's injection context; a `subscribe` in any other
  method (an event handler's request completes; `ngOnDestroy`), in a field whose value is an
  arrow function or function expression, also through `as`, `!` or `satisfies`
  (`onSave = () => …`, an event handler too), in a static initializer or
  static block, or in a class nested in the setup code; classes without either decorator (an
  `@Injectable` service, a plain class); a local `Component` decorator or one from another
  module; type-only imports (`import type`, `import { type Component }`).
- Reported on purpose: Scope analysis decides what comes from Angular, so a `takeUntilDestroyed`
  from another module is no exemption, and a `takeUntilDestroyed` before another operator in the
  `pipe` ends nothing. `takeUntilDestroyed()` without an argument in a hook, or in a function
  nested in the constructor or a field initializer (an `effect(() => …)` or timer callback), is
  reported: that code runs outside the injection context and Angular throws NG0203. The rule has
  no type information, so
  `pipe(take(1))`, `first()`, and a component-owned `EventEmitter` or form `valueChanges` are
  reported as well: `take(1)` on a source that never emits still leaks, and which source ends
  with the component is the author's to show with `takeUntilDestroyed`.
- Out of reach: a namespace import (`import * as ng from "@angular/core"; @ng.Component`), a
  `subscribe` in a setup method that the component inherits from a base class, a computed key
  that is not a literal (`obs[key](…)`), and a subscription through a helper the rule cannot
  follow (`this.watch(obs)` that subscribes elsewhere).
- Message, with the receiver shortened to its last member (`this.route.params` → `params`,
  `this.#items` → `#items`, a call → `get(…)`, `interval(…)`, `pipe(…)`): "`params.subscribe()`
  keeps running after the component is destroyed. Fix: bind the observable in the template with
  the `async` pipe, turn it into a signal with `toSignal()`, or end it with
  `.pipe(takeUntilDestroyed(this.destroyRef))` right before `subscribe`."

## How to get to it (user POV)

A consumer's flat config imports the plugin, sets `typescript-eslint`'s parser (decorators) and
adds both presets. The fixture config `fixtures/eslint-plugin/angular-preset.config.mjs` is that
consumer:

    import tseslint from "typescript-eslint";
    import aletha from "../../packages/eslint-plugin/src/index.ts";

    export default [
      { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
      aletha.configs.node,
      aletha.configs.angular,
    ];

From the repo root, `pnpm exec eslint --config fixtures/eslint-plugin/angular-preset.config.mjs fixtures/eslint-plugin/angular/subscriptions.ts`
prints four errors, each ending in `aletha/no-unmanaged-subscribe`, and exits 1. On
`fixtures/eslint-plugin/angular/derived.ts` it prints two `aletha/no-derived-state-effect`
errors and exits 1; on
`fixtures/eslint-plugin/angular/clean.ts` it prints nothing and exits 0. This repo has no Angular
code and no Angular dependency: the rule reads import sources only, and nothing here loads the
preset but the fixtures. The promoted bundle `tools/vendor/eslint-plugin.mjs` carries
`aletha/no-derived-state-effect` since #870 (`docs/architecture/eslint-plugin.md`).

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs eslint-angular-preset`. It runs the
repo's ESLint (`node_modules/eslint/bin/eslint.js`) from the repo root with
`--config fixtures/eslint-plugin/angular-preset.config.mjs --format json` (ESLint writes nothing,
so there is no temp copy) and asserts exact reports, each message containing `. Fix: `:

- `fixtures/eslint-plugin/angular/subscriptions.ts` exits 1 with `aletha/no-unmanaged-subscribe`
  at `11:28 interval(…)` (a property
  initializer of a component decorated through the alias `NgComponent`), `16:5 params` (the
  constructor), `20:5 get(…)` (a bracket `["subscribe"]` in `ngOnInit`) and `38:26 pipe(…)` (an
  arrow function nested in a directive's `ngAfterViewInit`); the event
  handler `save()` and the `pipe(takeUntilDestroyed(this.destroyRef))` subscription are not
  reported.
- `fixtures/eslint-plugin/angular/derived.ts` exits 1 with `aletha/no-derived-state-effect`
  at `10:5 effect()` (the cart's `total`) and `19:3 ngOnChanges` (the directive's `label`).
  The driver checks both complete fixes.
- `fixtures/eslint-plugin/angular/clean.ts` (an `@Injectable` service that subscribes in its
  constructor, `toSignal`, a template-bound observable, `takeUntilDestroyed(this.destroyRef)` in
  `ngOnInit`, an arrow-function field and a method as event handlers, a `computed` order id
  and an `effect` writing it to `localStorage`) exits 0 with no message.

## Gotchas

- The stacked `node` preset reports comments, timers and swallowing `catch` clauses: the fixtures
  have none (`interval` from `rxjs` is no global timer), so only the Angular rules report.
  A comment added to a fixture changes the driver's expected reports.
- ESLint's default parser reads no TypeScript decorators: the consumer needs `typescript-eslint`'s
  parser, which the fixture config sets for `**/*.ts`.
- Nothing type-checks or installs the fixtures' imports (`@angular/core`, `rxjs`): they are text
  for ESLint only.
- ESLint's stylish output drops the message's final full stop; the JSON output keeps it.
