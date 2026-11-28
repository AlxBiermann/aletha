// Rule `no-unsafe-web-preferences` (PRD G-1): a `webPreferences` option that tears down the
// boundary between a page and Node, or the web's own protections, in a window or view built from
// `electron`, or in a child window a `setWindowOpenHandler` handler allows. The keys are items 2,
// 3, 4, 6, 8 and 9 of Electron's security checklist
// (https://www.electronjs.org/docs/latest/tutorial/security); each secure value is Electron's
// default (contextIsolation since 12, sandbox since 20), so an omitted key is safe. Scope analysis
// decides which class comes from `electron`, through imports, the global `require` and one made
// by `createRequire` of `node:module`. The rule follows object literals and variables that are
// never reassigned after their initializer, and reports nothing it cannot see: a parameter, a
// spread, a call result.
import type { Rule, Scope, SourceCode } from "eslint";

type Node = Rule.Node;
type ObjectNode = Extract<Node, { type: "ObjectExpression" }>;
type Property = Extract<ObjectNode["properties"][number], { type: "Property" }>;
type FunctionNode = Extract<
  Node,
  { type: "ArrowFunctionExpression" | "FunctionExpression" | "FunctionDeclaration" }
>;

/** The fields of a key, literal or template node this rule reads; any ESTree node fits. */
interface Key {
  type: string;
  name?: unknown;
  value?: unknown;
  expressions?: readonly unknown[];
  quasis?: readonly { value: { cooked?: string | null | undefined } }[];
}

/** An unsafe option: its secure value (Electron's default) and what the insecure one opens. */
interface UnsafeOption {
  secure: boolean;
  risk: string;
}

/** The `webPreferences` keys the rule checks, with their secure values and risks. */
export const UNSAFE_OPTIONS: Readonly<Record<string, UnsafeOption>> = {
  nodeIntegration: {
    secure: false,
    risk: "the page can call Node, so any script it runs can read files and start programs, and the sandbox goes off with it",
  },
  nodeIntegrationInWorker: {
    secure: false,
    risk: "the page's web workers can call Node, and the sandbox goes off with it",
  },
  nodeIntegrationInSubFrames: {
    secure: false,
    risk: "iframes and child windows get Node and run the preload script",
  },
  contextIsolation: {
    secure: true,
    risk: "the page shares the preload script's context and reaches the Electron APIs it holds",
  },
  sandbox: {
    secure: true,
    risk: "the renderer runs outside the operating system's sandbox and its preload script gets Node",
  },
  webSecurity: {
    secure: true,
    risk: "the same-origin policy is off and an https page may run code loaded over http",
  },
  allowRunningInsecureContent: {
    secure: false,
    risk: "an https page runs scripts and styles loaded over http",
  },
  experimentalFeatures: {
    secure: false,
    risk: "the page gets Chromium features that Chromium has not enabled and Electron has not tested",
  },
};

const ELECTRON: ReadonlySet<string> = new Set(["electron", "electron/main"]);
// The module that exports `createRequire`, under both of its names.
const NODE_MODULE: ReadonlySet<string> = new Set(["module", "node:module"]);
// The `webContents` method whose handler may return the options of a child window.
const OPEN_HANDLER = "setWindowOpenHandler";
// The function nodes whose `return` belongs to themselves, not to the function around them.
const FUNCTIONS = new Set(["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration"]);
const WINDOW_CLASSES = new Set(["BrowserWindow", "BrowserView", "WebContentsView"]);
// TypeScript wrappers that leave the wrapped value as it is: `x as T`, `x!`, `satisfies`, `<T>x`.
const TS_WRAPPERS = new Set([
  "TSAsExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
]);
// How many variables the rule follows from a use to the value: `const W = electron.BrowserWindow`.
const DEPTH = 5;
// What an import from `electron` holds when it is the module object, not one export.
const MODULE = "*";

const messages = {
  unsafe:
    "`webPreferences.{{key}}` is not `{{secure}}`: {{risk}}. Fix: remove the option or set it to " +
    "`{{secure}}` (Electron's default), and give the renderer only what it needs through " +
    "`contextBridge.exposeInMainWorld` in the preload script, backed by `ipcMain.handle` in the " +
    "main process.",
};

/** A finding: the property to report, its key and the option it is. */
interface Finding extends UnsafeOption {
  property: Property;
  key: string;
}

/** ESLint sets `parent` on every node before rules run; scope definitions carry plain nodes. */
function asNode(node: { type: string }): Node {
  return node as Node;
}

