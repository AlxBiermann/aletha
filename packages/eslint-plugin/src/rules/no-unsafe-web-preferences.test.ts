import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import { describe, it } from "vitest";
import { noUnsafeWebPreferences, UNSAFE_OPTIONS } from "./no-unsafe-web-preferences.ts";

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const ruleTester = new RuleTester();
const typescript = { parser: tseslint.parser };
const IMPORT = 'import { BrowserWindow } from "electron";';
const INSECURE: Record<string, string> = {
  nodeIntegration: "true",
  nodeIntegrationInWorker: "true",
  nodeIntegrationInSubFrames: "true",
  contextIsolation: "false",
  sandbox: "false",
  webSecurity: "false",
  allowRunningInsecureContent: "true",
  experimentalFeatures: "true",
};

/** One expected report of `key` at the first occurrence of `snippet` in a one-line `code`. */
function report(code: string, key: string, snippet: string): RuleTester.TestCaseError {
  const option = UNSAFE_OPTIONS[key];
  if (option === undefined) throw new Error(`${key} is not a checked option`);
  const column = code.indexOf(snippet) + 1;
  if (column === 0) throw new Error(`${snippet} not in ${code}`);
  const data = { key, secure: String(option.secure), risk: option.risk };
  return { messageId: "unsafe", data, line: 1, column };
}

/** A one-line case with one report of `key` at `snippet`. */
function invalid(
  name: string,
  code: string,
  [key, snippet]: [string, string],
): RuleTester.InvalidTestCase {
  return { name, code, errors: [report(code, key, snippet)] };
}

/** `new <callee>({ webPreferences: { sandbox: false } })` after `prelude`, reported at `sandbox`. */
function constructed(name: string, prelude: string, callee: string): RuleTester.InvalidTestCase {
  const code = `${prelude} new ${callee}({ webPreferences: { sandbox: false } });`;
  return invalid(name, code, ["sandbox", "sandbox: false"]);
}

const everyKeyInsecure = Object.entries(INSECURE).map(([key, value]) =>
  invalid(
    `${key}: ${value}`,
    `${IMPORT} new BrowserWindow({ webPreferences: { preload, ${key}: ${value} } });`,
    [key, `${key}: ${value}`],
  ),
);

const importForms = [
  constructed("a renamed import", 'import { BrowserWindow as Window } from "electron";', "Window"),
  constructed("a string-named import", 'import { "BrowserWindow" as W } from "electron";', "W"),
  constructed(
    "a member of the default import",
    'import electron from "electron";',
    "electron.BrowserWindow",
  ),
  constructed(
    "a bracket member of a namespace import",
    'import * as electron from "electron";',
    'electron["BrowserWindow"]',
  ),
  constructed(
    "a member of `{ default as e }`",
    'import { default as e } from "electron";',
    "e.BrowserWindow",
  ),
  constructed(
    "an import from electron/main",
    'import { BrowserWindow } from "electron/main";',
    "BrowserWindow",
  ),
  constructed(
    "require destructured",
    'const { BrowserWindow } = require("electron");',
    "BrowserWindow",
  ),
  constructed(
    "require destructured and renamed",
    'const { BrowserWindow: Window } = require("electron");',
    "Window",
  ),
  constructed(
    "require destructured with a default",
    'const { BrowserWindow: Window = Fallback } = require("electron");',
    "Window",
  ),
  constructed("a member of require", "", '(require("electron").BrowserWindow)'),
  constructed(
    "a member of the module held in a variable",
    'const electron = require("electron");',
    "electron.BrowserWindow",
  ),
  constructed(
    "destructured from the module held in a variable",
    'import electron from "electron"; const { BrowserWindow } = electron;',
    "BrowserWindow",
  ),
  constructed(
    "the class held in a variable",
    'import { BrowserWindow } from "electron"; const Window = BrowserWindow;',
    "Window",
  ),
  constructed("BrowserView", 'import { BrowserView } from "electron";', "BrowserView"),
  constructed("WebContentsView", 'import { WebContentsView } from "electron";', "WebContentsView"),
];

