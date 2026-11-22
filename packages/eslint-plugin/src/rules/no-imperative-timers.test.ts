import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import { describe, it } from "vitest";
import { noImperativeTimers } from "./no-imperative-timers.ts";

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const ruleTester = new RuleTester();
const typescript = { parser: tseslint.parser };

/** One expected report of `name` at the first occurrence of `snippet` in a one-line `code`. */
function invalid(
  code: string,
  name: string,
  snippet: string,
  languageOptions: RuleTester.InvalidTestCase["languageOptions"] = {},
): RuleTester.InvalidTestCase {
  const column = code.indexOf(snippet) + 1;
  if (column === 0) throw new Error(`${snippet} not in ${code}`);
  return {
    code,
    languageOptions,
    errors: [{ messageId: "imperativeTimer", data: { name }, line: 1, column }],
  };
}

ruleTester.run("no-imperative-timers", noImperativeTimers, {
  assertionOptions: { requireMessage: "messageId", requireData: true },
  valid: [
    {
      name: "a parameter shadows the global",
      code: "function wait(setTimeout) { setTimeout(done); }",
    },
    {
      name: "a variable shadows the global",
      code: "const setTimeout = (f) => f(); setTimeout(done);",
    },
    {
      name: "an import from another module shadows the global",
      code: 'import { setTimeout } from "./clock.js"; setTimeout(done, 10);',
    },
    {
      name: "a script-level var shadows the global",
      code: "var setTimeout = function (f) { f(); }; setTimeout(done);",
      languageOptions: { sourceType: "script" },
    },
    {
      name: "a local globalThis is not the global object",
      code: "const globalThis = { setTimeout: (f) => f() }; globalThis.setTimeout(done);",
    },
    {
      name: "a deadline through AbortSignal.timeout",
      code: "await fetch(url, { signal: AbortSignal.timeout(1000) });",
    },
    { name: "clearing a timer", code: "clearTimeout(id); clearInterval(id); clearImmediate(id);" },
    { name: "a global clear through globalThis", code: "globalThis.clearTimeout(id);" },
    {
      name: "clearTimeout imported from node:timers",
      code: 'import { clearTimeout } from "node:timers";',
    },
    { name: "a side-effect import names no timer", code: 'import "node:timers";' },
    {
      name: "typeof is a feature test, not a wait",
      code: 'if (typeof setTimeout === "function") ready();',
    },
    { name: "installing a fake on globalThis", code: "globalThis.setTimeout = fake;" },
    { name: "assigning the global name", code: "setTimeout = fake;" },
    { name: "a member of another object", code: "clock.setTimeout(done, 10);" },
    {
      name: "a dynamic import of another module",
      code: 'const clock = await import("./timers.js");',
    },
    {
      name: "a require of another module",
      code: 'const clock = require("./timers");',
      languageOptions: { sourceType: "commonjs" },
    },
    {
      name: "a type-only namespace import",
      code: 'import type * as timers from "node:timers";',
      languageOptions: typescript,
    },
    {
      name: "a type-only named import",
      code: 'import { type setTimeout } from "node:timers";',
      languageOptions: typescript,
    },
    {
      name: "a type query of the global",
      code: "type Handle = ReturnType<typeof setTimeout>;",
      languageOptions: typescript,
    },
    {
      name: "a type query through a qualified name",
      code: "type Promisified = typeof setTimeout.__promisify__;",
      languageOptions: typescript,
    },
    {
      name: "a type-only import-equals",
      code: 'import type timers = require("node:timers");',
      languageOptions: typescript,
    },
    { name: "deleting a fake from globalThis", code: "delete globalThis.setTimeout;" },
    {
      name: "a template literal with an expression names no module",
      code: "const clock = await import(`node:timers${suffix}`);",
    },
  ],
  invalid: [
    { name: "bare setTimeout", ...invalid("setTimeout(done, 100);", "setTimeout", "setTimeout") },
    {
      name: "bare setInterval",
      ...invalid("setInterval(poll, 1000);", "setInterval", "setInterval"),
    },
    {
      name: "bare setImmediate",
      ...invalid("setImmediate(next);", "setImmediate", "setImmediate"),
    },
    {
      name: "setTimeout declared through languageOptions.globals",
      ...invalid("setTimeout(done, 100);", "setTimeout", "setTimeout", {
        globals: { setTimeout: "readonly" },
      }),
    },
    {
      name: "globalThis.setTimeout",
      ...invalid("globalThis.setTimeout(done, 100);", "globalThis.setTimeout", "globalThis"),
    },
    {
      name: "global.setInterval",
      ...invalid("global.setInterval(poll, 10);", "global.setInterval", "global"),
    },
    {
      name: 'window["setTimeout"]',
      ...invalid('window["setTimeout"](done, 10);', "window.setTimeout", "window"),
    },
    {
      name: "window.setImmediate with window declared as a global",
      ...invalid("window.setImmediate(next);", "window.setImmediate", "window", {
        globals: { window: "readonly" },
      }),
    },
    {
      name: "setTimeout destructured from globalThis",
      ...invalid("const { setTimeout: wait } = globalThis;", "globalThis.setTimeout", "setTimeout"),
    },
    {
      name: "setTimeout passed on to promisify",
      ...invalid("const sleep = promisify(setTimeout);", "setTimeout", "setTimeout"),
    },
    {
      name: "a named import from node:timers/promises",
      ...invalid('import { setTimeout } from "node:timers/promises";', "setTimeout", "setTimeout"),
    },
    {
      name: "a renamed import from node:timers/promises",
      ...invalid(
        'import { setTimeout as sleep } from "node:timers/promises";',
        "setTimeout",
        "setTimeout",
      ),
    },
    {
      name: "a namespace import of timers",
      ...invalid('import * as timers from "timers";', "timers", "* as timers"),
    },
    {
      name: "a default import of node:timers",
      ...invalid('import timers from "node:timers";', "node:timers", "timers"),
    },
    {
      name: "a re-export from node:timers",
      ...invalid('export { setInterval } from "node:timers";', "setInterval", "setInterval"),
    },
    {
      name: "a re-export of all of timers/promises",
      ...invalid('export * from "timers/promises";', "timers/promises", "export"),
    },
    {
      name: "a dynamic import of node:timers/promises",
      ...invalid(
        'const timers = await import("node:timers/promises");',
        "node:timers/promises",
        "import(",
      ),
    },
    {
      name: "a require of node:timers",
      ...invalid('const { setTimeout } = require("node:timers");', "node:timers", "require(", {
        sourceType: "commonjs",
      }),
    },
    {
      name: "setTimeout in a TypeScript file",
      ...invalid(
        "const later = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));",
        "setTimeout",
        "setTimeout",
        typescript,
      ),
    },
    {
      name: "setInterval declared through languageOptions.globals",
      ...invalid("setInterval(poll, 10);", "setInterval", "setInterval", {
        globals: { setInterval: "readonly" },
      }),
    },
    {
      name: "setImmediate declared through languageOptions.globals",
      ...invalid("setImmediate(next);", "setImmediate", "setImmediate", {
        globals: { setImmediate: "readonly" },
      }),
    },
    {
      name: 'globalThis["setInterval"]',
      ...invalid('globalThis["setInterval"](poll, 10);', "globalThis.setInterval", "globalThis"),
    },
    {
      name: 'global["setImmediate"]',
      ...invalid('global["setImmediate"](next);', "global.setImmediate", "global"),
    },
    {
      name: "globalThis with a template-literal key",
      ...invalid("globalThis[`setTimeout`](done, 10);", "globalThis.setTimeout", "globalThis"),
    },
    {
      name: "setTimeout destructured from global in an assignment",
      ...invalid("({ setTimeout: wait } = global);", "global.setTimeout", "setTimeout"),
    },
    {
      name: "setTimeout destructured from globalThis as a parameter default",
      ...invalid(
        "function f({ setTimeout } = globalThis) {}",
        "globalThis.setTimeout",
        "setTimeout",
      ),
    },
    {
      name: "a default import written as a named import",
      ...invalid('import { default as timers } from "node:timers";', "node:timers", "default"),
    },
    {
      name: "a re-export of the default",
      ...invalid('export { default } from "timers";', "timers", "default"),
    },
    {
      name: "a renamed re-export of the default",
      ...invalid(
        'export { default as sleep } from "timers/promises";',
        "timers/promises",
        "default",
      ),
    },
    {
      name: "promises imported from node:timers",
      ...invalid('import { promises } from "node:timers";', "node:timers/promises", "promises"),
    },
    {
      name: "a dynamic import with a template literal",
      ...invalid(
        "const timers = await import(`node:timers/promises`);",
        "node:timers/promises",
        "import(",
      ),
    },
    {
      name: "a require with a template literal",
      ...invalid("const timers = require(`timers`);", "timers", "require(", {
        sourceType: "commonjs",
      }),
    },
    {
      name: "an import-equals require in TypeScript",
      ...invalid('import timers = require("node:timers");', "node:timers", "import", typescript),
    },
  ],
});
