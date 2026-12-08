## Summary

Ticket #800 asked for an `angular` preset in `@aletha/eslint-plugin` with its first rule. A consumer
can now add `aletha.configs.angular` to a flat config. The rule `aletha/no-unmanaged-subscribe` then
reports each `subscribe` in the code that sets an Angular component or directive up, since that
subscription keeps running after the component is destroyed. Each report names the fix: the
`async` pipe, `toSignal()`, or `.pipe(takeUntilDestroyed(this.destroyRef))`.

## Changes

- New preset `configs.angular` (`aletha/angular`) turns `aletha/no-unmanaged-subscribe` on as
  `error`. It sits next to `react` and `electron` and stacks with the other presets.
- The rule reports `<receiver>.subscribe(…)` (also `["subscribe"]`) in the constructor, instance
  property initializers, `ngOnInit`, `ngOnChanges`, `ngAfterContentInit` and `ngAfterViewInit`
  (functions nested in them included) of a class decorated with `Component` or `Directive` from
  `@angular/core`.
- It leaves alone a `pipe(…)` that ends with `takeUntilDestroyed` from
  `@angular/core/rxjs-interop`, other methods (event handlers, `ngOnDestroy`), services, plain
  classes, a `Component` that is not Angular's, and type-only imports.
- New fixtures `fixtures/eslint-plugin/angular/` and `angular-preset.config.mjs`, and a new
  feature map `eslint-angular-preset` with its driver. The `eslint-node-preset` map and
  `docs/architecture/eslint-plugin.md` now name the new preset.

## After merge

none

## Risks and deviations

- I edited the ticket's Goal openly. Its list of exemptions said a `takeUntilDestroyed` from
  another module is not reported. The same Goal also says scope analysis decides what comes from
  Angular and that only Angular's `takeUntilDestroyed` exempts. The rule follows the second
  reading: a foreign `takeUntilDestroyed` does not end the subscription, so it is reported. The
  proof criteria did not change.
- The vendored bundle `tools/vendor/eslint-plugin.mjs` does not have the preset yet. The next
  routine promote adds it, and with it the bundle fixture config and the `PRESETS` entry the
  `eslint-plugin-bundle` drive needs. Until then that drive fails for the new preset, as the
  ticket expected.

## Untested until merge

none