const valueForms = [
  invalid(
    "an expression",
    `${IMPORT} new BrowserWindow({ webPreferences: { contextIsolation: !isDev } });`,
    ["contextIsolation", "contextIsolation"],
  ),
  invalid(
    "a shorthand property",
    `${IMPORT} function open(sandbox) { return new BrowserWindow({ webPreferences: { sandbox } }); }`,
    ["sandbox", "sandbox }"],
  ),
  invalid(
    "a string key",
    `${IMPORT} new BrowserWindow({ "webPreferences": { "nodeIntegration": true } });`,
    ["nodeIntegration", '"nodeIntegration"'],
  ),
  invalid(
    "a computed string key",
    `${IMPORT} new BrowserWindow({ webPreferences: { ["webSecurity"]: false } });`,
    ["webSecurity", "["],
  ),
  invalid(
    "the options in a const",
    `${IMPORT} const options = { webPreferences: { sandbox: false } }; new BrowserWindow(options);`,
    ["sandbox", "sandbox"],
  ),
  invalid(
    "webPreferences in a const",
    `${IMPORT} const prefs = { nodeIntegration: true }; new BrowserWindow({ webPreferences: prefs });`,
    ["nodeIntegration", "nodeIntegration"],
  ),
  invalid(
    "webPreferences as a shorthand of a const",
    `${IMPORT} const webPreferences = { sandbox: false }; new BrowserWindow({ webPreferences });`,
    ["sandbox", "sandbox"],
  ),
  invalid(
    "the last webPreferences wins",
    `${IMPORT} new BrowserWindow({ webPreferences: {}, webPreferences: { sandbox: false } });`,
    ["sandbox", "sandbox"],
  ),
  invalid(
    "the last of two equal keys wins",
    `${IMPORT} new BrowserWindow({ webPreferences: { sandbox: true, sandbox: false } });`,
    ["sandbox", "sandbox: false"],
  ),
  invalid(
    "a key after a spread overrides it",
    `${IMPORT} new BrowserWindow({ webPreferences: { ...base, nodeIntegration: true } });`,
    ["nodeIntegration", "nodeIntegration"],
  ),
];

const typescriptForms = [
  {
    name: "TypeScript: satisfies and as const around the object and its values",
    code:
      'import { BrowserWindow, type WebPreferences } from "electron"; ' +
      "new BrowserWindow({ webPreferences: { contextIsolation: false as const, nodeIntegration: true! } " +
      "satisfies WebPreferences } as Options);",
    languageOptions: typescript,
  },
  {
    name: "TypeScript: import = require",
    code:
      'import electron = require("electron"); ' +
      "new electron.BrowserWindow(<Options>{ webPreferences: { sandbox: <boolean>false } });",
    languageOptions: typescript,
  },
].map((testCase, index) => {
  const keys: [string, string][] =
    index === 0
      ? [
          ["contextIsolation", "contextIsolation"],
          ["nodeIntegration", "nodeIntegration"],
        ]
      : [["sandbox", "sandbox"]];
  return { ...testCase, errors: keys.map(([key, at]) => report(testCase.code, key, at)) };
});

const ELECTRON_WINDOW = "new BrowserWindow({ webPreferences: { nodeIntegration: true } });";
const CREATE_REQUIRE = 'import { createRequire } from "node:module";';
const MADE_REQUIRE = `${CREATE_REQUIRE} const require = createRequire(import.meta.url);`;

const createRequireForms = [
  constructed(
    "createRequire's require, destructured",
    `${MADE_REQUIRE} const { BrowserWindow } = require("electron");`,
    "BrowserWindow",
  ),
  constructed(
    "createRequire's require, the module in a variable",
    `${MADE_REQUIRE} const electron = require("electron");`,
    "electron.BrowserWindow",
  ),
  constructed(
    "createRequire's require called at once",
    CREATE_REQUIRE,
    '(createRequire(import.meta.url)("electron").BrowserWindow)',
  ),
  constructed(
    "createRequire renamed, its require under another name",
    'import { createRequire as make } from "node:module"; const load = make(import.meta.url); const { WebContentsView } = load("electron");',
    "WebContentsView",
  ),
  constructed(
    "createRequire as a member of module's default import",
    'import mod from "module"; const require = mod.createRequire(import.meta.url); const { BrowserView } = require("electron");',
    "BrowserView",
  ),
];

const HANDLER = "win.webContents.setWindowOpenHandler";

