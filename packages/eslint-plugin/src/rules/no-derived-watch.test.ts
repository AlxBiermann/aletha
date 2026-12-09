import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import { describe, it } from "vitest";
import { noDerivedWatch } from "./no-derived-watch.ts";

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const ruleTester = new RuleTester();
const typescript = { parser: tseslint.parser };
const IMPORT = 'import { watch, watchEffect, computed, ref } from "vue";';
const WRITE = "() => { fullName.value = first.value + last.value; }";

type Options = Pick<RuleTester.InvalidTestCase, "languageOptions">;

/** The case `title`: one report of `watcher` naming `name` at the first `snippet` of `code`. */
function invalid(
  title: string,
  [watcher, name]: [string, string],
  code: string,
  snippet: string,
  options: Options = {},
): RuleTester.InvalidTestCase {
  const column = code.indexOf(snippet) + 1;
  if (column === 0) throw new Error(`${snippet} not in ${code}`);
  const errors = [{ messageId: "derived", data: { watcher, name }, line: 1, column }];
  return { name: title, code, ...options, errors };
}

const WATCH: [string, string] = ["watch", "fullName"];

ruleTester.run("no-derived-watch invalid", noDerivedWatch, {
  assertionOptions: { requireMessage: "messageId", requireData: true },
  valid: [],
  invalid: [
    invalid("watch with a block body", WATCH, `${IMPORT} watch(first, ${WRITE});`, "watch("),
    invalid(
      "watch with an expression body",
      WATCH,
      `${IMPORT} watch([first, last], ([a, b]) => fullName.value = a + b);`,
      "watch(",
    ),
    invalid(
      "watch with a function expression",
      WATCH,
      `${IMPORT} watch(first, function (a) { fullName.value = a; });`,
      "watch(",
    ),
    invalid(
      "several writes, named after the first",
      ["watch", "total"],
      `${IMPORT} watch(items, (list) => { total.value = list.length; empty.value = list.length === 0; });`,
      "watch(",
    ),
    invalid(
      "watchEffect",
      ["watchEffect", "fullName"],
      `${IMPORT} watchEffect(${WRITE});`,
      "watchEffect(",
    ),
    invalid(
      "watchPostEffect",
      ["watchPostEffect", "fullName"],
      `import { watchPostEffect } from "vue"; watchPostEffect(${WRITE});`,
      "watchPostEffect(",
    ),
    invalid(
      "watchSyncEffect",
      ["watchSyncEffect", "fullName"],
      `import { watchSyncEffect } from "vue"; watchSyncEffect(${WRITE});`,
      "watchSyncEffect(",
    ),
    invalid(
      "a renamed import",
      WATCH,
      `import { watch as observe } from "vue"; observe(first, ${WRITE});`,
      "observe(",
    ),
    invalid(
      "a string-named import",
      WATCH,
      `import { "watch" as observe } from "vue"; observe(first, ${WRITE});`,
      "observe(",
    ),
    invalid(
      "a member of a namespace import",
      WATCH,
      `import * as Vue from "vue"; Vue.watch(first, ${WRITE});`,
      "Vue.watch(",
    ),
    invalid(
      "a bracket member of a namespace import",
      ["watchEffect", "fullName"],
      `import * as Vue from "vue"; Vue["watchEffect"](${WRITE});`,
      "Vue[",
    ),
    invalid(
      "a Nuxt auto-import: watch resolves to no variable",
      WATCH,
      `const first = ref(""); watch(first, ${WRITE});`,
      "watch(",
    ),
    invalid(
      "a Nuxt auto-import declared as a global",
      ["watchEffect", "fullName"],
      `watchEffect(${WRITE});`,
      "watchEffect(",
      { languageOptions: { globals: { watchEffect: "readonly" } } },
    ),
    invalid(
      "inside setup()",
      WATCH,
      `${IMPORT} export default { setup() { watch(first, ${WRITE}); } };`,
      "watch(",
    ),
    invalid(
      "a ref held in an object, named after its last member",
      WATCH,
      `${IMPORT} watch(first, () => { state.fullName.value = first.value; });`,
      "watch(",
    ),
    invalid(
      "a bracket value key",
      WATCH,
      `${IMPORT} watch(first, () => { fullName["value"] = first.value; });`,
      "watch(",
    ),
    ...["#imports", "@vue/runtime-core", "@vue/reactivity", "vue-demi", "@vue/composition-api"].map(
      (source) =>
        invalid(
          `watch imported from ${source}`,
          WATCH,
          `import { watch } from "${source}"; watch(first, ${WRITE});`,
          "watch(",
        ),
    ),
    invalid(
      "watchEffect from vue-demi's namespace",
      ["watchEffect", "fullName"],
      `import * as Vue from "vue-demi"; Vue.watchEffect(${WRITE});`,
      "Vue.",
    ),
    invalid(
      "an old-value parameter that is never read",
      WATCH,
      `${IMPORT} watch(first, (a, old) => { fullName.value = a; });`,
      "watch(",
    ),
    invalid(
      "a right side that reads another ref",
      ["watch", "count"],
      `${IMPORT} watch(first, () => { count.value = counter.value + 1; });`,
      "watch(",
    ),
    invalid("once: false", WATCH, `${IMPORT} watch(first, ${WRITE}, { once: false });`, "watch("),
    invalid(
      "a reduce whose parameter reuses the ref's name",
      ["watch", "total"],
      `${IMPORT} watch(items, (list) => { total.value = list.reduce((total, p) => total + p, 0); });`,
      "watch(",
    ),
    invalid(
      "a map whose parameter reuses the ref's name",
      ["watch", "x"],
      `${IMPORT} watch(l, (list) => { x.value = list.map((x) => x * 2); });`,
      "watch(",
    ),
    invalid(
      "a watch source that only names the ref through a shadowing parameter",
      ["watch", "count"],
      `${IMPORT} watch((count) => count, (v) => { count.value = v; });`,
      "watch(",
    ),
  ],
});

