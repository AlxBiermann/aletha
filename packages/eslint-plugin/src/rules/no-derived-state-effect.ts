// Rule `no-derived-state-effect` (PRD G-7): derive state instead of copying it on each change.
import type { Rule, SourceCode } from "eslint";

type Node = Rule.Node;
type Statement = (Node & { type: "BlockStatement" })["body"][number];

/** TypeScript's parser adds decorators to classes. */
interface Decorated {
  decorators?: readonly { expression: { callee?: object } }[];
}

const messages = {
  effect:
    "`effect()` only writes derived state into `{{name}}`. Fix: derive it with " +
    "`computed(() => …)`, or with `linkedSignal()` when it must stay writable; keep `effect()` " +
    "for work outside Angular's state (DOM, storage, logging).",
  onChanges:
    "`ngOnChanges` only copies inputs into `{{name}}`. Fix: declare the inputs with `input()` " +
    "and derive `{{name}}` with `computed(() => …)`.",
};

/** Only statically named properties count: `x.set` and `x["set"]`, not `x[set]`. */
function staticName(key: Node, computed = false): string | undefined {
  if (!computed && key.type === "Identifier") return key.name;
  if (key.type === "Literal" && typeof key.value === "string") return key.value;
  if (key.type === "TemplateLiteral" && key.expressions.length === 0) {
    return key.quasis[0]?.value.cooked ?? undefined;
  }
  return undefined;
}

function isTypeOnly(node: object): boolean {
  return "importKind" in node && node.importKind === "type";
}

function importName(specifier: Node): string | undefined {
  if (specifier.type === "ImportNamespaceSpecifier") return "*";
  if (specifier.type !== "ImportSpecifier") return undefined;
  const name = staticName(specifier.imported as Node);
  return name === "effect" || name === "Component" || name === "Directive" ? name : undefined;
}

/** Resolve aliases and shadowing by recording reads of the actual import binding. */
function angularReads(sourceCode: SourceCode, statements: readonly { type: string }[]) {
  const reads = new Map<object, string>();
  for (const statement of statements) {
    if (statement.type !== "ImportDeclaration" || isTypeOnly(statement)) continue;
    const declaration = statement as Node & { type: "ImportDeclaration" };
    if (declaration.source.value !== "@angular/core") continue;
    for (const specifier of declaration.specifiers) {
      if (isTypeOnly(specifier)) continue;
      const name = importName(specifier as Node);
      if (name === undefined) continue;
      for (const variable of sourceCode.getDeclaredVariables(specifier)) {
        variable.references.forEach((ref) => reads.set(ref.identifier, name));
      }
    }
  }
  return reads;
}

function angularName(node: Node, reads: Map<object, string>): string | undefined {
  if (node.type === "MemberExpression" && reads.get(node.object) === "*") {
    return staticName(node.property as Node, node.computed);
  }
  return reads.get(node);
}

function isAngularClass(owner: Decorated, reads: Map<object, string>): boolean {
  return (owner.decorators ?? []).some(({ expression }) => {
    const name = angularName((expression.callee ?? expression) as Node, reads);
    return name === "Component" || name === "Directive";
  });
}

/** Keep the first target only if every statement writes, and never report an empty block. */
function onlyWrites(statements: Statement[], write: (statement: Statement) => Node | undefined) {
  let first: Node | undefined;
  for (const statement of statements) {
    const target = write(statement);
    if (target === undefined) return undefined;
    first ??= target;
  }
  return first;
}

function signalTarget(expression: Node): Node | undefined {
  if (expression.type !== "CallExpression" || expression.callee.type !== "MemberExpression") {
    return undefined;
  }
  const { property, computed, object } = expression.callee;
  const name = staticName(property as Node, computed);
  return name === "set" || name === "update" ? (object as Node) : undefined;
}

function effectTarget(callback: Node | undefined): Node | undefined {
  if (callback?.type !== "ArrowFunctionExpression" && callback?.type !== "FunctionExpression") {
    return undefined;
  }
  const { body } = callback;
  if (body.type !== "BlockStatement") return signalTarget(body as Node);
  return onlyWrites(body.body, (statement) =>
    statement.type === "ExpressionStatement"
      ? signalTarget(statement.expression as Node)
      : undefined,
  );
}

function branchTarget(branch: Statement): Node | undefined {
  return branch.type === "BlockStatement"
    ? onlyWrites(branch.body, fieldTarget)
    : fieldTarget(branch);
}

function fieldTarget(statement: Statement): Node | undefined {
  if (statement.type === "IfStatement") {
    const first = branchTarget(statement.consequent);
    if (statement.alternate && branchTarget(statement.alternate) === undefined) return undefined;
    return first;
  }
  return statement.type === "ExpressionStatement"
    ? assignedField(statement.expression as Node)
    : undefined;
}

function assignedField(expression: Node): Node | undefined {
  if (expression.type !== "AssignmentExpression" || expression.operator !== "=") return undefined;
  const { left } = expression;
  if (left.type !== "MemberExpression" || left.object.type !== "ThisExpression") return undefined;
  if (left.computed && staticName(left.property as Node, true) === undefined) return undefined;
  return left as Node;
}

function targetName(target: Node, sourceCode: SourceCode): string {
  if (target.type === "MemberExpression") {
    if (target.property.type === "PrivateIdentifier") return `#${target.property.name}`;
    return staticName(target.property as Node, target.computed) ?? sourceCode.getText(target);
  }
  return sourceCode.getText(target);
}

export const noDerivedStateEffect: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: { description: "Disallow Angular effects and ngOnChanges hooks that only derive state" },
    schema: [],
    messages,
  },
  create(context) {
    const { sourceCode } = context;
    let reads: Map<object, string>;
    return {
      Program(node) {
        reads = angularReads(sourceCode, node.body);
      },
      CallExpression(node) {
        if (angularName(node.callee as Node, reads) !== "effect") return;
        const target = effectTarget(node.arguments[0] as Node | undefined);
        if (target === undefined) return;
        context.report({
          node,
          messageId: "effect",
          data: { name: targetName(target, sourceCode) },
        });
      },
      MethodDefinition(node) {
        if (node.static || node.kind !== "method") return;
        if (staticName(node.key as Node, node.computed) !== "ngOnChanges") return;
        if (!isAngularClass(node.parent.parent as Decorated, reads)) return;
        // TypeScript method overload signatures have no body.
        const body = node.value.body as { body: Statement[] } | null;
        if (body === null) return;
        const target = onlyWrites(body.body, fieldTarget);
        if (target === undefined) return;
        const name = targetName(target, sourceCode);
        context.report({ node: node.key, messageId: "onChanges", data: { name } });
      },
    };
  },
};
