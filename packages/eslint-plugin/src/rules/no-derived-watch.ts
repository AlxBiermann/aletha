// Rule `no-derived-watch` (PRD G-7): a Vue watcher whose callback only writes refs keeps derived
// state in sync by hand, a step behind its sources; `computed` derives it. Scope analysis decides
// what comes from Vue: an import from `vue`, or, since Nuxt auto-imports them, a watcher name that
// resolves to no variable or to a global the config declares. A local `watch` or one imported from
// another module is never taken for Vue's.
import type { Rule, Scope, SourceCode } from "eslint";

type Node = Rule.Node;

/** The fields of a key or literal node this rule reads; any ESTree node fits. */
interface Key {
  type: string;
  name?: unknown;
  value?: unknown;
  expressions?: readonly unknown[];
  quasis?: readonly { value: { cooked?: string | null | undefined } }[];
}

/** A function node as far as this rule reads it. */
interface Callback {
  type: string;
  async?: boolean;
  generator?: boolean;
  body?: Node;
}

const SOURCE = "vue";
// The watchers and the index of their callback argument.
const WATCHERS = new Map([
  ["watch", 1],
  ["watchEffect", 0],
  ["watchPostEffect", 0],
  ["watchSyncEffect", 0],
]);
const FUNCTIONS = new Set(["ArrowFunctionExpression", "FunctionExpression"]);
// TypeScript wrappers that leave the wrapped value as it is: `x as T`, `x!`, `x satisfies T`.
const TS_WRAPPERS = new Set(["TSAsExpression", "TSNonNullExpression", "TSSatisfiesExpression"]);

const messages = {
  derived:
    "`{{watcher}}()` only writes derived state into `{{name}}`. Fix: derive it with " +
    "`computed(() => …)`, or with a writable `computed({ get, set })`; keep watchers for work " +
    "outside Vue's state (a request, storage, the DOM).",
};

/** The value of a string literal or of a template literal without `${}`. */
function stringValue(node: Key): string | undefined {
  if (node.type === "Literal") return typeof node.value === "string" ? node.value : undefined;
  if (node.type !== "TemplateLiteral" || node.expressions?.length !== 0) return undefined;
  return node.quasis?.[0]?.value.cooked ?? undefined;
}

/** The name in `object.name`, `object["name"]`, `import { name }`, `import { "name" as x }`. */
function staticName(key: Key, computed = false): string | undefined {
  if (computed || key.type !== "Identifier") return stringValue(key);
  return typeof key.name === "string" ? key.name : undefined;
}

/** `import type …` and `import { type x }` load nothing at run time. */
function isTypeOnly(node: object): boolean {
  return "importKind" in node && node.importKind === "type";
}

/** `node` without the TypeScript wrappers around it: `(x as T)` is `x`. */
function unwrapped(node: Node): Node {
  let inner = node;
  while (TS_WRAPPERS.has(inner.type) && "expression" in inner) inner = inner.expression as Node;
  return inner;
}

/** Records each read of `variable` as a call of `watcher`. */
function addReads(callees: Map<object, string>, variable: Scope.Variable, watcher: string): void {
  for (const ref of variable.references) callees.set(ref.identifier, watcher);
}

/** Records each `ns.watch` and `ns["watch"]` of a namespace import's variable. */
function addMembers(callees: Map<object, string>, variable: Scope.Variable): void {
  for (const { identifier } of variable.references) {
    const member = (identifier as Node).parent;
    if (member?.type !== "MemberExpression" || member.object !== identifier) continue;
    const name = staticName(member.property, member.computed);
    if (name !== undefined && WATCHERS.has(name)) callees.set(member, name);
  }
}