/** The value of a string literal or of a template literal without `${}`. */
function stringValue(node: Key): string | undefined {
  if (node.type === "Literal") return typeof node.value === "string" ? node.value : undefined;
  if (node.type !== "TemplateLiteral" || node.expressions?.length !== 0) return undefined;
  return node.quasis?.[0]?.value.cooked ?? undefined;
}

/** The name in `object.name`, `object["name"]`, `{ name: x }`, `{ "name": x }`, `import { name }`. */
function staticName(key: Key, computed = false): string | undefined {
  if (computed || key.type !== "Identifier") return stringValue(key);
  return typeof key.name === "string" ? key.name : undefined;
}

/** Whether a source literal names one of `modules`: `electron` or `electron/main` by default. */
function isSourceOf(source: Key | null | undefined, modules = ELECTRON): boolean {
  const name = source ? stringValue(source) : undefined;
  return name !== undefined && modules.has(name);
}

/** `import type …` and `import { type x }` bind no value. */
function isTypeOnly(node: object): boolean {
  return "importKind" in node && node.importKind === "type";
}

/** `node` without the TypeScript wrappers around it. */
function unwrapped(node: { type: string }): Node {
  let inner = node as { type: string; expression?: { type: string } };
  while (TS_WRAPPERS.has(inner.type) && inner.expression !== undefined) inner = inner.expression;
  return asNode(inner);
}

/** The variable `node` names where it stands; undefined for a non-identifier or an undeclared global. */
function variableOf(sourceCode: SourceCode, node: Node): Scope.Variable | undefined {
  if (node.type !== "Identifier") return undefined;
  for (let scope: Scope.Scope | null = sourceCode.getScope(node); scope; scope = scope.upper) {
    const variable = scope.set.get(node.name);
    if (variable !== undefined) return variable;
  }
  return undefined;
}

/** The one definition of a variable written nowhere but there; undefined otherwise. */
function soleDefinition(variable: Scope.Variable | undefined): Scope.Definition | undefined {
  if (variable?.defs.length !== 1) return undefined;
  const [definition] = variable.defs;
  if (definition === undefined) return undefined;
  const writes = variable.references.filter((ref) => ref.isWrite());
  return writes.every((ref) => ref.identifier === definition.name) ? definition : undefined;
}

/** The initializer of `x` in `const x = …` (also `let`, `var`) when `x` is never reassigned. */
function initialValue(sourceCode: SourceCode, node: Node): Node | undefined {
  const definition = soleDefinition(variableOf(sourceCode, node));
  if (definition?.type !== "Variable" || definition.node.id.type !== "Identifier") return undefined;
  return definition.node.init ? asNode(definition.node.init) : undefined;
}

/** The object literal `node` is, or names through never-reassigned variables. */
function objectLiteral(sourceCode: SourceCode, node: Node, depth = DEPTH): ObjectNode | undefined {
  const inner = unwrapped(node);
  if (inner.type === "ObjectExpression") return inner;
  const next = depth > 0 ? initialValue(sourceCode, inner) : undefined;
  return next && objectLiteral(sourceCode, next, depth - 1);
}

/** What the identifier `node` imports from one of `modules`, when it is such an import binding. */
function importOf(sourceCode: SourceCode, node: Node, modules: ReadonlySet<string>) {
  const definition = soleDefinition(variableOf(sourceCode, node));
  return definition?.type === "ImportBinding" ? importedFrom(definition, modules) : undefined;
}

/** `createRequire` of `node:module`: a named import, or a member of the module's import. */
function isCreateRequire(sourceCode: SourceCode, node: Node): boolean {
  const inner = unwrapped(node);
  if (inner.type !== "MemberExpression") {
    return importOf(sourceCode, inner, NODE_MODULE) === "createRequire";
  }
  const name = staticName(inner.property, inner.computed);
  return (
    name === "createRequire" && importOf(sourceCode, asNode(inner.object), NODE_MODULE) === MODULE
  );
}

/**
 * Whether `callee` is a `require`: the global one, or one `createRequire(…)` returns, called at
 * once or held by a never-reassigned variable (`const require = createRequire(import.meta.url)`).
 */
function isRequire(sourceCode: SourceCode, callee: Node): boolean {
  const inner = unwrapped(callee);
  if (inner.type === "Identifier" && inner.name === "require") {
    if (!variableOf(sourceCode, inner)?.defs.length) return true;
  }
  const made = inner.type === "Identifier" ? initialValue(sourceCode, inner) : inner;
  const call = made && unwrapped(made);
  return call?.type === "CallExpression" && isCreateRequire(sourceCode, asNode(call.callee));
}