const openHandlerForms = [
  invalid(
    "an allowing handler's arrow body",
    `${HANDLER}(() => ({ action: "allow", overrideBrowserWindowOptions: { webPreferences: { nodeIntegration: true } } }));`,
    ["nodeIntegration", "nodeIntegration"],
  ),
  invalid(
    "a return of a function expression, beside a deny",
    `${HANDLER}(function ({ url }) { if (url === HELP) { return { action: "allow", overrideBrowserWindowOptions: { webPreferences: { sandbox: false } } }; } return { action: "deny" }; });`,
    ["sandbox", "sandbox"],
  ),
  invalid(
    "a handler and its options in consts",
    `const child = { webPreferences: { contextIsolation: false } }; const handler = () => ({ action: "allow", overrideBrowserWindowOptions: child }); ${HANDLER}(handler);`,
    ["contextIsolation", "contextIsolation"],
  ),
  invalid(
    "a declared handler",
    `function handler() { return { action: "allow", overrideBrowserWindowOptions: { webPreferences: { webSecurity: false } } }; } ${HANDLER}(handler);`,
    ["webSecurity", "webSecurity"],
  ),
  {
    ...invalid(
      "TypeScript: action as const",
      `${HANDLER}(() => ({ action: "allow" as const, overrideBrowserWindowOptions: { webPreferences: { experimentalFeatures: true } } }));`,
      ["experimentalFeatures", "experimentalFeatures"],
    ),
    languageOptions: typescript,
  },
];

const UNSAFE_CHILD = "overrideBrowserWindowOptions: { webPreferences: { sandbox: false } }";

const lookAlikes = [
  { name: "a handler that denies", code: `${HANDLER}(() => ({ action: "deny" }));` },
  {
    name: "a denying handler with unsafe options",
    code: `${HANDLER}(() => ({ action: "deny", ${UNSAFE_CHILD} }));`,
  },
  {
    name: "a handler whose action is no literal",
    code: `${HANDLER}(() => ({ action, ${UNSAFE_CHILD} }));`,
  },
  {
    name: "an allowing object a nested function returns",
    code: `${HANDLER}(() => { const make = () => ({ action: "allow", ${UNSAFE_CHILD} }); return { action: "deny" }; });`,
  },
  {
    name: "an allowing handler with secure options",
    code: `${HANDLER}(() => ({ action: "allow", overrideBrowserWindowOptions: { webPreferences: { sandbox: true } } }));`,
  },
  {
    name: "another handler method",
    code: `win.webContents.setPermissionRequestHandler(() => ({ action: "allow", ${UNSAFE_CHILD} }));`,
  },
  { name: "a handler from a parameter", code: `function wire(handler) { ${HANDLER}(handler); }` },
  {
    name: "createRequire's require of another module",
    code: `${MADE_REQUIRE} const { BrowserWindow } = require("./window.cjs"); ${ELECTRON_WINDOW}`,
  },
  {
    name: "a createRequire of another module",
    code: `import { createRequire } from "./loader.js"; const require = createRequire(import.meta.url); const { BrowserWindow } = require("electron"); ${ELECTRON_WINDOW}`,
  },
  {
    name: "a declared local require",
    code: `function require(name) { return name; } const { BrowserWindow } = require("electron"); ${ELECTRON_WINDOW}`,
  },
  {
    name: "a reassigned require from createRequire",
    code: `${CREATE_REQUIRE} let require = createRequire(import.meta.url); require = other; const { BrowserWindow } = require("electron"); ${ELECTRON_WINDOW}`,
  },
];

