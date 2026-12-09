import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import { describe, it } from "vitest";
import { noUnmanagedSubscribe } from "./no-unmanaged-subscribe.ts";

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const ruleTester = new RuleTester({ languageOptions: { parser: tseslint.parser } });
const CORE = 'import { Component, Directive, inject } from "@angular/core";';
const INTEROP = 'import { takeUntilDestroyed } from "@angular/core/rxjs-interop";';

/** A component whose class body is `body`, after the imports from Angular. */
function component(body: string, imports = `${CORE} ${INTEROP}`): string {
  return `${imports} @Component({ selector: "app-x", template: "" }) class X { ${body} }`;
}

/** The case `title`: one report that shows `shown` at the first `snippet` of a one-line `code`. */
function invalid(
  title: string,
  shown: string,
  code: string,
  snippet: string,
): RuleTester.InvalidTestCase {
  const column = code.indexOf(snippet) + 1;
  if (column === 0) throw new Error(`${snippet} not in ${code}`);
  const errors = [{ messageId: "unmanaged", data: { name: shown }, line: 1, column }];
  return { name: title, code, errors };
}

ruleTester.run("no-unmanaged-subscribe invalid", noUnmanagedSubscribe, {
  assertionOptions: { requireMessage: "messageId", requireData: true },
  valid: [],
  invalid: [
    invalid(
      "a subscribe in the constructor",
      "params",
      component("constructor() { this.route.params.subscribe(load); }"),
      "this.route",
    ),
    invalid(
      "a subscribe in a property initializer",
      "items$",
      component("sub = this.items$.subscribe(show);"),
      "this.items$",
    ),
    invalid(
      "a subscribe in ngOnInit",
      "changes$",
      component("ngOnInit() { this.changes$.subscribe(save); }"),
      "this.changes$",
    ),
    invalid(
      "a subscribe in ngOnChanges",
      "inputs",
      component("ngOnChanges() { inputs.subscribe(save); }"),
      "inputs.",
    ),
    invalid(
      "a subscribe in ngAfterContentInit",
      "changes",
      component("ngAfterContentInit() { this.items.changes.subscribe(count); }"),
      "this.items",
    ),
    invalid(
      "a subscribe in ngAfterViewInit",
      "events$",
      component("ngAfterViewInit() { this.events$.subscribe(draw); }"),
      "this.events$",
    ),
    invalid(
      "a subscribe in a function nested in a setup method",
      "ticks",
      component("ngOnInit() { const start = () => { this.ticks.subscribe(tick); }; start(); }"),
      "this.ticks",
    ),
    invalid(
      "a bracket member subscribe",
      "value$",
      component('ngOnInit() { this.value$["subscribe"](show); }'),
      "this.value$",
    ),
    invalid(
      "a call of a function as the receiver",
      "interval(…)",
      component("ticks = interval(1000).subscribe(tick);"),
      "interval(",
    ),
    invalid(
      "a call of a member as the receiver",
      "get(…)",
      component("ngOnInit() { this.http.get(url).subscribe(show); }"),
      "this.http",
    ),
    invalid(
      "takeUntilDestroyed before another operator ends nothing",
      "pipe(…)",
      component("ngOnInit() { this.a$.pipe(takeUntilDestroyed(), map(f)).subscribe(show); }"),
      "this.a$",
    ),
    invalid(
      "a private member",
      "#items",
      component("ngOnInit() { this.#items.subscribe(show); }"),
      "this.#items",
    ),
    invalid(
      "an aliased import of Component",
      "data",
      'import { Component as Widget } from "@angular/core"; @Widget({}) class X { constructor() { this.route.data.subscribe(load); } }',
      "this.route",
    ),
    invalid(
      "a Directive",
      "clicks",
      'import { Directive } from "@angular/core"; @Directive({ selector: "[x]" }) class X { ngOnInit() { this.clicks.subscribe(log); } }',
      "this.clicks",
    ),
    invalid(
      "a receiver through `as`",
      "obs",
      'import { Component } from "@angular/core"; @Component({}) class X { ngOnInit() { (this.obs as Observable<number>).subscribe(log); } }',
      "(this.obs",
    ),
    invalid(
      "a takeUntilDestroyed from another module ends nothing",
      "pipe(…)",
      component(
        "constructor() { this.events$.pipe(takeUntilDestroyed()).subscribe(log); }",
        `${CORE} import { takeUntilDestroyed } from "./teardown";`,
      ),
      "this.events$",
    ),
    ...["ngDoCheck", "ngAfterContentChecked", "ngAfterViewChecked"].map((hook) =>
      invalid(
        `a subscribe in ${hook}, which runs on every change-detection pass`,
        "state$",
        component(`${hook}() { this.state$.subscribe(save); }`),
        "this.state$",
      ),
    ),
    invalid(
      "takeUntilDestroyed() without a DestroyRef in a hook has no injection context",
      "pipe(…)",
      component("ngOnInit() { this.events$.pipe(takeUntilDestroyed()).subscribe(log); }"),
      "this.events$",
    ),
    invalid(
      "takeUntilDestroyed() in an effect callback in the constructor has no injection context",
      "pipe(…)",
      component(
        "constructor() { effect(() => { this.events$.pipe(takeUntilDestroyed()).subscribe(log); }); }",
      ),
      "this.events$",
    ),
    invalid(
      "takeUntilDestroyed() in a timer callback in the constructor has no injection context",
      "pipe(…)",
      component(
        "constructor() { setTimeout(() => this.events$.pipe(takeUntilDestroyed()).subscribe(log)); }",
      ),
      "this.events$",
    ),
    invalid(
      "takeUntilDestroyed() in a deferred callback in a field initializer has no injection context",
      "pipe(…)",
      component("sub = defer(() => this.events$.pipe(takeUntilDestroyed()).subscribe(log));"),
      "this.events$",
    ),
    invalid(
      "takeUntilDestroyed() in a function declared in the constructor has no injection context",
      "pipe(…)",
      component(
        "constructor() { function later(events$) { events$.pipe(takeUntilDestroyed()).subscribe(log); } queue(later); }",
      ),
      "events$.pipe",
    ),
    invalid(
      "a subscribe in an accessor initializer",
      "items$",
      component("accessor sub = this.items$.subscribe(show);"),
      "this.items$",
    ),
    invalid(
      "a receiver through a non-null assertion",
      "obs",
      component("ngOnInit() { this.obs!.subscribe(log); }"),
      "this.obs",
    ),
    invalid(
      "a receiver through `satisfies`",
      "obs",
      component("ngOnInit() { (this.obs satisfies Observable<number>).subscribe(log); }"),
      "(this.obs",
    ),
    invalid(
      "a template-literal subscribe key",
      "obs",
      component("ngOnInit() { this.obs[`subscribe`](log); }"),
      "this.obs",
    ),
  ],
});

