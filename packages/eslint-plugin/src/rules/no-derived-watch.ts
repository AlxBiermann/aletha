// Rule `no-derived-watch` (PRD G-7): a Vue watcher whose callback only writes refs keeps derived
// state in sync by hand, a step behind its sources; `computed` derives it. Scope analysis decides
// what comes from Vue: an import from one of Vue's modules (`SOURCES`), or, since Nuxt auto-imports
// them, a watcher name that resolves to no variable or to a global the config declares. A local
// `watch` or one imported from another module is never taken for Vue's.
import type { Rule, Scope, SourceCode } from "eslint";

type Node = Rule.Node;
type Range = [number, number];

/** The fields of a key or literal node this rule reads; any ESTree node fits. */
interface Key {
  type: string;
  name?: unknown;
  value?: unknown;
  expressions?: readonly unknown[];
  quasis?: readonly { value: { cooked?: string | null | undefined } }[];
}

// The watchers and the index of their callback argument.
const WATCHERS = new Map([
  ["watch", 1],
  ["watchEffect", 0],
  ["watchPostEffect", 0],
  ["watchSyncEffect", 0],
]);
const ALL = new Set(WATCHERS.keys());
// The modules that export Vue's watchers, and which of them each exports: Vue itself, its runtime
// packages, Nuxt's explicit auto-import module, and the Vue 2 bridges.
const SOURCES = new Map<string, ReadonlySet<string>>([
  ["vue", ALL],
  ["#imports", ALL],
  ["@vue/runtime-core", ALL],
  ["@vue/reactivity", new Set(["watch"])],
  ["vue-demi", ALL],
  ["@vue/composition-api", ALL],
]);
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
function addMembers(
  callees: Map<object, string>,
  variable: Scope.Variable,
  names: ReadonlySet<string>,
): void {
  for (const { identifier } of variable.references) {
    const member = (identifier as Node).parent;
    if (member?.type !== "MemberExpression" || member.object !== identifier) continue;
    const name = staticName(member.property, member.computed);
    if (name !== undefined && names.has(name)) callees.set(member, name);
  }
}

/** Records the calls of a watcher one import specifier of a Vue module brings in. */
function addSpecifier(
  callees: Map<object, string>,
  specifier: { type: string; imported?: Key },
  variable: Scope.Variable,
  names: ReadonlySet<string>,
): void {
  if (specifier.type === "ImportNamespaceSpecifier") addMembers(callees, variable, names);
  if (specifier.type !== "ImportSpecifier" || specifier.imported === undefined) return;
  const name = staticName(specifier.imported);
  if (name !== undefined && names.has(name)) addReads(callees, variable, name);
}