/** `require("electron")` through the global `require` or one made by `createRequire`. */
function isRequireOfElectron(sourceCode: SourceCode, node: Node): boolean {
  if (node.type !== "CallExpression" || node.arguments.length !== 1) return false;
  const [source] = node.arguments;
  return isSourceOf(source) && isRequire(sourceCode, asNode(node.callee));
}

/** The parts of an import binding's node this rule reads, TypeScript's `import x = require(…)` too. */
interface Binding {
  type: string;
  imported?: Key;
  moduleReference?: { expression?: Key };
}

/** What TypeScript's `import x = require("<module>")` holds: the module object, unless type-only. */
function requiredWithImport(binding: Binding, modules: ReadonlySet<string>): string | undefined {
  const fromModule = isSourceOf(binding.moduleReference?.expression, modules);
  return fromModule && !isTypeOnly(binding) ? MODULE : undefined;
}

/** What an import binding from one of `modules` holds: an export's name, `*` for the module object. */
function importedFrom(definition: Scope.Definition, modules = ELECTRON): string | undefined {
  if (definition.type !== "ImportBinding") return undefined;
  const binding: Binding = definition.node;
  if (binding.type === "TSImportEqualsDeclaration") return requiredWithImport(binding, modules);
  const declaration = definition.parent;
  if (!isSourceOf(declaration.source, modules) || isTypeOnly(declaration) || isTypeOnly(binding)) {
    return undefined;
  }
  const name = binding.imported ? staticName(binding.imported) : MODULE;
  return name === "default" ? MODULE : name;
}

/** Whether `node` is the module object of `electron`: an import, `require` or a variable holding it. */
function isElectronModule(sourceCode: SourceCode, node: Node, depth = DEPTH): boolean {
  const inner = unwrapped(node);
  if (isRequireOfElectron(sourceCode, inner)) return true;
  if (inner.type !== "Identifier" || depth === 0) return false;
  const definition = soleDefinition(variableOf(sourceCode, inner));
  if (definition?.type === "ImportBinding") return importedFrom(definition) === MODULE;
  const init = initialValue(sourceCode, inner);
  return init !== undefined && isElectronModule(sourceCode, init, depth - 1);
}

/** The export a binding destructured from `electron` takes: `{ BrowserWindow: W } = require(…)`. */
function destructuredExport(
  sourceCode: SourceCode,
  definition: Scope.Definition,
  depth: number,
): string | undefined {
  if (definition.type !== "Variable") return undefined;
  const { id, init } = definition.node;
  if (id.type !== "ObjectPattern" || !init) return undefined;
  if (!isElectronModule(sourceCode, asNode(init), depth - 1)) return undefined;
  const property = id.properties.find((candidate) => {
    if (candidate.type !== "Property") return false;
    const target =
      candidate.value.type === "AssignmentPattern" ? candidate.value.left : candidate.value;
    return target === definition.name;
  });
  return property?.type === "Property" ? staticName(property.key, property.computed) : undefined;
}

/** The name of the `electron` export `node` is, through imports, `require` and variables. */
function electronExport(sourceCode: SourceCode, node: Node, depth = DEPTH): string | undefined {
  const inner = unwrapped(node);
  if (inner.type === "MemberExpression") {
    return isElectronModule(sourceCode, asNode(inner.object), depth)
      ? staticName(inner.property, inner.computed)
      : undefined;
  }
  if (inner.type !== "Identifier" || depth === 0) return undefined;
  const definition = soleDefinition(variableOf(sourceCode, inner));
  if (definition === undefined) return undefined;
  if (definition.type === "ImportBinding") return importedFrom(definition);
  const init = initialValue(sourceCode, inner);
  return init
    ? electronExport(sourceCode, init, depth - 1)
    : destructuredExport(sourceCode, definition, depth);
}

/**
 * The properties of an object literal whose values stand, by key in source order: the last one per
 * key, and none before a spread or a computed key that is not a literal, which may override them.
 */
function standingProperties(object: ObjectNode): [string, Property][] {
  const standing = new Map<string, Property>();
  for (const property of [...object.properties].reverse()) {
    if (property.type !== "Property") break;
    const key = staticName(property.key, property.computed);
    if (key === undefined) break;
    if (!standing.has(key)) standing.set(key, property);
  }
  return [...standing].reverse();
}

/** Each checked key of a `webPreferences` literal whose value is not the secure boolean literal. */
function unsafeOptions(preferences: ObjectNode): Finding[] {
  return standingProperties(preferences).flatMap(([key, property]) => {
    const option = Object.hasOwn(UNSAFE_OPTIONS, key) ? UNSAFE_OPTIONS[key] : undefined;
    if (option === undefined) return [];
    const value = unwrapped(property.value);
    const secure = value.type === "Literal" && value.value === option.secure;
    return secure ? [] : [{ property, key, ...option }];
  });
}

