import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import { describe, it } from "vitest";
import { noDerivedCreateEffect } from "./no-derived-create-effect.ts";

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const ruleTester = new RuleTester({
  languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
});
const typescript = {
  parser: tseslint.parser,
  parserOptions: { ecmaFeatures: { jsx: true } },
};
const IMPORT = 'import { createEffect, createMemo, createSignal, on, untrack } from "solid-js";';
const SIGNALS =
  'const [first] = createSignal("a"); const [last] = createSignal("b"); const [full, setFull] = createSignal("");';
const SETUP = `${IMPORT} ${SIGNALS}`;
const SET = "() => setFull(first() + last())";

type Options = Pick<RuleTester.InvalidTestCase, "languageOptions">;

/** The case `title`: one report of `effect` naming `setter` at the first `snippet` of `code`. */
function invalid(
  title: string,
  [effect, setter]: [string, string],
  code: string,
  snippet: string,
  options: Options = {},
): RuleTester.InvalidTestCase {
  const column = code.indexOf(snippet) + 1;
  if (column === 0) throw new Error(`${snippet} not in ${code}`);
  const errors = [{ messageId: "derived", data: { effect, setter }, line: 1, column }];
  return { name: title, code, ...options, errors };
}

const EFFECT: [string, string] = ["createEffect", "setFull"];

