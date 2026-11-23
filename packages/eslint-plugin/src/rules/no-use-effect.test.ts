import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import { describe, it } from "vitest";
import { noUseEffect } from "./no-use-effect.ts";

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const ruleTester = new RuleTester();
const typescript = { parser: tseslint.parser };
const jsx = { parserOptions: { ecmaFeatures: { jsx: true } } };
const HOOKS = ["useEffect", "useLayoutEffect", "useInsertionEffect"];

type Options = Pick<RuleTester.InvalidTestCase, "languageOptions" | "filename">;

/** One expected report of `name` at the first occurrence of `snippet` in a one-line `code`. */
function invalid(
  code: string,
  name: string,
  snippet: string,
  options: Options = {},
): RuleTester.InvalidTestCase {
  const column = code.indexOf(snippet) + 1;
  if (column === 0) throw new Error(`${snippet} not in ${code}`);
  return {
    code,
    ...options,
    errors: [{ messageId: "effect", data: { name }, line: 1, column }],
  };
}

/** The forms every one of the three hooks is rejected in. */
function hookForms(hook: string): RuleTester.InvalidTestCase[] {
  return [
    {
      name: `${hook} as a named import`,
      ...invalid(`import { ${hook} } from "react"; ${hook}(run, []);`, hook, `${hook}(`),
    },
    {
      name: `${hook} renamed`,
      ...invalid(`import { ${hook} as sync } from "react"; sync(run, []);`, hook, "sync("),
    },
    {
      name: `${hook} as a member of the default import`,
      ...invalid(`import React from "react"; React.${hook}(run);`, `React.${hook}`, "React."),
    },
    {
      name: `${hook} as a bracket member of the default import`,
      ...invalid(`import React from "react"; React["${hook}"](run);`, `React.${hook}`, "React["),
    },
    {
      name: `${hook} as a member of a namespace import`,
      ...invalid(`import * as R from "react"; R.${hook}(run);`, `R.${hook}`, "R."),
    },
    {
      name: `${hook} as a bracket member of a namespace import`,
      ...invalid(`import * as R from "react"; R["${hook}"](run);`, `R.${hook}`, "R["),
    },
    {
      name: `${hook} destructured from the default import`,
      ...invalid(
        `import React from "react"; const { ${hook} } = React;`,
        `React.${hook}`,
        `${hook} }`,
      ),
    },
    {
      name: `${hook} passed on as a value`,
      ...invalid(`import { ${hook} } from "react"; const run = ${hook};`, hook, `${hook};`),
    },
    {
      name: `${hook} re-exported`,
      ...invalid(`export { ${hook} } from "react";`, hook, hook),
    },
    {
      name: `${hook} re-exported under another name`,
      ...invalid(`export { ${hook} as sync } from "react";`, hook, hook),
    },
  ];
}