ruleTester.run("no-unsafe-web-preferences", noUnsafeWebPreferences, {
  assertionOptions: { requireMessage: "messageId", requireData: true },
  valid: [
    ...lookAlikes,
    {
      name: "every checked key at its secure value",
      code:
        `${IMPORT} new BrowserWindow({ webPreferences: { nodeIntegration: false, ` +
        "nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false, contextIsolation: true, " +
        "sandbox: true, webSecurity: true, allowRunningInsecureContent: false, experimentalFeatures: false } });",
    },
    { name: "no options", code: `${IMPORT} new BrowserWindow();` },
    {
      name: "no webPreferences",
      code: `${IMPORT} new BrowserWindow({ width: 800, show: false });`,
    },
    {
      name: "preload alone",
      code: `${IMPORT} new BrowserWindow({ webPreferences: { preload: PRELOAD } });`,
    },
    {
      name: "keys outside the checked set",
      code: `${IMPORT} new BrowserWindow({ webPreferences: { enableRemoteModule: true, enableBlinkFeatures: "X", webviewTag: true } });`,
    },
    { name: "sandbox outside webPreferences", code: "payments({ sandbox: false });" },
    {
      name: "a webPreferences object no constructor receives",
      code: `${IMPORT} const options = { webPreferences: { sandbox: false } }; open(options);`,
    },
    {
      name: "a webPreferences key at the top level of the options",
      code: `${IMPORT} new BrowserWindow({ sandbox: false, nodeIntegration: true });`,
    },
    {
      name: "a local class named BrowserWindow",
      code: `class BrowserWindow { constructor(options) { this.options = options; } } ${ELECTRON_WINDOW}`,
    },
    {
      name: "an import from another module",
      code: `import { BrowserWindow } from "./window.js"; ${ELECTRON_WINDOW}`,
    },
    {
      name: "an electron export that is no window",
      code: 'import { Notification } from "electron"; new Notification({ webPreferences: { sandbox: false } });',
    },
    {
      name: "a local require",
      code: `const require = (name) => name; const { BrowserWindow } = require("electron"); ${ELECTRON_WINDOW}`,
    },
    {
      name: "a reassigned class",
      code: `import { BrowserWindow as Base } from "electron"; let BrowserWindow = Base; BrowserWindow = Other; ${ELECTRON_WINDOW}`,
    },
    {
      name: "options from a parameter",
      code: `${IMPORT} function open(prefs) { return new BrowserWindow({ webPreferences: prefs }); }`,
    },
    {
      name: "options from a call",
      code: `${IMPORT} new BrowserWindow(windowOptions());`,
    },
    {
      name: "a reassigned options variable",
      code: `${IMPORT} let options = { webPreferences: { sandbox: false } }; options = safe; new BrowserWindow(options);`,
    },
    {
      name: "a spread as options and as webPreferences",
      code: `${IMPORT} const base = { webPreferences: { sandbox: false } }; new BrowserWindow({ ...base }); new BrowserWindow({ webPreferences: { ...base.webPreferences } });`,
    },
    {
      name: "a later equal key overrides an unsafe one",
      code: `${IMPORT} new BrowserWindow({ webPreferences: { sandbox: false, sandbox: true } });`,
    },
    {
      name: "a later spread may override an unsafe key",
      code: `${IMPORT} new BrowserWindow({ webPreferences: { sandbox: false, ...safe } });`,
    },
    {
      name: "a later computed key that is no literal may override an unsafe key",
      code: `${IMPORT} new BrowserWindow({ webPreferences: { sandbox: false, [name]: true } });`,
    },
    {
      name: "a later spread in the options may override webPreferences",
      code: `${IMPORT} new BrowserWindow({ webPreferences: { sandbox: false }, ...overrides });`,
    },
    {
      name: "TypeScript: true as const",
      code: `${IMPORT} new BrowserWindow({ webPreferences: { contextIsolation: true as const, sandbox: true satisfies boolean } });`,
      languageOptions: typescript,
    },
    {
      name: "TypeScript: a type-only import",
      code: `import type { BrowserWindow } from "electron"; ${ELECTRON_WINDOW}`,
      languageOptions: typescript,
    },
    {
      name: "TypeScript: an inline type-only import",
      code: `import { type BrowserWindow } from "electron"; ${ELECTRON_WINDOW}`,
      languageOptions: typescript,
    },
    {
      name: "TypeScript: a type-only import = require",
      code: 'import type electron = require("electron"); new electron.BrowserWindow({ webPreferences: { sandbox: false } });',
      languageOptions: typescript,
    },
  ],
  invalid: [
    ...everyKeyInsecure,
    ...importForms,
    ...valueForms,
    ...typescriptForms,
    ...createRequireForms,
    ...openHandlerForms,
    {
      name: "two unsafe keys in one window, each reported",
      code: `${IMPORT} new BrowserWindow({ webPreferences: { nodeIntegration: true, contextIsolation: false } });`,
      errors: [
        report(
          `${IMPORT} new BrowserWindow({ webPreferences: { nodeIntegration: true, contextIsolation: false } });`,
          "nodeIntegration",
          "nodeIntegration",
        ),
        report(
          `${IMPORT} new BrowserWindow({ webPreferences: { nodeIntegration: true, contextIsolation: false } });`,
          "contextIsolation",
          "contextIsolation",
        ),
      ],
    },
    {
      name: "a multi-line window reports the key's line and column",
      code: [
        IMPORT,
        "new BrowserWindow({",
        "  webPreferences: {",
        "    sandbox: false,",
        "  },",
        "});",
      ].join("\n"),
      errors: [
        {
          messageId: "unsafe",
          data: { key: "sandbox", secure: "true", risk: UNSAFE_OPTIONS.sandbox?.risk ?? "" },
          line: 4,
          column: 5,
        },
      ],
    },
  ],
});
