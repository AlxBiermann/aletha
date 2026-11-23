// Rule `no-use-effect` (PRD G-1): an effect syncs a component with the outside world after render,
// which outside the framework layer is a value to compute during render or work for an event
// handler. Scope analysis decides what comes from `react`, so a local binding of the same name or
// an import from another module is never reported. The framework layer is the consumer's config
// entry that turns the rule off for its files, not a rule option.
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

const HOOKS = new Set(["useEffect", "useLayoutEffect", "useInsertionEffect"]);
const REACT = "react";
// A parent that puts an identifier in a type, or `typeof`, `delete`: no effect runs.
const TYPE_POSITIONS = new Set(["TSTypeQuery", "TSQualifiedName"]);
const INERT_OPERATORS = new Set(["typeof", "delete"]);
// TypeScript wrappers that leave the wrapped value as it is: `React as X`, `React!`, `satisfies`.
const TS_WRAPPERS = new Set(["TSAsExpression", "TSNonNullExpression", "TSSatisfiesExpression"]);

const messages = {
  effect:
    "`{{name}}` syncs a component with the outside world after render. Fix: compute the value " +
    "during render, do the work in the event handler that causes it, or call a hook of the " +
    "framework layer (for example `useSyncExternalStore` for a subscription, the router's loader " +
    "for data); only files your ESLint config exempts from `trellis/no-use-effect` call effects.",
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

/** Whether a source literal names the module `react`. */
function isReact(source: Key | null | undefined): boolean {
  return source ? stringValue(source) === REACT : false;
}

/** `import type …`, `export type …` and `import { type x }` have no run-time effect. */
function isTypeOnly(node: object): boolean {
  return (
    ("importKind" in node && node.importKind === "type") ||
    ("exportKind" in node && node.exportKind === "type")
  );
}

/**
 * A use that runs no effect: in a type, `typeof x`, `delete x.y`, the target of an assignment, or
 * a type-only export (`export type { x }`, `export { type x }`).
 */
function isInert(node: Node): boolean {
  const parent = node.parent;
  if (parent === null) return false;
  if (TYPE_POSITIONS.has(parent.type)) return true;
  if (parent.type === "UnaryExpression") return INERT_OPERATORS.has(parent.operator);
  if (parent.type === "ExportSpecifier") return isTypeOnly(parent) || isTypeOnly(parent.parent);
  return parent.type === "AssignmentExpression" && parent.left === node;
}

/** `node` with the TypeScript wrappers around it: `(React as typeof React)`, `React!`. */
function unwrapped(node: Node): Node {
  let outer = node;
  while (outer.parent !== null && TS_WRAPPERS.has(outer.parent.type)) outer = outer.parent;
  return outer;
}

/** Every read of a hook imported by name: a call, an argument, an alias, a local export. */
function hookReads(references: Reference[], hook: string): Finding[] {
  return references.flatMap((ref) => {
    const node = asNode(ref.identifier);
    return ref.isRead() && !isInert(node) ? [{ node, name: hook }] : [];
  });
}

/** The pattern `object` is destructured into: `const {…} = o`, `({…} = o)`, `({…} = o) => …`. */
function destructuringTarget(object: Node) {
  const parent = object.parent;
  if (parent?.type === "VariableDeclarator" && parent.init === object) return parent.id;
  const assigned = parent?.type === "AssignmentExpression" || parent?.type === "AssignmentPattern";
  return assigned && parent.right === object ? parent.left : undefined;
}

/** `{ useEffect }` and `{ "useLayoutEffect": run }` in the pattern the module object is taken into. */
function destructuredHooks(object: Node, objectName: string): Finding[] {
  const target = destructuringTarget(object);
  if (target?.type !== "ObjectPattern") return [];
  return target.properties.flatMap((property) => {
    const name =
      property.type === "Property" ? staticName(property.key, property.computed) : undefined;
    if (name === undefined || !HOOKS.has(name)) return [];
    return [{ node: asNode(property), name: `${objectName}.${name}` }];
  });
}

/**
 * A use of the module object other than a member: a local export of it (`export default React`,
 * `export { React }`) hands every hook on and is reported as `react`; a destructuring yields the
 * hooks it takes.
 */
function moduleUses(object: Node, objectName: string): Finding[] {
  const parent = object.parent;
  if (parent?.type === "ExportDefaultDeclaration" || parent?.type === "ExportSpecifier") {
    return [{ node: object, name: REACT }];
  }
  return destructuredHooks(object, objectName);
}

/** `React.useEffect`, `React["useLayoutEffect"]`, `{ useEffect } = React`, `export { React }`. */
function memberHooks(ref: Reference): Finding[] {
  const object = unwrapped(asNode(ref.identifier));
  if (!ref.isRead() || isInert(object)) return [];
  const parent = object.parent;
  if (parent?.type !== "MemberExpression" || parent.object !== object) {
    return moduleUses(object, ref.identifier.name);
  }
  const name = staticName(parent.property, parent.computed);
  if (name === undefined || !HOOKS.has(name) || isInert(parent)) return [];
  return [{ node: parent, name: `${ref.identifier.name}.${name}` }];
}

/** The parts of an import specifier this rule reads; ESTree's three specifier types fit. */
interface Specifier {
  type: string;
  imported?: Key;
}

/**
 * The findings of one specifier of an import from `react`: the reads of a hook imported by name,
 * and the hooks taken from the module object (default, namespace or `{ default as x }`).
 */
function specifierFindings(specifier: Specifier, variable: Scope.Variable): Finding[] {
  const imported = specifier.imported ? staticName(specifier.imported) : "default";
  if (specifier.type === "ImportNamespaceSpecifier" || imported === "default") {
    return variable.references.flatMap(memberHooks);
  }
  return imported !== undefined && HOOKS.has(imported)
    ? hookReads(variable.references, imported)
    : [];
}

/** What a re-export from `react` hands on: a hook by its name, or the whole module as `react`. */
function reExported(local: Key): string | undefined {
  const name = staticName(local);
  if (name === "default") return REACT;
  return name !== undefined && HOOKS.has(name) ? name : undefined;
}

export const noUseEffect: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow `useEffect`, `useLayoutEffect` and `useInsertionEffect` from `react` outside the files a config exempts",
    },
    schema: [],
    messages,
  },
  create(context) {
    const report = ({ node, name }: Finding) => {
      context.report({ node, messageId: "effect", data: { name } });
    };
    return {
      ImportDeclaration(node) {
        if (!isReact(node.source) || isTypeOnly(node)) return;
        for (const specifier of node.specifiers) {
          if (isTypeOnly(specifier)) continue;
          for (const variable of context.sourceCode.getDeclaredVariables(specifier)) {
            specifierFindings(specifier, variable).forEach(report);
          }
        }
      },
      ExportNamedDeclaration(node) {
        if (!isReact(node.source) || isTypeOnly(node)) return;
        for (const specifier of node.specifiers) {
          const name = reExported(specifier.local);
          if (name !== undefined && !isTypeOnly(specifier)) {
            report({ node: asNode(specifier), name });
          }
        }
      },
      ExportAllDeclaration(node) {
        if (isReact(node.source) && !isTypeOnly(node)) report({ node, name: REACT });
      },
    };
  },
};
