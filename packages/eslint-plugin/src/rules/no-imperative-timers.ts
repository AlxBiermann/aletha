// Rule `no-imperative-timers` (PRD G-1): a timer waits for a guessed duration instead of the
// signal that the awaited work is done. Scope analysis decides what is the global timer, so a
// local binding of the same name is never reported.
import type { Rule, Scope } from "eslint";

type Node = Rule.Node;
type Reference = Scope.Reference;

const TIMERS = new Set(["setTimeout", "setInterval", "setImmediate"]);
const GLOBAL_OBJECTS = ["globalThis", "global", "window"];
const TIMER_MODULES = new Set(["timers", "node:timers", "timers/promises", "node:timers/promises"]);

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

/** The string value of a literal node, if it is one. */
function stringValue(node: { type: string; value?: unknown }): string | undefined {
  return node.type === "Literal" && typeof node.value === "string" ? node.value : undefined;
}

/** The name in `object.name`, `object["name"]`, `{ name }`, `{ "name": x }`, `import { name }`. */
function staticName(
  key: { type: string; name?: unknown; value?: unknown },
  computed = false,
): string | undefined {
  if (computed || key.type !== "Identifier") return stringValue(key);
  return typeof key.name === "string" ? key.name : undefined;
}

/** A use that cannot wait: `typeof x`, a type query, or the target of an assignment. */
function isInert(node: Node): boolean {
  const parent = node.parent;
  if (parent === null) return false;
  if (parent.type === "UnaryExpression") return parent.operator === "typeof";
  if (parent.type === "AssignmentExpression") return parent.left === node;
  return (parent.type as string) === "TSTypeQuery";
}

/** A bare `setTimeout` read: a call, an argument, an alias. */
function bareTimer(ref: Reference): Finding | undefined {
  const node = asNode(ref.identifier);
  if (!ref.isRead() || isInert(node)) return undefined;
  return { node, name: ref.identifier.name };
}

/** `globalThis.setTimeout`, `window["setInterval"]`, or `const { setTimeout } = global`. */
function memberTimers(ref: Reference): Finding[] {
  const object = asNode(ref.identifier);
  const parent = object.parent;
  if (parent?.type === "MemberExpression" && parent.object === object) {
    const name = staticName(parent.property, parent.computed);
    if (name === undefined || !TIMERS.has(name) || isInert(parent)) return [];
    return [{ node: parent, name: `${ref.identifier.name}.${name}` }];
  }
  if (parent?.type !== "VariableDeclarator" || parent.id.type !== "ObjectPattern") return [];
  return parent.id.properties.flatMap((property) => {
    const name =
      property.type === "Property" ? staticName(property.key, property.computed) : undefined;
    if (name === undefined || !TIMERS.has(name)) return [];
    return [{ node: asNode(property), name: `${ref.identifier.name}.${name}` }];
  });
}

/** `require("node:timers")` through the global `require`. */
function requiredTimers(ref: Reference): Finding | undefined {
  const callee = asNode(ref.identifier);
  const call = callee.parent;
  if (call?.type !== "CallExpression" || call.callee !== callee) return undefined;
  const [first] = call.arguments;
  const module = first === undefined ? undefined : stringValue(first);
  if (module === undefined || !TIMER_MODULES.has(module)) return undefined;
  return { node: call, name: module };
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

/** `import type …` and `export type …` have no run-time effect. */
function isTypeOnly(node: object): boolean {
  return (
    ("importKind" in node && node.importKind === "type") ||
    ("exportKind" in node && node.exportKind === "type")
  );
}

/** The timer module a source literal names, if any. */
function timerModule(source: { type: string; value?: unknown } | null): string | undefined {
  const module = source === null ? undefined : stringValue(source);
  return module !== undefined && TIMER_MODULES.has(module) ? module : undefined;
}

/** The timer an import or re-export specifier names (`setTimeout`, `"setTimeout"`), if any. */
function timerName(key: { type: string; name?: unknown; value?: unknown }): string | undefined {
  const name = staticName(key);
  return name !== undefined && TIMERS.has(name) ? name : undefined;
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
            specifier.type === "ImportSpecifier" ? timerName(specifier.imported) : module;
          if (name !== undefined && !isTypeOnly(specifier))
            report({ node: asNode(specifier), name });
        }
      },
      ExportNamedDeclaration(node) {
        if (timerModule(node.source ?? null) === undefined || isTypeOnly(node)) return;
        for (const specifier of node.specifiers) {
          const name = timerName(specifier.local);
          if (name !== undefined && !isTypeOnly(specifier))
            report({ node: asNode(specifier), name });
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
      "Program:exit"() {
        const globalScope = context.sourceCode.scopeManager.globalScope;
        if (globalScope !== null) globalFindings(globalScope).forEach(report);
      },
    };
  },
};
