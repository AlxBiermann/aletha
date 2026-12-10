// Rule `no-derived-create-effect` (PRD G-7): a Solid effect whose function only calls signal
// setters copies derived state by hand, one flush behind its sources; `createMemo` or a plain
// function derives it. Scope analysis decides what comes from Solid: an import from `solid-js` (or
// `solid-js/store`), named, renamed or through a namespace. A local `createEffect`, one imported
// from another module and a setter that no Solid `createSignal` or `createStore` declares are never
// taken for Solid's.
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

/** An effect function and whether Solid tracks its reads (one phase) or hands it a value. */
interface Effect {
  fn: Node & { type: "ArrowFunctionExpression" | "FunctionExpression" };
  tracked: boolean;
}

const EFFECTS = new Set([
  "createEffect",
  "createRenderEffect",
  "createComputed",
  "createTrackedEffect",
]);
const STATE = new Set(["createSignal", "createStore"]);
const SOURCES = new Set(["solid-js", "solid-js/store"]);
const FUNCTIONS = new Set(["ArrowFunctionExpression", "FunctionExpression"]);
// TypeScript wrappers that leave the wrapped value as it is: `x as T`, `x!`, `x satisfies T`.
const TS_WRAPPERS = new Set(["TSAsExpression", "TSNonNullExpression", "TSSatisfiesExpression"]);

