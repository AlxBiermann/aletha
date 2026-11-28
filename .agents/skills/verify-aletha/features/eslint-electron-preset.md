---
covers:
  - "packages/eslint-plugin/src/rules/no-unsafe-web-preferences*"
  - "fixtures/eslint-plugin/electron/**"
  - "fixtures/eslint-plugin/electron-preset.config.mjs"
last_verified: 2026-11-28
status: verified
---

# eslint-electron-preset

## Sub-features

- `configs.electron` of `@aletha/eslint-plugin` (`packages/eslint-plugin/src/index.ts`) is a flat
  config named `aletha/electron` that registers the plugin as `aletha` and sets
  `aletha/no-unsafe-web-preferences` to `error`. Like `configs.node` it has no `files` and no
  `ignores`. It stacks with `configs.node` (main process and preload script) and `configs.react`
  (a React renderer): all three register the same plugin object, which ESLint accepts; a second,
  different object under `aletha` fails ESLint's config validation with
  `Cannot redefine plugin "aletha"` (`src/plugin.test.ts` holds both). The plugin's `index.ts`,
  `message-contract.ts` and `plugin.test.ts` belong to feature `eslint-node-preset`.
- `aletha/no-unsafe-web-preferences` (`meta.type: "problem"`, no options, no autofix, no
  suggestion: removing an option can break a renderer that relies on it; `meta.docs.url` is
  Electron's security checklist) reads the first argument of `new BrowserWindow(…)`,
  `new BrowserView(…)` (deprecated, still in Electron 45) and `new WebContentsView(…)`, and the
  `overrideBrowserWindowOptions` of the child window a `setWindowOpenHandler` handler allows
  (below), and reports
  each of these keys of its `webPreferences` whose value is not the secure boolean literal. Each
  secure value is Electron 45's default, so an omitted key is safe. Source: the
  [security checklist](https://www.electronjs.org/docs/latest/tutorial/security) and the
  [`WebPreferences` structure](https://www.electronjs.org/docs/latest/api/structures/web-preferences)
  of the version the reference app pins (`electron@45.4.1`):

  | Key                           | Secure  | Checklist item                                           |
  | ----------------------------- | ------- | -------------------------------------------------------- |
  | `nodeIntegration`             | `false` | 2. Do not enable Node.js integration for remote content  |
  | `nodeIntegrationInWorker`     | `false` | 2.                                                       |
  | `nodeIntegrationInSubFrames`  | `false` | 2.                                                       |
  | `contextIsolation`            | `true`  | 3. Enable Context Isolation (default since Electron 12)  |
  | `sandbox`                     | `true`  | 4. Enable process sandboxing (default since Electron 20) |
  | `webSecurity`                 | `true`  | 6. Do not disable `webSecurity`                          |
  | `allowRunningInsecureContent` | `false` | 8. Do not enable `allowRunningInsecureContent`           |
  | `experimentalFeatures`        | `false` | 9. Do not enable experimental features                   |

- Any value other than the secure literal is reported, an expression too
  (`contextIsolation: !isDev`, shorthand `{ sandbox }`): a computed value is how the boundary gets
  switched off in one build. Keys are identifiers, string literals or computed string literals;
  TypeScript's `as`, `satisfies`, `!` and `<T>x` around the argument, the `webPreferences` object
  or a value are looked through (`true as const` is `true`). Reported at the key.
- Which class comes from `electron` (or `electron/main`) is decided by scope analysis: a named
  import (also renamed or string-named), a member of a default, namespace or `{ default as x }`
  import (`electron.BrowserWindow`, `electron["BrowserWindow"]`), TypeScript's
  `import electron = require("electron")`, `const { BrowserWindow } = require("electron")` (also
  renamed, also with a default), `require("electron").BrowserWindow` through the global
  `require` or a `require` made by `createRequire` of `node:module` or `module` (a named import,
  also renamed, or a member of the module's import; held by a never-reassigned variable of any
  name, or called at once: `createRequire(import.meta.url)("electron")`), and a variable holding
  the class or the module object. Not reported: a local class or an import from another module
  named `BrowserWindow`, a local function named `require` (declared or an arrow), a reassigned
  `require`, a `createRequire` imported from another module, a `require` of another module, a
  type-only import, another export of `electron` (`new Notification(…)`).
- Child windows: the handler of any `<x>.setWindowOpenHandler(handler)` call (matched by the
  method's name: the receiver, `win.webContents` or an event's `contents`, cannot be traced to
  `electron`) is an arrow, a function expression, or a declaration or never-reassigned `const`
  naming one. Each value it returns (an arrow's expression body, else every `return x` outside
  nested functions) that is an object literal, also through a `const`, whose standing `action` is
  the string `"allow"` (`as const` looked through) has its `overrideBrowserWindowOptions` read
  like a constructor's options. A handler that returns `{ action: "deny" }` (with any options),
  an `action` that is no literal (a variable, a condition), a returned call result, a parameter as
  handler and another method (`setPermissionRequestHandler`) are not reported.
- What the rule cannot see, it does not report, rather than guess: the argument and the
  `webPreferences` value are followed only through object literals and variables whose one
  declaration initialises them and that are never reassigned
  (`const options = { webPreferences: { sandbox: false } }; new BrowserWindow(options)` is
  reported). A parameter, a reassigned `let`, a call result, a spread (`{ ...base }`, also inside
  `webPreferences`) and a key set later (`options.webPreferences.sandbox = false`) are not followed.
  In each object literal only the value that stands counts: of two equal keys the last
  (`{ sandbox: true, sandbox: false }` is reported, `{ sandbox: false, sandbox: true }` is not),
  and a key followed by a spread or a computed key that is not a literal is not reported
  (`{ sandbox: false, ...safe }`, `{ webPreferences: { sandbox: false }, ...overrides }`), since
  that may override it; a key after a spread is (`{ ...base, sandbox: false }`).
  A `webPreferences` object no constructor receives (`open({ webPreferences: { … } })`) and the
  same keys elsewhere (`payments({ sandbox: false })`) are not reported.
- Out of reach: `enableBlinkFeatures` (item 10: a string with no secure literal),
  `<webview>` attributes (items 11 and 12) and `webviewTag`, `Reflect.construct`, a
  `createRequire` taken by `require("node:module")`, a conditional handler result
  (`return ok ? allow : deny`), `enableRemoteModule` (the `remote` module was removed in
  Electron 14 and Electron 45 ignores the key) and `@electron/remote` (an import: the
  dependency-cruiser preset's concern, #285).
- Message, with the key, its secure value and a risk per key: "`webPreferences.sandbox` is not
  `true`: the renderer runs outside the operating system's sandbox and its preload script gets
  Node. Fix: remove the option or set it to `true` (Electron's default), and give the renderer only
  what it needs through `contextBridge.exposeInMainWorld` in the preload script, backed by
  `ipcMain.handle` in the main process."

## How to get to it (user POV)

A consumer's flat config imports the plugin and adds the presets. The fixture config
`fixtures/eslint-plugin/electron-preset.config.mjs` is that consumer, with an entry that lets the
reference apps keep their comments:

    import tseslint from "typescript-eslint";
    import aletha from "../../packages/eslint-plugin/src/index.ts";

    export default [
      { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
      aletha.configs.node,
      aletha.configs.electron,
      {
        files: ["fixtures/reference/**"],
        rules: { "aletha/no-comments": "off" },
      },
    ];

From the repo root, `pnpm exec eslint --config fixtures/eslint-plugin/electron-preset.config.mjs fixtures/eslint-plugin/electron/main.ts`
prints seven errors ending in `aletha/no-unsafe-web-preferences` and exits 1; on
`fixtures/reference/electron/main.js` (`contextIsolation: true`, `nodeIntegration: false`,
`sandbox: true`, a window-open handler that returns `{ action: "deny" }`) it prints nothing and
exits 0. This repo has no Electron code: nothing here loads
the preset but the fixtures, and the promoted bundle `tools/vendor/eslint-plugin.mjs` gets it with
#287.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs eslint-electron-preset`. It runs the
repo's ESLint (`node_modules/eslint/bin/eslint.js`) from the repo root with
`--config fixtures/eslint-plugin/electron-preset.config.mjs --format json` (ESLint writes nothing,
so there is no temp copy) and asserts exact reports, all `aletha/no-unsafe-web-preferences`, each
message containing `. Fix: `:

- `fixtures/eslint-plugin/electron/main.ts` exits 1 with `11:7 nodeIntegration` (literal in
  `new BrowserWindow`), `12:7 contextIsolation` (an expression), `17:18 sandbox` (a
  `satisfies`-wrapped `const` given to `new WebContentsView`), `24:44 webSecurity` (`as boolean`
  in a `const` options object given to `new electron.BrowserWindow` of a namespace import),
  `33:52 nodeIntegrationInSubFrames` (a computed string key, class destructured and renamed from
  `require("electron")`), `38:58 allowRunningInsecureContent` (`new BrowserView` destructured
  from a `require` that `createRequire(import.meta.url)` made) and `43:55 nodeIntegrationInWorker`
  (the `overrideBrowserWindowOptions` a `setWindowOpenHandler` arrow allows).
- `fixtures/eslint-plugin/electron/clean.ts` (secure literals with `true as const`, no
  `webPreferences`, a `BrowserWindow` imported from another module, options from a parameter,
  `sandbox: false` outside any window, a class from `createRequire`'s `require` of another module,
  a handler that denies with unsafe options) exits 0 with no message.
- `fixtures/reference/electron/main.js` exits 0 with no message (an ignored file would show a
  warning, so the file is really linted).
- The same file with its one `sandbox: true` turned into `sandbox: false`, given on stdin with
  `--stdin --stdin-filename fixtures/reference/electron/main.js`, exits 1 with exactly
  `23:7 sandbox`; the file on disk is unchanged.

## Gotchas

- The stacked `node` preset reports comments and timers: `main.ts` and `clean.ts` have neither,
  so every report is `aletha/no-unsafe-web-preferences`; a comment added to a fixture changes the
  driver's expected reports. The reference app documents itself in comments, so the fixture
  config turns `aletha/no-comments` off for `fixtures/reference/**`.
- With `--config`, ESLint resolves `files` globs against the working directory: that entry works
  when ESLint runs from the repo root, as the driver does.
- The fixtures are `.ts` so the root lint config does not lint them; nothing type-checks them
  (`./testing.js` in `clean.ts` does not exist).
- The reference app's `package.json` and lockfile are protected: the driver changes nothing
  there; the seeded violation exists only on ESLint's stdin.
- ESLint's stylish output drops the message's final full stop; the JSON output keeps it.
