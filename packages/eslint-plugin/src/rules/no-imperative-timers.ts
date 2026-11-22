// Rule `no-imperative-timers` (PRD G-1): a timer waits for a guessed duration instead of the
// signal that the awaited work is done. Scope analysis decides what is the global timer, so a
// local binding of the same name is never reported.
import type { Rule, Scope } from "eslint";

type Node = Rule.Node;
type Reference = Scope.Reference;

/** The fields of a key, literal or template node this rule reads; any ESTree node fits. */
interface Key {
  type: string;
  name?: unknown;
  value?: unknown;
  expressions?: readonly unknown[];
  quasis?: readonly { value: { cooked?: string | null | undefined } }[];
}

const TIMERS = new Set(["setTimeout", "setInterval", "setImmediate"]);
const GLOBAL_OBJECTS = ["globalThis", "global", "window"];
const TIMER_MODULES = new Set(["timers", "node:timers", "timers/promises", "node:timers/promises"]);
// A parent that puts an identifier in a type, or `typeof`, `delete`: no run-time wait.
const TYPE_POSITIONS = new Set(["TSTypeQuery", "TSQualifiedName"]);
const INERT_OPERATORS = new Set(["typeof", "delete"]);

const messages = {
  imperativeTimer:
    "`{{name}}` waits for a guessed duration. Fix: wait on the event, promise or callback that " +
    "signals completion; for a deadline, pass `AbortSignal.timeout(ms)` to the call that waits.",
};

/** A finding: the node to report and the name the message shows. */
interface Finding {
  node: Node;
  name: string;
}

/** ESLint sets `parent` on every node before rules run; scope references carry plain nodes. */
function asNode(node: { type: string }): Node {
  return node as Node;
}

/** Every read of `name` that resolves to the global: unresolved, or a configured global. */
function globalReferences(globalScope: Scope.Scope, name: string): Reference[] {
  const variable = globalScope.set.get(name);
  const configured = variable?.defs.length === 0 ? variable.references : [];
  const unresolved = globalScope.through.filter((ref) => ref.identifier.name === name);
  return [...new Set([...unresolved, ...configured])];
}

/** The value of a string literal or of a template literal without `${}`. */
function stringValue(node: Key): string | undefined {
  if (node.type === "Literal") return typeof node.value === "string" ? node.value : undefined;
  if (node.type !== "TemplateLiteral" || node.expressions?.length !== 0) return undefined;
  return node.quasis?.[0]?.value.cooked ?? undefined;
}

/** The name in `object.name`, `object["name"]`, `{ name }`, `{ "name": x }`, `import { name }`. */
function staticName(key: Key, computed = false): string | undefined {
  if (computed || key.type !== "Identifier") return stringValue(key);
  return typeof key.name === "string" ? key.name : undefined;
}

/** A use that cannot wait: in a type, `typeof x`, `delete x.y`, or the target of an assignment. */
function isInert(node: Node): boolean {
  const parent = node.parent;
  if (parent === null) return false;
  if (TYPE_POSITIONS.has(parent.type)) return true;
  if (parent.type === "UnaryExpression") return INERT_OPERATORS.has(parent.operator);
  return parent.type === "AssignmentExpression" && parent.left === node;
}

/** A bare `setTimeout` read: a call, an argument, an alias. */
function bareTimer(ref: Reference): Finding | undefined {
  const node = asNode(ref.identifier);
  if (!ref.isRead() || isInert(node)) return undefined;
  return { node, name: ref.identifier.name };
}

/** The pattern `object` is destructured into: `const {…} = o`, `({…} = o)`, `({…} = o) => …`. */
function destructuringTarget(object: Node) {
  const parent = object.parent;
  if (parent?.type === "VariableDeclarator" && parent.init === object) return parent.id;
  const assigned = parent?.type === "AssignmentExpression" || parent?.type === "AssignmentPattern";
  return assigned && parent.right === object ? parent.left : undefined;
}

/** `{ setTimeout }` and `{ "setInterval": wait }` in the pattern a global object is taken into. */
function destructuredTimers(object: Node, objectName: string): Finding[] {
  const target = destructuringTarget(object);
  if (target?.type !== "ObjectPattern") return [];
  return target.properties.flatMap((property) => {
    const name =
      property.type === "Property" ? staticName(property.key, property.computed) : undefined;
    if (name === undefined || !TIMERS.has(name)) return [];
    return [{ node: asNode(property), name: `${objectName}.${name}` }];
  });
}