const messages = {
  derived:
    "`{{effect}}()` only sets `{{setter}}`. Fix: derive the value with `createMemo(() => …)` or " +
    "a plain function `() => …` (in Solid 2 a writable derived signal `createSignal(() => …)`); " +
    "keep effects for work outside Solid's state (the DOM, storage, logging).",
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

/** Whether `outer`'s source range holds `inner`'s. */
function within(inner: { range?: Range | undefined }, outer: { range?: Range | undefined }) {
  const [start, end] = outer.range ?? [0, -1];
  const [from, to] = inner.range ?? [0, -1];
  return from >= start && to <= end;
}

/** The variable `identifier` resolves to; none for a global nobody declares. */
function variableOf(identifier: Node, sourceCode: SourceCode): Scope.Variable | undefined {
  if (identifier.type !== "Identifier") return undefined;
  let scope: Scope.Scope | null = sourceCode.getScope(identifier);
  while (scope !== null && !scope.set.has(identifier.name)) scope = scope.upper;
  return scope?.set.get(identifier.name);
}

/** The Solid import that declares `variable`: the specifier, if it loads from Solid at run time. */
function solidSpecifier(variable: Scope.Variable | undefined) {
  const def = variable?.defs[0];
  if (def?.type !== "ImportBinding") return undefined;
  const declaration = def.parent as Node & { type: "ImportDeclaration" };
  const source = stringValue(declaration.source);
  if (source === undefined || !SOURCES.has(source) || isTypeOnly(declaration)) return undefined;
  return isTypeOnly(def.node) ? undefined : def.node;
}

/** The Solid export a callee calls: `createEffect`, `ce` imported as it, `Solid.createEffect`. */
function solidName(callee: Node, sourceCode: SourceCode): string | undefined {
  const inner = unwrapped(callee);
  if (inner.type === "Identifier") {
    const specifier = solidSpecifier(variableOf(inner, sourceCode));
    return specifier?.type === "ImportSpecifier" ? staticName(specifier.imported) : undefined;
  }
  if (inner.type !== "MemberExpression") return undefined;
  const specifier = solidSpecifier(variableOf(unwrapped(inner.object as Node), sourceCode));
  if (specifier?.type !== "ImportNamespaceSpecifier") return undefined;
  return staticName(inner.property, inner.computed);
}

/** Whether `init` calls Solid's `createSignal` or `createStore`, behind TypeScript's wrappers. */
function createsState(init: Node | null | undefined, sourceCode: SourceCode): boolean {
  const inner = init === null || init === undefined ? undefined : unwrapped(init);
  if (inner?.type !== "CallExpression") return false;
  return STATE.has(solidName(inner.callee as Node, sourceCode) ?? "");
}

/**
 * The array pattern `[getter, setter]` that declares `callee` as its second element, initialised
 * with Solid's `createSignal(…)` or `createStore(…)`; none for any other variable.
 */
function setterPattern(callee: Node, sourceCode: SourceCode) {
  const def = variableOf(unwrapped(callee), sourceCode)?.defs[0];
  if (def?.type !== "Variable") return undefined;
  const pattern = (def.name as Node).parent;
  if (pattern?.type !== "ArrayPattern" || pattern.elements[1] !== def.name) return undefined;
  if (def.node.id !== pattern) return undefined;
  return createsState(def.node.init as Node | null, sourceCode) ? pattern : undefined;
}

/** `{ <name>: true }` among an options object's properties. */
function flagged(options: Node | undefined, name: string): boolean {
  const inner = options === undefined ? undefined : unwrapped(options);
  if (inner?.type !== "ObjectExpression") return false;
  return inner.properties.some(
    (property) =>
      property.type === "Property" &&
      staticName(property.key, property.computed) === name &&
      property.value.type === "Literal" &&
      property.value.value === true,
  );
}

/** A synchronous function expression, behind TypeScript's wrappers; none for anything else. */
function asFunction(node: Node | undefined): Effect["fn"] | undefined {
  const inner = node === undefined ? undefined : unwrapped(node);
  if (inner?.type !== "ArrowFunctionExpression" && inner?.type !== "FunctionExpression") {
    return undefined;
  }
  return inner.async || inner.generator ? undefined : inner;
}

/** The value of the property `name` of an object literal, behind TypeScript's wrappers. */
function propertyOf(node: Node | undefined, name: string): Node | undefined {
  const inner = node === undefined ? undefined : unwrapped(node);
  if (inner?.type !== "ObjectExpression") return undefined;
  const property = inner.properties.find(
    (candidate) =>
      candidate.type === "Property" && staticName(candidate.key, candidate.computed) === name,
  );
  return property?.type === "Property" ? (property.value as Node) : undefined;
}

/** The handler of Solid 1's `on(deps, fn)`, untracked; none with `{ defer: true }`. */
function onHandler(on: Node & { type: "CallExpression" }): Effect | undefined {
  const handler = asFunction(on.arguments[1] as Node | undefined);
  if (handler === undefined || flagged(on.arguments[2] as Node | undefined, "defer")) {
    return undefined;
  }
  return { fn: handler, tracked: false };
}

/**
 * Solid 2's effect phase, untracked: the second argument as a function, or the `effect` of an
 * `EffectBundle`; `false` for a bundle with an `error` handler (it may do outside work) or without
 * an effect function; none when the second argument is neither (Solid 1).
 */
function phasedEffect(second: Node | undefined): Effect | false | undefined {
  const bundled = propertyOf(second, "effect");
  if (bundled === undefined) {
    const fn = asFunction(second);
    return fn === undefined ? undefined : { fn, tracked: false };
  }
  const fn = propertyOf(second, "error") === undefined ? asFunction(bundled) : undefined;
  return fn === undefined ? false : { fn, tracked: false };
}

/**
 * The function Solid runs as the effect: Solid 2's effect phase, Solid 1's `on(deps, fn)`, or the
 * only function argument, which Solid tracks.
 */
function effectOf(call: Node & { type: "CallExpression" }, sourceCode: SourceCode) {
  const [first, second] = call.arguments as Node[];
  const phased = phasedEffect(second);
  if (phased !== undefined) return phased === false ? undefined : phased;
  const inner = first === undefined ? undefined : unwrapped(first);
  if (inner?.type === "CallExpression" && solidName(inner.callee as Node, sourceCode) === "on") {
    return onHandler(inner);
  }
  const fn = asFunction(first);
  return fn === undefined ? undefined : { fn, tracked: true };
}

/** The expressions `node` evaluates in turn: `(a(), b())` and `void a()` are `a()` and `b()`. */
function parts(node: Node): Node[] {
  if (node.type === "SequenceExpression") return node.expressions.flatMap((e) => parts(e as Node));
  if (node.type === "UnaryExpression" && node.operator === "void") {
    return parts(node.argument as Node);
  }
  return [node];
}

/** The setter calls a body consists of; none when it holds anything else or nothing. */
function setterCalls(body: Node): (Node & { type: "CallExpression" })[] | undefined {
  const expressions = (
    body.type === "BlockStatement"
      ? body.body.map((statement) =>
          statement.type === "ExpressionStatement" ? (statement.expression as Node) : statement,
        )
      : [body]
  ).flatMap((expression) => parts(expression as Node));
  const calls = expressions.flatMap((expression) =>
    expression.type === "CallExpression" ? [expression] : [],
  );
  return calls.length > 0 && calls.length === expressions.length ? calls : undefined;
}

/** Whether `node` or a node inside it passes `test`, nested functions included. */
function contains(node: Node, sourceCode: SourceCode, test: (inner: Node) => boolean): boolean {
  if (test(node)) return true;
  const fields = node as unknown as Record<string, unknown>;
  return (sourceCode.visitorKeys[node.type] ?? [])
    .flatMap((key) => [fields[key]].flat())
    .some(
      (child) =>
        typeof child === "object" &&
        child !== null &&
        "type" in child &&
        contains(child as Node, sourceCode, test),
    );
}

/** The parameter variables of `fn`, the first parameter's apart from the rest. */
function parameters(fn: Effect["fn"], sourceCode: SourceCode) {
  const first: Scope.Variable[] = [];
  const rest: Scope.Variable[] = [];
  for (const variable of sourceCode.getDeclaredVariables(fn)) {
    const def = variable.defs.find(({ type }) => type === "Parameter");
    if (def === undefined) continue;
    const head = fn.params[0];
    (head !== undefined && within(def.name, head) ? first : rest).push(variable);
  }
  return { first, rest };
}

/**
 * Whether a setter call writes a derived value: it has arguments, none of them an updater function
 * (which reads the signal's own previous value); a tracked effect reads state in them (a call or a
 * member: `first()`, `props.name`), an untracked one the value Solid hands it.
 */
function derives(call: Node & { type: "CallExpression" }, effect: Effect, sourceCode: SourceCode) {
  const args = call.arguments as Node[];
  if (args.length === 0 || args.some((arg) => FUNCTIONS.has(unwrapped(arg).type))) return false;
  if (effect.tracked) {
    const reads = (node: Node) =>
      node.type === "CallExpression" || node.type === "MemberExpression";
    return args.some((arg) => contains(arg, sourceCode, reads));
  }
  return parameters(effect.fn, sourceCode).first.some((variable) =>
    variable.references.some((ref) => args.some((arg) => within(ref.identifier, arg))),
  );
}

/** Whether `identifier` sits in a type query, `typeof setX` in a type: no value is read there. */
function inTypeQuery(identifier: Node): boolean {
  let node: Node | null = identifier.parent;
  while (node !== null && (node.type as string) !== "TSTypeQuery") node = node.parent;
  return node !== null;
}

/** Whether the variable at `index` of an array pattern has a value read passing `test`. */
function elementRead(
  pattern: Node,
  index: number,
  test: (identifier: Node) => boolean,
  sourceCode: SourceCode,
): boolean {
  const element = pattern.type === "ArrayPattern" ? (pattern.elements[index] as Node | null) : null;
  const variable = element === null ? undefined : variableOf(element, sourceCode);
  return (
    variable?.references.some((ref) => {
      const identifier = ref.identifier as Node;
      return ref.isRead() && !inTypeQuery(identifier) && test(identifier);
    }) === true
  );
}

/**
 * Whether the effect does something `createMemo` cannot: reads a later parameter (the previous
 * value), calls Solid's `untrack` (a snapshot), reads the state it writes anywhere in the call
 * (`setCount(Math.min(count(), 10))` clamps its own source), or calls a setter that code outside
 * the call also uses (a draft of a prop that an input edits is writable state, not derived).
 */
function exempt(
  call: Node & { type: "CallExpression" },
  effect: Effect,
  patterns: Node[],
  sourceCode: SourceCode,
): boolean {
  const readsPrevious = parameters(effect.fn, sourceCode).rest.some((variable) =>
    variable.references.some((ref) => ref.isRead()),
  );
  const untracks = (node: Node) =>
    node.type === "CallExpression" && solidName(node.callee as Node, sourceCode) === "untrack";
  const inside = (identifier: Node) => within(identifier, call);
  const outside = (identifier: Node) => !within(identifier, call);
  const feedsBack = patterns.some((pattern) => elementRead(pattern, 0, inside, sourceCode));
  const shared = patterns.some((pattern) => elementRead(pattern, 1, outside, sourceCode));
  return readsPrevious || feedsBack || shared || contains(effect.fn, sourceCode, untracks);
}

/** The first setter an effect call only sets derived values with; none otherwise. */
function onlySetter(call: Node & { type: "CallExpression" }, sourceCode: SourceCode) {
  const effect = effectOf(call, sourceCode);
  const calls = effect === undefined ? undefined : setterCalls(effect.fn.body as Node);
  if (effect === undefined || calls === undefined) return undefined;
  const patterns = calls.map((setter) => setterPattern(setter.callee as Node, sourceCode));
  const allSet = patterns.every((pattern) => pattern !== undefined);
  if (!allSet || !calls.every((setter) => derives(setter, effect, sourceCode))) return undefined;
  if (exempt(call, effect, patterns, sourceCode)) return undefined;
  return sourceCode.getText(unwrapped(calls[0]?.callee as Node));
}

export const noDerivedCreateEffect: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow Solid effects that only set signals; derive them with `createMemo` or a function",
    },
    schema: [],
    messages,
  },
  create(context) {
    const { sourceCode } = context;
    return {
      CallExpression(node) {
        const effect = solidName(node.callee as Node, sourceCode);
        if (effect === undefined || !EFFECTS.has(effect)) return;
        const setter = onlySetter(node, sourceCode);
        if (setter === undefined) return;
        context.report({ node, messageId: "derived", data: { effect, setter } });
      },
    };
  },
};
