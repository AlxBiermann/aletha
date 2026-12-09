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
  field initializers, `ngOnInit`, `ngOnChanges`, `ngDoCheck`, `ngAfterContentInit`,
  `ngAfterContentChecked`, `ngAfterViewInit` and `ngAfterViewChecked` (functions nested in them
  included) of a class decorated with `Component` or `Directive` from `@angular/core`.
- It leaves alone a `pipe(…)` that ends with `takeUntilDestroyed` from
  `@angular/core/rxjs-interop` (without an argument only directly in the constructor and field
  initializers, not in a callback inside them, where Angular can find the `DestroyRef`), other
  methods and arrow-function fields
  (event handlers, `ngOnDestroy`), services, plain classes, a `Component` that is not Angular's,
  and type-only imports.
- New fixtures `fixtures/eslint-plugin/angular/` and `angular-preset.config.mjs`, and a new
  feature map `eslint-angular-preset` with its driver. The `eslint-node-preset` map and
  `docs/architecture/eslint-plugin.md` now name the new preset.

## After merge

none

## Risks and deviations

- I edited the ticket's Goal openly, twice. First: its list of exemptions said a
  `takeUntilDestroyed` from another module is not reported, while the same Goal says only
  Angular's `takeUntilDestroyed` exempts; the rule reports the foreign one. Second, after review:
  the three change-detection hooks (`ngDoCheck`, `ngAfter…Checked`) are reported too, a field
  holding an arrow function is an event handler and not reported, and `takeUntilDestroyed()`
  without an argument exempts only directly in the constructor and field initializers (in a hook
  or a callback nested in them Angular throws NG0203). The proof criteria did not change.
- Without type information the rule also reports `pipe(take(1))`, `first()` and a component's own
  `EventEmitter`, on purpose: such a source may never complete.
- The vendored bundle `tools/vendor/eslint-plugin.mjs` does not have the preset yet. The next
  routine promote adds it, and with it the bundle fixture config and the `PRESETS` entry the
  `eslint-plugin-bundle` drive needs. Until then that drive fails for the new preset, as the
  ticket expected.

## Untested until merge

none