new RuleTester({ languageOptions: typescript }).run(
  "no-derived-watch invalid (TypeScript)",
  noDerivedWatch,
  {
    assertionOptions: { requireMessage: "messageId", requireData: true },
    valid: [],
    invalid: [
      invalid(
        "a ref behind `as`",
        WATCH,
        `${IMPORT} watch(first, () => { (fullName as Ref<string>).value = first.value; });`,
        "watch(",
      ),
      invalid(
        "a ref behind `!`",
        WATCH,
        `${IMPORT} watch(first, () => { fullName!.value = first.value; });`,
        "watch(",
      ),
      invalid(
        "a callback behind `satisfies`",
        WATCH,
        `${IMPORT} watch(first, ((a: string) => { fullName.value = a; }) satisfies WatchCallback);`,
        "watch(",
      ),
      invalid(
        "typed callback parameters",
        WATCH,
        `${IMPORT} watch(first, (a: string, old: string | undefined): void => { fullName.value = a; });`,
        "watch(",
      ),
    ],
  },
);

/** A valid case named `title`. */
function valid(title: string, code: string, options: Options = {}): RuleTester.ValidTestCase {
  return { name: title, code, ...options };
}

ruleTester.run("no-derived-watch valid", noDerivedWatch, {
  valid: [
    valid("a function call", `${IMPORT} watch(first, (a) => { fullName.value = a; save(a); });`),
    valid(
      "a localStorage write",
      `${IMPORT} watch(token, (t) => { saved.value = t; localStorage.setItem("token", t); });`,
    ),
    valid(
      "a property write that is no ref",
      `${IMPORT} watch(token, (t) => { localStorage.token = t; });`,
    ),
    valid(
      "a console call",
      `${IMPORT} watchEffect(() => { fullName.value = first.value; console.log(first.value); });`,
    ),
    valid("an await", `${IMPORT} watch(id, async (n) => { user.value = await load(n); });`),
    valid("an async callback", `${IMPORT} watch(id, async (n) => { user.value = n; });`),
    valid(
      "a variable declaration",
      `${IMPORT} watch(first, (a) => { const b = a.trim(); fullName.value = b; });`,
    ),
    valid("an empty callback", `${IMPORT} watch(first, () => {});`),
    valid("a compound assignment", `${IMPORT} watch(first, () => { changes.value += 1; });`),
    valid("an update", `${IMPORT} watch(first, () => { changes.value++; });`),
    valid(
      "a write to a reactive property",
      `${IMPORT} watch(first, (a) => { state.fullName = a; });`,
    ),
    valid("a callback passed by name", `${IMPORT} watch(first, update);`),
    valid("no callback", `${IMPORT} watchEffect();`),
    valid("a local function named watch", `function watch(s, f) { f(); } watch(first, ${WRITE});`),
    valid("a parameter named watch", `function use(watch) { watch(first, ${WRITE}); }`),
    valid(
      "a local variable named watchEffect",
      `const watchEffect = (f) => f(); watchEffect(${WRITE});`,
    ),
    valid(
      "an import from another module",
      `import { watch } from "./watch.js"; watch(first, ${WRITE});`,
    ),
    valid(
      "a namespace import from another module",
      `import * as Vue from "vue-demi-x"; Vue.watch(first, ${WRITE});`,
    ),
    valid(
      "a namespace member that is no watcher",
      `import * as Vue from "vue"; Vue.computed(${WRITE});`,
    ),
    valid(
      "computed itself",
      `${IMPORT} const fullName = computed(() => first.value + last.value);`,
    ),
    valid("computed with a block", `${IMPORT} computed(${WRITE});`),
    valid("the getter of watch", `${IMPORT} watch(() => { fullName.value = first.value; }, show);`),
    valid("an accumulator", `${IMPORT} watch(first, () => { count.value = count.value + 1; });`),
    valid(
      "an appended history",
      `${IMPORT} watch(first, (a) => { history.value = [...history.value, a]; });`,
    ),
    valid(
      "an accumulator held in an object",
      `${IMPORT} watch(price, (p) => { state.total.value = state.total.value + p; });`,
    ),
    valid(
      "a read of the old value",
      `${IMPORT} watch(count, (n, old) => { delta.value = n - old; });`,
    ),
    valid(
      "a read of a destructured old value",
      `${IMPORT} watch([a, b], ([x], [oldX]) => { delta.value = x - oldX; });`,
    ),
    valid(
      "a DOM write through a template ref",
      `${IMPORT} watch(text, (t) => { inputEl.value.value = t; });`,
    ),
    valid("once: true", `${IMPORT} watch(first, ${WRITE}, { once: true });`),
    valid(
      "watchEffect from @vue/reactivity, which has none",
      `import { watchEffect } from "@vue/reactivity"; watchEffect(${WRITE});`,
    ),
    valid(
      "a write back into the watched ref",
      `${IMPORT} watch(count, (v) => { count.value = Math.min(v, 10); });`,
    ),
    valid(
      "a write back into a ref of the watched array",
      `${IMPORT} watch([count, limit], ([v, max]) => { count.value = Math.min(v, max); });`,
    ),
    valid(
      "a write back into what the getter watches",
      `${IMPORT} watch(() => text.value, (t) => { text.value = t.trim(); });`,
    ),
  ],
  invalid: [],
});

new RuleTester({ languageOptions: typescript }).run(
  "no-derived-watch valid (TypeScript)",
  noDerivedWatch,
  {
    valid: [
      valid("an `import type`", `import type { watch } from "vue"; watch(first, ${WRITE});`),
      valid("an inline type import", `import { type watch } from "vue"; watch(first, ${WRITE});`),
      valid(
        "a DOM write through a template ref behind `!`",
        `${IMPORT} watch(text, (t: string) => { input.value!.value = t; });`,
      ),
    ],
    invalid: [],
  },
);