ruleTester.run("no-use-effect", noUseEffect, {
  assertionOptions: { requireMessage: "messageId", requireData: true },
  valid: [
    {
      name: "a JSX component without effects",
      code: 'import { useState } from "react"; export function App() { const [n, setN] = useState(0); return <button onClick={() => setN(n + 1)}>{n}</button>; }',
      languageOptions: jsx,
      filename: "app.jsx",
    },
    {
      name: "a TSX component without effects",
      code: 'import { useState } from "react"; export function App(): JSX.Element { const [n, setN] = useState<number>(0); return <button onClick={() => setN(n + 1)}>{n}</button>; }',
      languageOptions: typescript,
      filename: "app.tsx",
    },
    {
      name: "a local function named useEffect",
      code: "function useEffect(run) { run(); } useEffect(done);",
    },
    {
      name: "useEffect imported from the framework layer",
      code: 'import { useEffect } from "./framework/effects.js"; useEffect(run, []);',
    },
    {
      name: "a parameter shadows the import",
      code: 'import { useEffect } from "react"; function f(useEffect) { useEffect(run); }',
    },
    {
      name: "a parameter shadows the default import",
      code: 'import React from "react"; function f(React) { React.useEffect(run); }',
    },
    { name: "an unused import runs no effect", code: 'import { useEffect } from "react";' },
    {
      name: "a type-only import",
      code: 'import type { EffectCallback } from "react";',
      languageOptions: typescript,
    },
    {
      name: "a type-only specifier",
      code: 'import { type EffectCallback, type useEffect } from "react";',
      languageOptions: typescript,
    },
    {
      name: "a type-only default import in a type query",
      code: 'import type React from "react"; type Effect = typeof React.useEffect;',
      languageOptions: typescript,
    },
    {
      name: "a type from the namespace",
      code: 'import * as React from "react"; let run: React.EffectCallback;',
      languageOptions: typescript,
    },
    {
      name: "a type query of a member",
      code: 'import * as React from "react"; type Effect = typeof React.useEffect;',
      languageOptions: typescript,
    },
    {
      name: "a type query of a named import",
      code: 'import { useEffect } from "react"; type Effect = typeof useEffect;',
      languageOptions: typescript,
    },
    {
      name: "a type-only re-export",
      code: 'export type { EffectCallback } from "react"; export type * from "react";',
      languageOptions: typescript,
    },
    {
      name: "a type-only local export of a hook imported as a value",
      code: 'import { useEffect } from "react"; export type { useEffect };',
      languageOptions: typescript,
    },
    {
      name: "a type-only specifier in a local export",
      code: 'import { useLayoutEffect } from "react"; export { type useLayoutEffect };',
      languageOptions: typescript,
    },
    {
      name: "a type-only local export of the module object",
      code: 'import React from "react"; export type { React };',
      languageOptions: typescript,
    },
    {
      name: "typeof is a feature test, not an effect",
      code: 'import { useEffect } from "react"; if (typeof useEffect === "function") ready();',
    },
    {
      name: "useSyncExternalStore, useEffectEvent and useState",
      code: 'import React, { useSyncExternalStore, useEffectEvent } from "react"; useSyncExternalStore(subscribe, read); useEffectEvent(log); React.useState(0);',
    },
    {
      name: "other hooks destructured and re-exported",
      code: 'import React from "react"; const { useState } = React; export { useState, useMemo } from "react";',
    },
    {
      name: "a member of another module's default",
      code: 'import Preact from "preact/compat"; Preact.useEffect(run);',
    },
    {
      name: "a global React without an import is out of reach",
      code: "React.useEffect(run);",
    },
  ],
  invalid: [
    ...HOOKS.flatMap(hookForms),
    {
      name: "export * hands every hook on",
      ...invalid('export * from "react";', "react", "export"),
    },
    {
      name: "export * as a namespace hands every hook on",
      ...invalid('export * as React from "react";', "react", "export"),
    },
    {
      name: "a re-export of the default hands every hook on",
      ...invalid('export { default as React } from "react";', "react", "default"),
    },
    {
      name: "a default import written as a named import",
      ...invalid(
        'import { default as React } from "react"; React.useEffect(run);',
        "React.useEffect",
        "React.use",
      ),
    },
    {
      name: "a named import written as a string",
      ...invalid('import { "useEffect" as sync } from "react"; sync(run);', "useEffect", "sync("),
    },
    {
      name: "a renamed destructuring from the namespace",
      ...invalid(
        'import * as R from "react"; const { useLayoutEffect: sync } = R;',
        "R.useLayoutEffect",
        "useLayoutEffect:",
      ),
    },
    {
      name: "a template-literal key",
      ...invalid(
        "import React from 'react'; React[`useEffect`](run);",
        "React.useEffect",
        "React[",
      ),
    },
    {
      name: "a local export of the import",
      ...invalid(
        'import { useEffect } from "react"; export { useEffect };',
        "useEffect",
        "useEffect };",
      ),
    },
    {
      name: "a default export of the import",
      ...invalid(
        'import { useEffect } from "react"; export default useEffect;',
        "useEffect",
        "useEffect;",
      ),
    },
    {
      name: "a default and a named import in one declaration",
      ...invalid(
        'import React, { useState } from "react"; React.useLayoutEffect(run); useState(0);',
        "React.useLayoutEffect",
        "React.use",
      ),
    },
    {
      name: "the shadowing parameter does not hide the outer call",
      ...invalid(
        'import { useEffect } from "react"; function f(useEffect) { useEffect(); } useEffect(run);',
        "useEffect",
        "useEffect(run)",
      ),
    },
    {
      name: "a member through `as`",
      ...invalid(
        'import React from "react"; (React as typeof React).useEffect(run);',
        "React.useEffect",
        "(React as",
        { languageOptions: typescript },
      ),
    },
    {
      name: "a member through a non-null assertion",
      ...invalid(
        'import * as R from "react"; R!.useLayoutEffect(run);',
        "R.useLayoutEffect",
        "R!",
        { languageOptions: typescript },
      ),
    },
    {
      name: "a destructuring through `satisfies`",
      ...invalid(
        'import React from "react"; const { useInsertionEffect } = React satisfies object;',
        "React.useInsertionEffect",
        "useInsertionEffect }",
        { languageOptions: typescript },
      ),
    },
    {
      name: "a default export of the default import hands every hook on",
      ...invalid('import React from "react"; export default React;', "react", "React;"),
    },
    {
      name: "a local export of a namespace import hands every hook on",
      ...invalid('import * as R from "react"; export { R as React };', "react", "R as React"),
    },
    {
      name: "every read is reported",
      code: 'import { useEffect } from "react"; useEffect(a); useEffect(b);',
      errors: [
        { messageId: "effect", data: { name: "useEffect" }, line: 1, column: 36 },
        { messageId: "effect", data: { name: "useEffect" }, line: 1, column: 50 },
      ],
    },
    {
      name: "a call inside a JSX component (.jsx, default parser)",
      ...invalid(
        'import { useEffect } from "react"; export function App() { useEffect(() => {}, []); return <div />; }',
        "useEffect",
        "useEffect(",
        { languageOptions: jsx, filename: "app.jsx" },
      ),
    },
    {
      name: "a call inside a TSX component (typescript-eslint)",
      ...invalid(
        'import * as React from "react"; export function App(): React.ReactNode { React.useLayoutEffect(() => {}, []); return <div />; }',
        "React.useLayoutEffect",
        "React.useLayout",
        { languageOptions: typescript, filename: "app.tsx" },
      ),
    },
    {
      name: "a named import in TypeScript",
      ...invalid(
        'import { useInsertionEffect, type EffectCallback } from "react"; const run: EffectCallback = () => {}; useInsertionEffect(run);',
        "useInsertionEffect",
        "useInsertionEffect(",
        { languageOptions: typescript },
      ),
    },
  ],
});