/** The callees that call a watcher imported from one of Vue's modules by one import declaration. */
function addImported(
  sourceCode: SourceCode,
  declaration: Node & { type: "ImportDeclaration" },
  callees: Map<object, string>,
): void {
  const names = SOURCES.get(stringValue(declaration.source) ?? "");
  if (names === undefined || isTypeOnly(declaration)) return;
  for (const specifier of declaration.specifiers) {
    if (isTypeOnly(specifier)) continue;
    for (const variable of sourceCode.getDeclaredVariables(specifier)) {
      addSpecifier(callees, specifier, variable, names);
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

/** The child nodes of `node`, without the static names in `a.name` and `{ name: … }`. */
function childNodes(node: Node, sourceCode: SourceCode): Node[] {
  const fields = node as unknown as Record<string, unknown>;
  const named = (node.type === "MemberExpression" || node.type === "Property") && !node.computed;
  const keys = (sourceCode.visitorKeys[node.type] ?? []).filter(
    (key) => !named || (key !== "property" && key !== "key"),
  );
  return keys
    .flatMap((key) => [fields[key]].flat())
    .filter((child): child is Node => typeof child === "object" && child !== null);
}

/** The identifier an expression starts from: `state` of `state.total`; none for `this.x`. */
function rootIdentifier(node: Node): (Node & { type: "Identifier" }) | undefined {
  let inner = unwrapped(node);
  while (inner.type === "MemberExpression") inner = unwrapped(inner.object as Node);
  return inner.type === "Identifier" ? inner : undefined;
}

/** The variable an expression's root identifier resolves to; none for a global or `this`. */
function rootVariable(node: Node, sourceCode: SourceCode): Scope.Variable | undefined {
  const root = rootIdentifier(node);
  if (root === undefined) return undefined;
  let scope: Scope.Scope | null = sourceCode.getScope(root);
  while (scope !== null && !scope.set.has(root.name)) scope = scope.upper;
  return scope?.set.get(root.name);
}

/**
 * Whether `node` reads `target`: the same source text with its root resolving to the same
 * variable, so a parameter that reuses the ref's name (`(total, p) => total + p`) is no read.
 */
function readsTarget(node: Node, target: Node, sourceCode: SourceCode): boolean {
  const named = node.type === "Identifier" || node.type === "MemberExpression";
  const same =
    named &&
    sourceCode.getText(node) === sourceCode.getText(target) &&
    rootVariable(node, sourceCode) === rootVariable(target, sourceCode);
  return (
    same || childNodes(node, sourceCode).some((child) => readsTarget(child, target, sourceCode))
  );
}

/**
 * The ref an expression writes, `x` of `x.value = …`; none for any other expression, for an
 * element behind a template ref (`input.value.value = …`, a DOM write), and for a right side that
 * reads the ref itself (`count.value = count.value + 1` accumulates, which `computed` cannot).
 */
function refTarget(expression: Node, sourceCode: SourceCode): Node | undefined {
  if (expression.type !== "AssignmentExpression" || expression.operator !== "=") return undefined;
  const left = expression.left as Node;
  if (left.type !== "MemberExpression") return undefined;
  if (staticName(left.property, left.computed) !== "value") return undefined;
  const target = unwrapped(left.object as Node);
  if (
    target.type === "MemberExpression" &&
    staticName(target.property, target.computed) === "value"
  ) {
    return undefined;
  }
  return readsTarget(expression.right as Node, target, sourceCode) ? undefined : target;
}

/** Whether `outer`'s source range holds `inner`'s. */
function within(inner: { range?: Range | undefined }, outer: { range?: Range | undefined }) {
  const [start, end] = outer.range ?? [0, -1];
  const [from, to] = inner.range ?? [0, -1];
  return from >= start && to <= end;
}

/** Whether a `watch` callback reads its second parameter, the old value `computed` never sees. */
function readsOldValue(callback: Node, sourceCode: SourceCode): boolean {
  const old = "params" in callback ? callback.params[1] : undefined;
  if (old === undefined) return false;
  return sourceCode
    .getDeclaredVariables(callback)
    .some(
      (variable) =>
        variable.defs.some((def) => within(def.name, old)) &&
        variable.references.some((ref) => ref.isRead()),
    );
}

/** The callback when it may only derive: a synchronous function, for `watch` blind to old values. */
function derivingCallback(argument: Node | undefined, watcher: string, sourceCode: SourceCode) {
  const callback = argument === undefined ? argument : unwrapped(argument);
  if (callback?.type !== "ArrowFunctionExpression" && callback?.type !== "FunctionExpression") {
    return undefined;
  }
  if (callback.async || callback.generator) return undefined;
  if (watcher === "watch" && readsOldValue(callback, sourceCode)) return undefined;
  return callback;
}

/** The refs a callback body writes when it does nothing but write refs; none otherwise. */
function writtenRefs(body: Node, sourceCode: SourceCode): Node[] | undefined {
  if (body.type !== "BlockStatement") {
    const target = refTarget(body, sourceCode);
    return target === undefined ? undefined : [target];
  }
  const targets = body.body.flatMap((statement) => {
    const target =
      statement.type === "ExpressionStatement"
        ? refTarget(statement.expression as Node, sourceCode)
        : undefined;
    return target === undefined ? [] : [target];
  });
  return targets.length > 0 && targets.length === body.body.length ? targets : undefined;
}

/**
 * The first ref a watcher's callback writes when it only derives refs; none when it writes
 * anything else, or writes back into what `watch` watches (`watch(count, (v) => { count.value =
 * Math.min(v, 10); })` clamps its own source, which `computed` cannot).
 */
function onlyWrittenRef(
  call: Node & { type: "CallExpression" },
  watcher: string,
  sourceCode: SourceCode,
): Node | undefined {
  const argument = call.arguments[WATCHERS.get(watcher) ?? 0] as Node | undefined;
  const callback = derivingCallback(argument, watcher, sourceCode);
  const targets =
    callback === undefined ? undefined : writtenRefs(callback.body as Node, sourceCode);
  if (targets === undefined) return undefined;
  const source = watcher === "watch" ? (call.arguments[0] as Node | undefined) : undefined;
  const feedsBack =
    source !== undefined && targets.some((target) => readsTarget(source, target, sourceCode));
  return feedsBack ? undefined : targets[0];
}

/** `{ once: true }`: a watcher that runs once takes a snapshot, which `computed` does not. */
function runsOnce(options: Node | undefined): boolean {
  if (options?.type !== "ObjectExpression") return false;
  return options.properties.some(
    (property) =>
      property.type === "Property" &&
      staticName(property.key, property.computed) === "once" &&
      property.value.type === "Literal" &&
      property.value.value === true,
  );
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
        if (watcher === undefined || runsOnce(node.arguments[2] as Node | undefined)) return;
        const target = onlyWrittenRef(node, watcher, sourceCode);
        if (target === undefined) return;
        const name = refName(target, sourceCode);
        context.report({ node, messageId: "derived", data: { watcher, name } });
      },
    };
  },
};