/** `globalThis.setTimeout`, `window["setInterval"]`, or `const { setTimeout } = global`. */
function memberTimers(ref: Reference): Finding[] {
  const object = asNode(ref.identifier);
  const parent = object.parent;
  if (parent?.type !== "MemberExpression" || parent.object !== object) {
    return destructuredTimers(object, ref.identifier.name);
  }
  const name = staticName(parent.property, parent.computed);
  if (name === undefined || !TIMERS.has(name) || isInert(parent)) return [];
  return [{ node: parent, name: `${ref.identifier.name}.${name}` }];
}

/** The timer module a source literal names, if any. */
function timerModule(source: Key | null | undefined): string | undefined {
  const module = source ? stringValue(source) : undefined;
  return module !== undefined && TIMER_MODULES.has(module) ? module : undefined;
}

/** `require("node:timers")` through the global `require`. */
function requiredTimers(ref: Reference): Finding | undefined {
  const callee = asNode(ref.identifier);
  const call = callee.parent;
  if (call?.type !== "CallExpression" || call.callee !== callee) return undefined;
  const module = timerModule(call.arguments[0]);
  return module === undefined ? undefined : { node: call, name: module };
}

/** Every finding that comes from a reference to a global name. */
function globalFindings(globalScope: Scope.Scope): Finding[] {
  const bare = [...TIMERS].flatMap((name) => globalReferences(globalScope, name).map(bareTimer));
  const members = GLOBAL_OBJECTS.flatMap((name) =>
    globalReferences(globalScope, name).flatMap(memberTimers),
  );
  const required = globalReferences(globalScope, "require").map(requiredTimers);
  return [...bare, ...members, ...required].filter((finding) => finding !== undefined);
}

/** `import type …`, `export type …` and `import { type x }` have no run-time effect. */
function isTypeOnly(node: object): boolean {
  return (
    ("importKind" in node && node.importKind === "type") ||
    ("exportKind" in node && node.exportKind === "type")
  );
}

/**
 * What a named import or re-export takes from a timer module: a timer by its name, `default` as
 * the module, `promises` of `timers` as `timers/promises`; nothing else.
 */
function takenName(module: string, key: Key): string | undefined {
  const name = staticName(key);
  if (name === "default") return module;
  if (name === "promises" && !module.endsWith("/promises")) return `${module}/promises`;
  return name !== undefined && TIMERS.has(name) ? name : undefined;
}

/** The part of TypeScript's `import timers = require("node:timers")` this rule reads. */
interface ImportEquals {
  moduleReference: { type: string; expression?: Key };
}

export const noImperativeTimers: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow timers (`setTimeout`, `setInterval`, `setImmediate`) that wait for a guessed duration",
    },
    schema: [],
    messages,
  },
  create(context) {
    const report = ({ node, name }: Finding) => {
      context.report({ node, messageId: "imperativeTimer", data: { name } });
    };
    return {
      ImportDeclaration(node) {
        const module = timerModule(node.source);
        if (module === undefined || isTypeOnly(node)) return;
        for (const specifier of node.specifiers) {
          const name =
            specifier.type === "ImportSpecifier" ? takenName(module, specifier.imported) : module;
          if (name !== undefined && !isTypeOnly(specifier)) {
            report({ node: asNode(specifier), name });
          }
        }
      },
      ExportNamedDeclaration(node) {
        const module = timerModule(node.source);
        if (module === undefined || isTypeOnly(node)) return;
        for (const specifier of node.specifiers) {
          const name = takenName(module, specifier.local);
          if (name !== undefined && !isTypeOnly(specifier)) {
            report({ node: asNode(specifier), name });
          }
        }
      },
      ExportAllDeclaration(node) {
        const module = timerModule(node.source);
        if (module !== undefined && !isTypeOnly(node)) report({ node, name: module });
      },
      ImportExpression(node) {
        const module = timerModule(node.source);
        if (module !== undefined) report({ node, name: module });
      },
      TSImportEqualsDeclaration(node: Node) {
        const { moduleReference } = node as unknown as ImportEquals;
        if (moduleReference.type !== "TSExternalModuleReference" || isTypeOnly(node)) return;
        const module = timerModule(moduleReference.expression);
        if (module !== undefined) report({ node: asNode(node), name: module });
      },
      "Program:exit"() {
        const globalScope = context.sourceCode.scopeManager.globalScope;
        if (globalScope !== null) globalFindings(globalScope).forEach(report);
      },
    };
  },
};
