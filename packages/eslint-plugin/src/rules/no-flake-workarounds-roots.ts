// The test-runner bindings rule `no-flake-workarounds` judges, found by scope analysis: globals
// that are not declared in the file, and imports from a runner or its config module. A local
// binding of the same name is never one of them.
import type { Rule, Scope, SourceCode } from "eslint";

type Node = Rule.Node;
type Program = SourceCode["ast"];
type ImportNode = Extract<Program["body"][number], { type: "ImportDeclaration" }>;
type Specifier = ImportNode["specifiers"][number];

/**
 * What a binding is to the rule: a test function (`it`, `test`, `describe`, …), a test function
 * that is always skipped (`xit`, …), Jest's `jest` object, a config helper (`defineConfig`), or
 * Cypress's `cy`.
 */
export type RootKind = "test" | "skipped" | "jest" | "config" | "cy";

/** A use of a runner binding: the node that stands for it and what it is. */
export interface Root {
  node: Node;
  kind: RootKind;
  /** The binding is Playwright's `test`, whose `skip(condition)` is a conditional skip. */
  playwright: boolean;
}

/** The fields of a key or literal node this module reads; any ESTree node fits. */
interface Key {
  type: string;
  name?: unknown;
  value?: unknown;
}

type Exports = ReadonlyMap<string, RootKind>;

const TEST_EXPORTS: [string, RootKind][] = [
  ["it", "test"],
  ["test", "test"],
  ["describe", "test"],
  ["suite", "test"],
];
const CONFIG_EXPORTS: [string, RootKind][] = [
  ["defineConfig", "config"],
  ["defineProject", "config"],
];
const JEST_EXPORTS: [string, RootKind][] = [
  ["xit", "skipped"],
  ["xtest", "skipped"],
  ["xdescribe", "skipped"],
  ["jest", "jest"],
];

/** Per module: the exports the rule knows. */
const MODULES: ReadonlyMap<string, Exports> = new Map([
  ["vitest", new Map(TEST_EXPORTS)],
  ["node:test", new Map(TEST_EXPORTS)],
  ["bun:test", new Map(TEST_EXPORTS)],
  ["@jest/globals", new Map([...TEST_EXPORTS, ...JEST_EXPORTS])],
  ["@playwright/test", new Map([...TEST_EXPORTS, ...CONFIG_EXPORTS])],
  ["vitest/config", new Map(CONFIG_EXPORTS)],
  ["vite", new Map(CONFIG_EXPORTS)],
]);
const PLAYWRIGHT = "@playwright/test";
// Modules whose default export is their `test`; any other default import is read as a namespace.
const DEFAULT_IS_TEST = new Set(["node:test", PLAYWRIGHT]);

/** Globals of vitest (`globals: true`), Jest, Mocha (BDD and TDD), Jasmine and Cypress. */
const GLOBALS: ReadonlyMap<string, RootKind> = new Map([
  ...TEST_EXPORTS,
  ["context", "test"],
  ["specify", "test"],
  ["xit", "skipped"],
  ["xtest", "skipped"],
  ["xdescribe", "skipped"],
  ["xcontext", "skipped"],
  ["xspecify", "skipped"],
  ["jest", "jest"],
  ["cy", "cy"],
]);

/** ESLint sets `parent` on every node before rules run; scope references carry plain nodes. */
export function asNode(node: { type: string }): Node {
  return node as Node;
}

/** The name in `object.name`, `object["name"]`, `{ name: x }`, `{ "name": x }`, `import { name }`. */
export function staticName(key: Key, computed = false): string | undefined {
  if (key.type === "Literal") return typeof key.value === "string" ? key.value : undefined;
  if (computed || key.type !== "Identifier") return undefined;
  return typeof key.name === "string" ? key.name : undefined;
}

/** `import type …` and `import { type x }` bind no value. */
function isTypeOnly(node: object): boolean {
  return "importKind" in node && node.importKind === "type";
}

/** Every read of `name` that resolves to the global: unresolved, or a configured global. */
function globalReads(globalScope: Scope.Scope, name: string): Node[] {
  const variable = globalScope.set.get(name);
  const configured = variable?.defs.length === 0 ? variable.references : [];
  const unresolved = globalScope.through.filter((ref) => ref.identifier.name === name);
  return [...new Set([...unresolved, ...configured])]
    .filter((ref) => ref.isRead())
    .map((ref) => asNode(ref.identifier));
}

/** Every read of the binding an import specifier declares. */
function importReads(sourceCode: SourceCode, specifier: Specifier): Node[] {
  return sourceCode
    .getDeclaredVariables(specifier)
    .flatMap((variable) => variable.references)
    .filter((ref) => ref.isRead())
    .map((ref) => asNode(ref.identifier));
}

/** `ns.it` on a namespace (or default) import: a root when the module exports a known name. */
function namespaceMember(use: Node, exports: Exports, playwright: boolean): Root[] {
  const parent = use.parent;
  if (parent?.type !== "MemberExpression" || parent.object !== use) return [];
  const name = staticName(parent.property, parent.computed);
  const kind = name === undefined ? undefined : exports.get(name);
  return kind === undefined ? [] : [{ node: parent, kind, playwright }];
}

/** The roots one import specifier of a known module yields: one per use. */
function specifierRoots(sourceCode: SourceCode, specifier: Specifier, module: string): Root[] {
  const exports = MODULES.get(module);
  if (exports === undefined || isTypeOnly(specifier)) return [];
  const uses = importReads(sourceCode, specifier);
  const playwright = module === PLAYWRIGHT;
  if (specifier.type === "ImportSpecifier") {
    const name = staticName(specifier.imported);
    const kind = name === undefined ? undefined : exports.get(name);
    return kind === undefined ? [] : uses.map((node) => ({ node, kind, playwright }));
  }
  if (specifier.type === "ImportDefaultSpecifier" && DEFAULT_IS_TEST.has(module)) {
    return uses.map((node) => ({ node, kind: "test", playwright }));
  }
  return uses.flatMap((use) => namespaceMember(use, exports, playwright));
}

/** The roots of one import declaration; none for a type-only import or an unknown module. */
function importRoots(sourceCode: SourceCode, declaration: ImportNode): Root[] {
  const module = declaration.source.value;
  if (typeof module !== "string" || isTypeOnly(declaration)) return [];
  return declaration.specifiers.flatMap((specifier) =>
    specifierRoots(sourceCode, specifier, module),
  );
}

/** Every use of a test runner's binding in the file, globals and imports. */
export function runnerRoots(sourceCode: SourceCode): Root[] {
  const globalScope = sourceCode.scopeManager.globalScope;
  const globals =
    globalScope === null
      ? []
      : [...GLOBALS].flatMap(([name, kind]) =>
          globalReads(globalScope, name).map((node) => ({ node, kind, playwright: false })),
        );
  const imports = sourceCode.ast.body.flatMap((statement) =>
    statement.type === "ImportDeclaration" ? importRoots(sourceCode, statement) : [],
  );
  return [...globals, ...imports];
}