/** The `webPreferences` object literal of a constructor's options, when the rule can see it. */
function preferencesOf(sourceCode: SourceCode, options: Node): ObjectNode | undefined {
  const object = objectLiteral(sourceCode, options);
  const preferences = object && new Map(standingProperties(object)).get("webPreferences");
  return preferences && objectLiteral(sourceCode, asNode(preferences.value));
}

/** Whether `node` is a function: an arrow, a function expression or a declaration. */
function isFunction(node: Node): node is FunctionNode {
  return FUNCTIONS.has(node.type);
}

/** The function `node` is, or names through a declaration or a never-reassigned variable. */
function functionOf(sourceCode: SourceCode, node: Node): FunctionNode | undefined {
  const inner = unwrapped(node);
  if (isFunction(inner)) return inner;
  const definition = soleDefinition(variableOf(sourceCode, inner));
  const target =
    definition?.type === "FunctionName" ? asNode(definition.node) : initialValue(sourceCode, inner);
  const value = target && unwrapped(target);
  return value && isFunction(value) ? value : undefined;
}

/** The values `fn` returns: an arrow's expression body, else each `return x` outside nested functions. */
function returnedValues(sourceCode: SourceCode, fn: FunctionNode): Node[] {
  if (fn.body.type !== "BlockStatement") return [asNode(fn.body)];
  const values: Node[] = [];
  const visit = (node: { type: string }): void => {
    if (node.type === "ReturnStatement") {
      const { argument } = node as { argument?: { type: string } | null };
      if (argument) values.push(asNode(argument));
      return;
    }
    if (FUNCTIONS.has(node.type)) return;
    const children = (sourceCode.visitorKeys[node.type] ?? []).flatMap(
      (key) => (node as unknown as Record<string, unknown>)[key],
    );
    for (const child of children) {
      if (typeof child === "object" && child !== null && "type" in child) visit(child as Node);
    }
  };
  fn.body.body.forEach(visit);
  return values;
}

/**
 * The `webPreferences` object literal of the child window a window-open handler allows with the
 * returned `value`: `{ action: "allow", overrideBrowserWindowOptions: { webPreferences } }`.
 */
function childPreferences(sourceCode: SourceCode, value: Node): ObjectNode | undefined {
  const object = objectLiteral(sourceCode, value);
  const standing = new Map(object ? standingProperties(object) : []);
  const action = standing.get("action");
  if (action === undefined || stringValue(unwrapped(action.value)) !== "allow") return undefined;
  const options = standing.get("overrideBrowserWindowOptions");
  return options && preferencesOf(sourceCode, asNode(options.value));
}

/** The `webPreferences` literals a `webContents.setWindowOpenHandler(handler)` call gives. */
function handlerPreferences(sourceCode: SourceCode, call: Node): ObjectNode[] {
  if (call.type !== "CallExpression") return [];
  const callee = unwrapped(asNode(call.callee));
  if (callee.type !== "MemberExpression") return [];
  if (staticName(callee.property, callee.computed) !== OPEN_HANDLER) return [];
  const [handler] = call.arguments;
  const fn = handler && functionOf(sourceCode, asNode(handler));
  return (fn ? returnedValues(sourceCode, fn) : [])
    .map((value) => childPreferences(sourceCode, value))
    .filter((preferences) => preferences !== undefined);
}

export const noUnsafeWebPreferences: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow `webPreferences` of an Electron window, view or allowed child window that turn off a protection Electron's security checklist keeps on by default",
      url: "https://www.electronjs.org/docs/latest/tutorial/security",
    },
    schema: [],
    messages,
  },
  create(context) {
    const { sourceCode } = context;
    const report = (preferences: ObjectNode | undefined) => {
      for (const { property, key, secure, risk } of preferences ? unsafeOptions(preferences) : []) {
        context.report({
          node: asNode(property),
          messageId: "unsafe",
          data: { key, secure: String(secure), risk },
        });
      }
    };
    return {
      NewExpression(node) {
        const [options] = node.arguments;
        if (options === undefined) return;
        const name = electronExport(sourceCode, asNode(node.callee));
        if (name === undefined || !WINDOW_CLASSES.has(name)) return;
        report(preferencesOf(sourceCode, asNode(options)));
      },
      CallExpression(node) {
        handlerPreferences(sourceCode, node).forEach(report);
      },
    };
  },
};