/** The callees that call a watcher imported from `vue` by one import declaration. */
function addImported(
  sourceCode: SourceCode,
  declaration: Node & { type: "ImportDeclaration" },
  callees: Map<object, string>,
): void {
  if (stringValue(declaration.source) !== SOURCE || isTypeOnly(declaration)) return;
  for (const specifier of declaration.specifiers) {
    if (isTypeOnly(specifier)) continue;
    for (const variable of sourceCode.getDeclaredVariables(specifier)) {
      if (specifier.type === "ImportNamespaceSpecifier") addMembers(callees, variable);
      if (specifier.type !== "ImportSpecifier") continue;
      const name = staticName(specifier.imported);
      if (name !== undefined && WATCHERS.has(name)) addReads(callees, variable, name);
    }
  }
}

/** The callees that call a watcher as a global: Nuxt's auto-imports, declared or not. */
function addGlobals(globalScope: Scope.Scope, callees: Map<object, string>): void {
  for (const ref of globalScope.through) {
    const name = ref.identifier.name;
    if (WATCHERS.has(name)) callees.set(ref.identifier, name);
  }
  for (const watcher of WATCHERS.keys()) {
    const variable = globalScope.set.get(watcher);
    if (variable?.defs.length === 0) addReads(callees, variable, watcher);
  }
}

/** Every callee node that calls a Vue watcher, mapped to the watcher's name. */
function watcherCallees(sourceCode: SourceCode, statements: readonly { type: string }[]) {
  const callees = new Map<object, string>();
  for (const statement of statements) {
    if (statement.type !== "ImportDeclaration") continue;
    addImported(sourceCode, statement as Node & { type: "ImportDeclaration" }, callees);
  }
  const globalScope = sourceCode.scopeManager.globalScope;
  if (globalScope !== null) addGlobals(globalScope, callees);
  return callees;
}

/** The ref an expression writes, `x` of `x.value = …`; none for any other expression. */
function refTarget(expression: Node): Node | undefined {
  if (expression.type !== "AssignmentExpression" || expression.operator !== "=") return undefined;
  const left = expression.left as Node;
  if (left.type !== "MemberExpression") return undefined;
  if (staticName(left.property, left.computed) !== "value") return undefined;
  return unwrapped(left.object as Node);
}

/** The first ref a callback writes when its body does nothing but write refs; none otherwise. */
function onlyWrittenRef(argument: Node | undefined): Node | undefined {
  const callback = (argument === undefined ? argument : unwrapped(argument)) as
    Callback | undefined;
  if (callback === undefined || !FUNCTIONS.has(callback.type)) return undefined;
  if (callback.async === true || callback.generator === true || callback.body === undefined) {
    return undefined;
  }
  const { body } = callback;
  if (body.type !== "BlockStatement") return refTarget(body);
  const targets = body.body.map((statement) =>
    statement.type === "ExpressionStatement" ? refTarget(statement.expression as Node) : undefined,
  );
  return targets.includes(undefined) ? undefined : targets[0];
}

/** The ref as the message shows it: its last member, `state.fullName` is `fullName`. */
function refName(target: Node, sourceCode: SourceCode): string {
  if (target.type === "Identifier") return target.name;
  if (target.type === "MemberExpression" && target.property.type !== "PrivateIdentifier") {
    return staticName(target.property, target.computed) ?? sourceCode.getText(target);
  }
  return sourceCode.getText(target);
}

export const noDerivedWatch: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow Vue watchers whose callback only writes refs; derive them with `computed`",
    },
    schema: [],
    messages,
  },
  create(context) {
    const { sourceCode } = context;
    let callees = new Map<object, string>();
    return {
      Program(node) {
        callees = watcherCallees(sourceCode, node.body);
      },
      CallExpression(node) {
        const watcher = callees.get(unwrapped(node.callee as Node));
        if (watcher === undefined) return;
        const target = onlyWrittenRef(
          node.arguments[WATCHERS.get(watcher) ?? 0] as Node | undefined,
        );
        if (target === undefined) return;
        const name = refName(target, sourceCode);
        context.report({ node, messageId: "derived", data: { watcher, name } });
      },
    };
  },
};