ruleTester.run("no-derived-create-effect invalid", noDerivedCreateEffect, {
  assertionOptions: { requireMessage: "messageId", requireData: true },
  valid: [],
  invalid: [
    invalid(
      "Solid 1: an expression body",
      EFFECT,
      `${SETUP} createEffect(${SET});`,
      "createEffect(",
    ),
    invalid(
      "Solid 1: a block body",
      EFFECT,
      `${SETUP} createEffect(() => { setFull(first() + " " + last()); });`,
      "createEffect(() =>",
    ),
    invalid(
      "Solid 1: a function expression with an initial value",
      EFFECT,
      `${SETUP} createEffect(function (prev) { setFull(prev + first()); }, "");`,
      "createEffect(function",
    ),
    invalid(
      "several setters, named after the first",
      ["createEffect", "setTotal"],
      `${IMPORT} const [items] = createSignal([]); const [, setTotal] = createSignal(0); const [, setEmpty] = createSignal(true); createEffect(() => { setTotal(items().length); setEmpty(items().length === 0); });`,
      "createEffect(() =>",
    ),
    invalid(
      "a prop read",
      EFFECT,
      `${SETUP} function Name(props) { createEffect(() => setFull(props.name)); return <p>{full()}</p>; }`,
      "createEffect(() =>",
    ),
    invalid(
      "Solid 2: the effect phase sets the computed value",
      EFFECT,
      `${SETUP} createEffect(() => first() + last(), (value) => setFull(value));`,
      "createEffect(() =>",
    ),
    invalid(
      "Solid 2: a destructured computed value",
      EFFECT,
      `${SETUP} createEffect(() => [first(), last()], ([a, b]) => { setFull(a + b); });`,
      "createEffect(() =>",
    ),
    invalid(
      "Solid 2: an EffectBundle without an error handler",
      EFFECT,
      `${SETUP} createEffect(() => first(), { effect: (v) => setFull(v) });`,
      "createEffect(() =>",
    ),
    invalid(
      "a comma sequence of setters",
      ["createEffect", "setFull"],
      `${SETUP} const [, setLast] = createSignal(""); createEffect(() => (setFull(first()), setLast(last())));`,
      "createEffect(() =>",
    ),
    invalid(
      "a void setter call",
      EFFECT,
      `${SETUP} createEffect(() => void setFull(first()));`,
      "createEffect(",
    ),
    invalid(
      "createRenderEffect",
      ["createRenderEffect", "setFull"],
      `import { createRenderEffect, createSignal } from "solid-js"; const [full, setFull] = createSignal(""); createRenderEffect(() => setFull(first()));`,
      "createRenderEffect(() =>",
    ),
    invalid(
      "createComputed",
      ["createComputed", "setFull"],
      `import { createComputed, createSignal } from "solid-js"; const [full, setFull] = createSignal(""); createComputed(() => setFull(first()));`,
      "createComputed(() =>",
    ),
    invalid(
      "createTrackedEffect",
      ["createTrackedEffect", "setFull"],
      `import { createTrackedEffect, createSignal } from "solid-js"; const [full, setFull] = createSignal(""); createTrackedEffect(() => setFull(first()));`,
      "createTrackedEffect(() =>",
    ),
    invalid(
      "Solid 1: on() without defer",
      EFFECT,
      `${SETUP} createEffect(on(first, (v) => setFull(v.trim())));`,
      "createEffect(on(",
    ),
    invalid(
      "a renamed import",
      EFFECT,
      `import { createEffect as ce, createSignal as signal } from "solid-js"; const [full, setFull] = signal(""); ce(() => setFull(first()));`,
      "ce(() =>",
    ),
    invalid(
      "a string-named import",
      EFFECT,
      `import { "createEffect" as ce, createSignal } from "solid-js"; const [full, setFull] = createSignal(""); ce(() => setFull(first()));`,
      "ce(() =>",
    ),
    invalid(
      "a namespace import",
      EFFECT,
      `import * as Solid from "solid-js"; const [full, setFull] = Solid.createSignal(""); Solid.createEffect(() => setFull(first()));`,
      "Solid.createEffect(",
    ),
    invalid(
      "a store setter from solid-js/store",
      ["createEffect", "setState"],
      `import { createEffect } from "solid-js"; import { createStore } from "solid-js/store"; const [state, setState] = createStore({}); createEffect(() => setState("full", first() + last()));`,
      "createEffect(() =>",
    ),
    invalid(
      "a store setter from solid-js",
      ["createEffect", "setState"],
      `import { createEffect, createStore } from "solid-js"; const [state, setState] = createStore({}); createEffect(() => setState("full", first()));`,
      "createEffect(() =>",
    ),
    invalid(
      "inside a component with JSX",
      EFFECT,
      `${IMPORT} function Profile() { const [first] = createSignal("a"); const [full, setFull] = createSignal(""); createEffect(() => setFull(first().toUpperCase())); return <h1>{full()}</h1>; }`,
      "createEffect(() =>",
    ),
    invalid(
      "on() with defer: false",
      EFFECT,
      `${SETUP} createEffect(on(first, (v) => setFull(v), { defer: false }));`,
      "createEffect(on(",
    ),
  ],
});

new RuleTester({ languageOptions: typescript }).run(
  "no-derived-create-effect invalid (TypeScript)",
  noDerivedCreateEffect,
  {
    assertionOptions: { requireMessage: "messageId", requireData: true },
    valid: [],
    invalid: [
      invalid(
        "typed signals in a TSX component",
        EFFECT,
        `${IMPORT} function Profile(): JSX.Element { const [first] = createSignal<string>("a"); const [full, setFull] = createSignal<string>(""); createEffect((): void => setFull(first())); return <h1>{full()}</h1>; }`,
        "createEffect((): void",
      ),
      invalid(
        "a setter behind `!` and an effect behind `satisfies`",
        EFFECT,
        `${SETUP} createEffect((() => setFull!(first())) satisfies () => void);`,
        "createEffect((",
      ),
      invalid(
        "a signal behind `as`",
        EFFECT,
        `${IMPORT} const [full, setFull] = createSignal("") as Signal<string>; createEffect(() => setFull(first()));`,
        "createEffect(() =>",
      ),
      invalid(
        "Solid 2 with typed parameters",
        EFFECT,
        `${SETUP} createEffect((): string => first(), (value: string): void => setFull(value));`,
        "createEffect((): string",
      ),
      invalid(
        "a setter named outside the effect only in a type",
        EFFECT,
        `${SETUP} type Setter = typeof setFull; function View(): JSX.Element { createEffect(() => setFull(first())); return <p>{full()}</p>; }`,
        "createEffect(() =>",
      ),
    ],
  },
);

