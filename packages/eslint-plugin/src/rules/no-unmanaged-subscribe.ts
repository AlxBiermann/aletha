// Rule `no-unmanaged-subscribe` (PRD G-7): a `subscribe` in the code that sets an Angular component
// or directive up, or that runs on every change-detection pass, outlives it, since nothing ends the
// subscription when the component is destroyed. Scope analysis decides what comes from Angular, so
// a local `Component` decorator or a `takeUntilDestroyed` from another module is never taken for
// Angular's.
import type { Rule, SourceCode } from "eslint";

type Node = Rule.Node;

/** The fields of a key, literal or template node this rule reads; any ESTree node fits. */
interface Key {
  type: string;
  name?: unknown;
  value?: unknown;
  expressions?: readonly unknown[];
  quasis?: readonly { value: { cooked?: string | null | undefined } }[];
}

/** A class with the decorators `typescript-eslint`'s parser puts on it. */
interface Decorated {
  decorators?: readonly { expression: { callee?: object } }[];
}

/** A class field: a `PropertyDefinition` or a decorators-proposal `accessor`. */
interface Field {
  static: boolean;
  value?: unknown;
}

/** The identifiers that read Angular's decorators and its `takeUntilDestroyed`. */
interface Imported {
  decorators: Set<object>;
  teardown: Set<object>;
}

/**
 * Where setup code runs: `injection` directly in the constructor or a field initializer, where
 * Angular's injection context lets `takeUntilDestroyed()` find its `DestroyRef`; `hook` in a
 * lifecycle hook or in a function nested in setup code, which runs outside that context.
 */
type SetupKind = "injection" | "hook";

/** The class around setup code and the kind of setup code it is. */
interface Setup {
  owner: Node;
  kind: SetupKind;
}

const CORE = "@angular/core";
const INTEROP = "@angular/core/rxjs-interop";
const DECORATORS = new Set(["Component", "Directive"]);
const TEARDOWN = new Set(["takeUntilDestroyed"]);
const SETUP_METHODS = new Set([
  "ngOnInit",
  "ngOnChanges",
  "ngDoCheck",
  "ngAfterContentInit",
  "ngAfterContentChecked",
  "ngAfterViewInit",
  "ngAfterViewChecked",
]);
const FIELDS = new Set(["PropertyDefinition", "AccessorProperty"]);
// A field holding a function is an event handler; its body runs when it is called, not at setup.
const FUNCTIONS = new Set(["ArrowFunctionExpression", "FunctionExpression"]);
// A function boundary: code inside runs when the function is called, outside the setup's context.
const BOUNDARIES = new Set([...FUNCTIONS, "FunctionDeclaration"]);
// TypeScript wrappers that leave the wrapped value as it is: `x as T`, `x!`, `x satisfies T`.
const TS_WRAPPERS = new Set(["TSAsExpression", "TSNonNullExpression", "TSSatisfiesExpression"]);

