import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import { describe, it } from "vitest";
import { noDerivedStateEffect } from "./no-derived-state-effect.ts";

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const ruleTester = new RuleTester({ languageOptions: { parser: tseslint.parser } });
const CORE = 'import { Component, Directive, effect } from "@angular/core";';
const COPY = "ngOnChanges() { this.label = this.title; }";
const WRITE = "effect(() => total.set(price()));";

function component(body: string): string {
  return `${CORE} @Component({}) class X { ngOnChanges() { ${body} } }`;
}

function invalid(
  title: string,
  code: string,
  name: string,
  key = "effect(",
): RuleTester.InvalidTestCase {
  const column = code.indexOf(key) + 1;
  if (column === 0) throw new Error(`${key} not in ${code}`);
  const messageId = key.startsWith("ngOnChanges") ? "onChanges" : "effect";
  return { name: title, code, errors: [{ messageId, data: { name }, line: 1, column }] };
}

ruleTester.run("no-derived-state-effect invalid", noDerivedStateEffect, {
  assertionOptions: { requireMessage: "messageId", requireData: true },
  valid: [],
  invalid: [
    invalid("an expression arrow writing a signal", `${CORE} ${WRITE}`, "total"),
    invalid(
      "an update in a function expression, with options",
      `${CORE} effect(function () { state.total.update(n => n + price()); }, { injector });`,
      "total",
    ),
    invalid(
      "the last member of the first of several writes",
      `${CORE} effect(() => { this.cart.total.set(price()); count.update(increment); });`,
      "total",
    ),
    invalid(
      "an aliased effect and a bracket write",
      'import { effect as run } from "@angular/core"; run(() => this["total"]["set"](price()));',
      "total",
      "run(",
    ),
    invalid(
      "an Angular namespace import",
      'import * as ng from "@angular/core"; ng.effect(() => total.set(price()));',
      "total",
      "ng.effect(",
    ),
    invalid(
      "the first field copied in a component",
      component("this.label = this.title; this.enabled = !!this.title;"),
      "label",
      "ngOnChanges",
    ),
    invalid(
      "a directive with a single unbraced branch",
      `${CORE} @Directive({}) class X { ngOnChanges() { if (this.name) this.label = this.name; } }`,
      "label",
      "ngOnChanges",
    ),
    invalid(
      "blocks, else-if and a final assignment",
      component(
        'if (a) { this.label = a; this.id = b; } else if (b) this.label = b; else { this.label = ""; } this.done = true;',
      ),
      "label",
      "ngOnChanges",
    ),
    invalid(
      "a renamed decorator",
      `import { Directive as D } from "@angular/core"; @D({}) class X { ${COPY} }`,
      "label",
      "ngOnChanges",
    ),
    invalid(
      "a signature without a body followed by the implementing method",
      `${CORE} @Component({}) class X { ngOnChanges(): void; ${COPY} }`,
      "label",
      "ngOnChanges() {",
    ),
  ],
});

const outsideWork = [
  'localStorage.setItem("key", value);',
  "log();",
  "console.log(value);",
  "events.subscribe(save);",
];

ruleTester.run("no-derived-state-effect valid", noDerivedStateEffect, {
  valid: [
    ...outsideWork.flatMap((work) => [
      `${CORE} effect(() => { total.set(price()); ${work} });`,
      component(`this.label = this.title; ${work}`),
    ]),
    `${CORE} effect(() => {});`,
    `${CORE} effect(() => localStorage.setItem("key", value));`,
    `${CORE} effect(() => { const p = price(); total.set(p); });`,
    `${CORE} effect(() => { if (ready) total.set(price()); });`,
    `${CORE} effect(() => total[set](price()));`,
    `${CORE} effect(save);`,
    `import { effect } from "./other"; ${WRITE}`,
    `function effect(run) { run(); } ${WRITE}`,
    `${CORE} function run(effect) { ${WRITE} }`,
    `import type { effect } from "@angular/core"; ${WRITE}`,
    `import { type effect } from "@angular/core"; ${WRITE}`,
    component(""),
    component("if (ready) this.label = title; else { this.id = 0; log(); }"),
    component("if (ready) { save(); } else this.label = title;"),
    component("this.label += title;"),
    component("this.model.label = title;"),
    component("other.label = title;"),
    component("this[field] = title;"),
    `${CORE} class X { ${COPY} }`,
    `${CORE} @Component({}) class X { static ${COPY} }`,
    `${CORE} @Component({}) class X { start() { class Y { ${COPY} } } }`,
    `${CORE} function run(Component) { @Component({}) class X { ${COPY} } }`,
    `import { Component } from "./other"; @Component({}) class X { ${COPY} }`,
    `import type { Directive } from "@angular/core"; @Directive({}) class X { ${COPY} }`,
    `import { type Component } from "@angular/core"; @Component({}) class X { ${COPY} }`,
  ],
  invalid: [],
});