ruleTester.run("no-unmanaged-subscribe valid", noUnmanagedSubscribe, {
  valid: [
    {
      name: "takeUntilDestroyed ends the subscription",
      code: component(
        "ngOnInit() { this.route.params.pipe(map(f), takeUntilDestroyed(this.destroyRef)).subscribe(load); }",
      ),
    },
    {
      name: "takeUntilDestroyed in the constructor without a destroyRef",
      code: component("constructor() { this.items$.pipe(takeUntilDestroyed()).subscribe(show); }"),
    },
    {
      name: "takeUntilDestroyed() without a DestroyRef in a field initializer",
      code: component("sub = this.items$.pipe(takeUntilDestroyed()).subscribe(show);"),
    },
    {
      name: "an arrow function field is an event handler",
      code: component("onSave = () => { this.http.post(url, body).subscribe(done); };"),
    },
    {
      name: "a function expression field is an event handler",
      code: component("onSave = function () { this.http.post(url, body).subscribe(done); };"),
    },
    {
      name: "an arrow function field through `as` is an event handler",
      code: component(
        "onSave = (() => { this.http.post(url, body).subscribe(done); }) as Handler;",
      ),
    },
    {
      name: "an aliased takeUntilDestroyed",
      code: component(
        "constructor() { this.items$.pipe(untilDestroyed()).subscribe(show); }",
        `${CORE} import { takeUntilDestroyed as untilDestroyed } from "@angular/core/rxjs-interop";`,
      ),
    },
    {
      name: "a subscribe in an event handler",
      code: component("save() { this.http.post(url, body).subscribe(done); }"),
    },
    {
      name: "a subscribe in ngOnDestroy",
      code: component("ngOnDestroy() { this.flush$.subscribe(done); }"),
    },
    {
      name: "a subscribe in a static initializer runs once, not per component",
      code: component("static shared = source.subscribe(log);"),
    },
    {
      name: "a service",
      code: 'import { Injectable } from "@angular/core"; @Injectable() class S { constructor() { this.events$.subscribe(log); } }',
    },
    {
      name: "a plain class",
      code: `${CORE} class P { constructor() { this.events$.subscribe(log); } }`,
    },
    {
      name: "a local Component decorator",
      code: "function Component(options) { return (target) => target; } @Component({}) class X { constructor() { this.events$.subscribe(log); } }",
    },
    {
      name: "a Component from another module",
      code: 'import { Component } from "./component"; @Component({}) class X { constructor() { this.events$.subscribe(log); } }',
    },
    {
      name: "a type-only import of Component",
      code: 'import type { Component } from "@angular/core"; @Component({}) class X { constructor() { this.events$.subscribe(log); } }',
    },
    {
      name: "a type-only specifier of Component",
      code: 'import { type Component } from "@angular/core"; @Component({}) class X { constructor() { this.events$.subscribe(log); } }',
    },
    {
      name: "a class nested in a setup method is not the component",
      code: component(
        "ngOnInit() { class Inner { constructor() { this.events$.subscribe(log); } } }",
      ),
    },
    {
      name: "a method named subscribe through a variable is out of reach",
      code: component("ngOnInit() { const key = 'subscribe'; this.events$[key](log); }"),
    },
    {
      name: "the component's own code with inject and no subscribe",
      code: component(
        "route = inject(ActivatedRoute); ngOnInit() { this.title = this.route.snapshot.title; }",
      ),
    },
  ],
  invalid: [],
});