/** A valid case named `title`. */
function valid(title: string, code: string, options: Options = {}): RuleTester.ValidTestCase {
  return { name: title, code, ...options };
}

ruleTester.run("no-derived-create-effect valid", noDerivedCreateEffect, {
  valid: [
    valid(
      "a function call that is no setter",
      `${SETUP} createEffect(() => { setFull(first()); save(first()); });`,
    ),
    valid(
      "a localStorage write",
      `${SETUP} createEffect(() => { setFull(first()); localStorage.setItem("first", first()); });`,
    ),
    valid("a console call", `${SETUP} createEffect(() => console.log(first()));`),
    valid("a DOM write", `${SETUP} createEffect(() => { document.title = first(); });`),
    valid(
      "a variable declaration",
      `${SETUP} createEffect(() => { const a = first(); setFull(a); });`,
    ),
    valid("an empty effect", `${SETUP} createEffect(() => {});`),
    valid("an async effect", `${SETUP} createEffect(async () => setFull(await load(first())));`),
    valid(
      "a conditional setter",
      `${SETUP} createEffect(() => { if (first()) setFull(last()); });`,
    ),
    valid("a setter behind &&", `${SETUP} createEffect(() => first() && setFull(last()));`),
    valid("an optional setter call", `${SETUP} createEffect(() => setFull?.(first()));`),
    valid("a setter with a constant", `${SETUP} createEffect(() => setFull("ready"));`),
    valid("a setter without arguments", `${SETUP} createEffect(() => setFull());`),
    valid("an updater function", `${SETUP} createEffect(() => setFull((prev) => prev + first()));`),
    valid(
      "a write back into its own signal",
      `${IMPORT} const [count, setCount] = createSignal(0); createEffect(() => setCount(Math.min(count(), 10)));`,
    ),
    valid(
      "a write back into its own store",
      `${IMPORT} import { createStore } from "solid-js/store"; const [state, setState] = createStore({ n: 0 }); createEffect(() => setState("n", Math.max(state.n, 0)));`,
    ),
    valid(
      "Solid 2: a compute that reads the written signal",
      `${IMPORT} const [count, setCount] = createSignal(0); createEffect(() => count(), (n) => setCount(Math.min(n, 10)));`,
    ),
    valid(
      "Solid 2: an effect phase that ignores the value",
      `${SETUP} createEffect(() => first(), () => setFull(last()));`,
    ),
    valid(
      "Solid 2: a read of the previous value",
      `${SETUP} createEffect(() => first(), (next, prev) => setFull(next + prev));`,
    ),
    valid(
      "Solid 2: an effect phase with outside work",
      `${SETUP} createEffect(() => first(), (v) => { setFull(v); fetch("/save"); });`,
    ),
    valid("an untrack call", `${SETUP} createEffect(() => setFull(untrack(first)));`),
    valid(
      "an untracked block",
      `${SETUP} createEffect(() => setFull(untrack(() => first() + last())));`,
    ),
    valid(
      "on() with defer: true",
      `${SETUP} createEffect(on(first, (v) => setFull(v), { defer: true }));`,
    ),
    valid(
      "on() from another module",
      `import { createEffect, createSignal } from "solid-js"; import { on } from "./on.js"; ${SIGNALS} createEffect(on(first, (v) => setFull(v)));`,
    ),
    valid(
      "a setter from a prop",
      `${IMPORT} function Field(props) { createEffect(() => props.setValue(props.value)); }`,
    ),
    valid(
      "a setter from a parameter",
      `${IMPORT} function use(setFull, first) { createEffect(() => setFull(first())); }`,
    ),
    valid(
      "a setter from another module's signal",
      `${IMPORT} import { createSignal as signal } from "./signal.js"; const [full, setFull] = signal(""); createEffect(() => setFull(first()));`,
    ),
    valid(
      "the getter of a signal",
      `${IMPORT} const [full, setFull] = createSignal(""); const [read] = createSignal(""); createEffect(() => read(first()));`,
    ),
    valid(
      "a setter from an object pattern",
      `${IMPORT} const { setFull } = createSignal(""); createEffect(() => setFull(first()));`,
    ),
    valid(
      "a local createEffect",
      `import { createSignal } from "solid-js"; ${SIGNALS} function createEffect(f) { f(); } createEffect(${SET});`,
    ),
    valid(
      "a parameter named createEffect",
      `import { createSignal } from "solid-js"; ${SIGNALS} function use(createEffect) { createEffect(${SET}); }`,
    ),
    valid(
      "createEffect from another module",
      `import { createEffect } from "./effects.js"; import { createSignal } from "solid-js"; ${SIGNALS} createEffect(${SET});`,
    ),
    valid(
      "a namespace import from another module",
      `import * as Solid from "solid-js/web"; import { createSignal } from "solid-js"; ${SIGNALS} Solid.createEffect(${SET});`,
    ),
    valid(
      "createMemo",
      `${IMPORT} const [first] = createSignal("a"); const full = createMemo(() => first() + "!");`,
    ),
    valid("createMemo with a setter", `${SETUP} createMemo(${SET});`),
    valid(
      "onMount",
      `import { onMount, createSignal } from "solid-js"; ${SIGNALS} onMount(${SET});`,
    ),
    valid(
      "onSettled",
      `import { onSettled, createSignal } from "solid-js"; ${SIGNALS} onSettled(${SET});`,
    ),
    valid(
      "Solid 2: an EffectBundle with an error handler",
      `${SETUP} createEffect(() => first(), { effect: (v) => setFull(v), error: (e) => console.error(e) });`,
    ),
    valid(
      "a draft of a prop that an input also sets, in createEffect",
      `${IMPORT} function Field(props) { const [draft, setDraft] = createSignal(""); createEffect(() => setDraft(props.value)); return <input value={draft()} onInput={(e) => setDraft(e.currentTarget.value)} />; }`,
    ),
    valid(
      "a draft of a prop that an input also sets, in createComputed",
      `import { createComputed, createSignal } from "solid-js"; function Field(props) { const [draft, setDraft] = createSignal(""); createComputed(() => setDraft(props.value)); return <input value={draft()} onInput={(e) => setDraft(e.currentTarget.value)} />; }`,
    ),
    valid(
      "a setter handed on outside the effect",
      `${SETUP} createEffect(() => setFull(first())); export const api = { setFull };`,
    ),
    valid("an effect passed by name", `${SETUP} createEffect(update);`),
    valid("no effect function", `${SETUP} createEffect();`),
  ],
  invalid: [],
});

new RuleTester({ languageOptions: typescript }).run(
  "no-derived-create-effect valid (TypeScript)",
  noDerivedCreateEffect,
  {
    valid: [
      valid(
        "an `import type`",
        `import type { createEffect } from "solid-js"; import { createSignal } from "solid-js"; ${SIGNALS} createEffect(${SET});`,
      ),
      valid(
        "an inline type import",
        `import { type createEffect, createSignal } from "solid-js"; ${SIGNALS} createEffect(${SET});`,
      ),
      valid(
        "a type-only createSignal",
        `import { createEffect, type createSignal } from "solid-js"; ${SIGNALS} createEffect(${SET});`,
      ),
      valid(
        "a TSX effect with a DOM write",
        `${SETUP} function Title(): JSX.Element { createEffect((): void => { document.title = full(); }); return <h1>{full()}</h1>; }`,
      ),
    ],
    invalid: [],
  },
);