const messages = {
  unmanaged:
    "`{{name}}.subscribe()` keeps running after the component is destroyed. Fix: bind the " +
    "observable in the template with the `async` pipe, turn it into a signal with `toSignal()`, " +
    "or end it with `.pipe(takeUntilDestroyed(this.destroyRef))` right before `subscribe`.",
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

/** The names an import from `source` may bring in, and the set their reads go into. */
function wanted(source: string | undefined, found: Imported) {
  if (source === CORE) return { names: DECORATORS, reads: found.decorators };
  if (source === INTEROP) return { names: TEARDOWN, reads: found.teardown };
  return undefined;
}

/** Every identifier that reads one of the wanted names of an import declaration. */
function collectReads(
  sourceCode: SourceCode,
  declaration: Rule.Node & { type: "ImportDeclaration" },
  found: Imported,
): void {
  const target = wanted(stringValue(declaration.source), found);
  if (target === undefined || isTypeOnly(declaration)) return;
  for (const specifier of declaration.specifiers) {
    if (specifier.type !== "ImportSpecifier" || isTypeOnly(specifier)) continue;
    const name = staticName(specifier.imported);
    if (name === undefined || !target.names.has(name)) continue;
    for (const variable of sourceCode.getDeclaredVariables(specifier)) {
      variable.references.forEach((ref) => target.reads.add(ref.identifier));
    }
  }
}

/** The reads of Angular's decorators and `takeUntilDestroyed` in a module's statements. */
function importedReads(sourceCode: SourceCode, statements: readonly { type: string }[]): Imported {
  const found: Imported = { decorators: new Set(), teardown: new Set() };
  for (const statement of statements) {
    if (statement.type !== "ImportDeclaration") continue;
    collectReads(sourceCode, statement as Node & { type: "ImportDeclaration" }, found);
  }
  return found;
}

/** `node` without the TypeScript wrappers around it: `(x as T)` is `x`. */
function unwrapped(node: Node): Node {
  let inner = node;
  while (TS_WRAPPERS.has(inner.type) && "expression" in inner) inner = inner.expression as Node;
  return inner;
}

/** The receiver of `<receiver>.subscribe(…)` or `<receiver>["subscribe"](…)`. */
function subscribeReceiver(call: Node & { type: "CallExpression" }): Node | undefined {
  const callee = call.callee;
  if (callee.type !== "MemberExpression") return undefined;
  if (staticName(callee.property, callee.computed) !== "subscribe") return undefined;
  return unwrapped(callee.object as Node);
}

/**
 * `<source>.pipe(…, takeUntilDestroyed(…))` with Angular's `takeUntilDestroyed` last. Without an
 * argument it ends the subscription only in an injection context; in a hook Angular throws NG0203.
 */
function isTornDown(receiver: Node, teardown: Set<object>, kind: SetupKind): boolean {
  if (receiver.type !== "CallExpression" || receiver.callee.type !== "MemberExpression") {
    return false;
  }
  if (staticName(receiver.callee.property, receiver.callee.computed) !== "pipe") return false;
  const last = receiver.arguments.at(-1);
  if (last?.type !== "CallExpression" || !teardown.has(last.callee)) return false;
  return last.arguments.length > 0 || kind === "injection";
}

/** A field initializer runs at setup unless it is static or holds an event handler function. */
function fieldKind(field: Field, via: Node): SetupKind | undefined {
  const runs = !field.static && field.value === via && !FUNCTIONS.has(unwrapped(via).type);
  return runs ? "injection" : undefined;
}

/** The kind of setup code a class member runs, with `via` its child on the way; none if none. */
function setupKind(member: Node, via: Node): SetupKind | undefined {
  if (FIELDS.has(member.type)) return fieldKind(member as unknown as Field, via);
  if (member.type !== "MethodDefinition" || member.static || member.value !== via) return undefined;
  if (member.kind === "constructor") return "injection";
  const name = staticName(member.key, member.computed);
  const hook = member.kind === "method" && name !== undefined && SETUP_METHODS.has(name);
  return hook ? "hook" : undefined;
}

/**
 * The nearest class member around `node`, its child `via` on the way, and whether a function lies
 * between `node` and `via`: such code runs later, outside Angular's injection context.
 */
function enclosingMember(node: Node) {
  let via = node;
  let nested = false;
  let member: Node | null = node.parent;
  while (member !== null && member.parent?.type !== "ClassBody") {
    nested ||= BOUNDARIES.has(via.type);
    via = member;
    member = member.parent;
  }
  return member === null ? undefined : { member, via, nested };
}

/** The setup code that holds `node`: the nearest class member around it, if a setup one. */
function setupOf(node: Node): Setup | undefined {
  const found = enclosingMember(node);
  if (found === undefined) return undefined;
  const kind = setupKind(found.member, found.via);
  const owner = found.member.parent?.parent ?? undefined;
  if (kind === undefined || owner === undefined) return undefined;
  return { owner, kind: found.nested ? "hook" : kind };
}

/** Whether a class carries `@Component(…)` or `@Directive(…)` from `@angular/core`. */
function isAngularClass(node: object, decorators: Set<object>): boolean {
  const list = (node as Decorated).decorators ?? [];
  return list.some(({ expression }) => decorators.has(expression.callee ?? expression));
}

/** A member's last name: `this.route.params` is `params`, `this.#items` is `#items`. */
function memberName(node: Node & { type: "MemberExpression" }, sourceCode: SourceCode): string {
  const { property } = node;
  if (property.type === "PrivateIdentifier") return `#${property.name}`;
  return staticName(property, node.computed) ?? sourceCode.getText(node);
}

/** The receiver as the message shows it: its last member, `get(…)` for a call. */
function shortName(receiver: Node, sourceCode: SourceCode): string {
  if (receiver.type === "Identifier") return receiver.name;
  if (receiver.type === "MemberExpression") return memberName(receiver, sourceCode);
  if (receiver.type === "CallExpression") {
    return `${shortName(receiver.callee as Node, sourceCode)}(…)`;
  }
  return sourceCode.getText(receiver);
}

export const noUnmanagedSubscribe: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow `subscribe` in the setup code of an Angular component or directive unless `takeUntilDestroyed` ends it",
    },
    schema: [],
    messages,
  },
  create(context) {
    const { sourceCode } = context;
    let imported: Imported = { decorators: new Set(), teardown: new Set() };
    return {
      Program(node) {
        imported = importedReads(sourceCode, node.body);
      },
      CallExpression(node) {
        if (imported.decorators.size === 0) return;
        const receiver = subscribeReceiver(node);
        if (receiver === undefined) return;
        const setup = setupOf(node);
        if (setup === undefined || !isAngularClass(setup.owner, imported.decorators)) return;
        if (isTornDown(receiver, imported.teardown, setup.kind)) return;
        const name = shortName(receiver, sourceCode);
        context.report({ node, messageId: "unmanaged", data: { name } });
      },
    };
  },
};
