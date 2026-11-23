// The flake workarounds rule `no-flake-workarounds` finds on the uses of a test runner's bindings
// (`./no-flake-workarounds-roots.ts`): a skip in a test call's member chain or options, a retry
// count in a test call's options, `describe.configure`, a config or `jest.retryTimes`, and
// Cypress's `cy.wait(<ms>)`. Only literals decide: a value the rule cannot see is not reported.
import type { Rule, SourceCode } from "eslint";
import { asNode, staticName, type Root } from "./no-flake-workarounds-roots.ts";

type Node = Rule.Node;
type CallNode = Extract<Node, { type: "CallExpression" }>;
type ObjectNode = Extract<Node, { type: "ObjectExpression" }>;

export type MessageId = "skipped" | "retried" | "slept";

/** A report: its node, message id and the data its message shows. */
export interface Finding {
  node: Node;
  messageId: MessageId;
  data: Record<string, string>;
}

/** What one root yields: its findings, and the `function` bodies its test calls receive. */
export interface RootResult {
  findings: Finding[];
  bodies: Node[];
}

const SKIPS = new Set(["skip", "todo", "fixme"]);
// Conditional skips: off when the condition is the literal `true` (first set) or `false` (second).
const OFF_WHEN_TRUE = new Set(["skipIf", "todoIf"]);
const OFF_WHEN_FALSE = new Set(["runIf", "if"]);
const SKIP_OPTIONS = new Set(["skip", "todo"]);
const RETRY_KEYS = new Set(["retry", "retries"]);
// TypeScript wrappers that leave the wrapped value as it is: `x as T`, `x!`, `satisfies`, `<T>x`.
const TS_WRAPPERS = new Set([
  "TSAsExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
]);

/** `node` without the TypeScript wrappers around it. */
function unwrapped(node: { type: string }): Node {
  let inner: object & { type: string } = node;
  while (TS_WRAPPERS.has(inner.type) && "expression" in inner) {
    inner = inner.expression as { type: string };
  }
  return asNode(inner);
}

/** Whether `node` is the literal `value` (through TypeScript wrappers). */
function isLiteral(node: { type: string } | undefined, value: boolean | number): boolean {
  const literal = node === undefined ? undefined : unwrapped(node);
  return literal?.type === "Literal" && literal.value === value;
}

/** A skip reason: `true`, or a text (`node:test` shows a string as the reason). */
function skipsOff(node: { type: string }): boolean {
  const value = unwrapped(node);
  if (value.type === "TemplateLiteral") return true;
  return value.type === "Literal" && (value.value === true || typeof value.value === "string");
}

/** The links of the member and call chain that starts at `start`: `it`, `it.skip`, `it.skip(…)`. */
function chainOf(start: Node): Node[] {
  const links = [start];
  for (let current = start; ;) {
    const parent = current.parent;
    const member = parent?.type === "MemberExpression" && parent.object === current;
    if (!member && !(parent?.type === "CallExpression" && parent.callee === current)) return links;
    links.push(parent);
    current = parent;
  }
}

/** The name of a member link; undefined for a call or a computed member. */
function memberName(link: Node): string | undefined {
  return link.type === "MemberExpression" ? staticName(link.property, link.computed) : undefined;
}

/** The call whose callee is `link`, if the chain goes on with one. */
function callOf(link: Node): CallNode | undefined {
  const parent = link.parent;
  return parent?.type === "CallExpression" && parent.callee === link ? parent : undefined;
}

function skipped(sourceCode: SourceCode, node: Node): Finding {
  return { node, messageId: "skipped", data: { call: sourceCode.getText(node) } };
}

function retried(node: Node, key: string): Finding {
  return { node, messageId: "retried", data: { key } };
}

/**
 * Playwright's `test.skip(…)` and `test.fixme(…)`: a title, no argument or `true` switch the test
 * off; `false` does not; any other first argument is a condition and is not judged.
 */
function playwrightSwitchesOff(call: CallNode | undefined): boolean {
  const first = call?.arguments[0];
  if (first === undefined) return true;
  const value = unwrapped(first);
  if (value.type === "TemplateLiteral") return true;
  if (value.type !== "Literal") return false;
  return typeof value.value === "string" || value.value === true;
}

/** Whether `skipIf(c)`, `todoIf(c)`, `runIf(c)` or `if(c)` switch the test off for good. */
function conditionSwitchesOff(name: string, condition: { type: string } | undefined): boolean {
  if (OFF_WHEN_TRUE.has(name)) return isLiteral(condition, true);
  return OFF_WHEN_FALSE.has(name) && isLiteral(condition, false);
}

/** The skip one link of a test chain makes, if any. */
function linkSkip(sourceCode: SourceCode, root: Root, link: Node): Finding | undefined {
  const name = memberName(link);
  if (name === undefined) return undefined;
  if (SKIPS.has(name)) {
    const off = !root.playwright || playwrightSwitchesOff(callOf(link));
    return off ? skipped(sourceCode, link) : undefined;
  }
  const call = callOf(link);
  if (call === undefined || !conditionSwitchesOff(name, call.arguments[0])) return undefined;
  return skipped(sourceCode, call);
}

/** A `skip`, `todo`, `retry` or `retries` key in the options object of a test call. */
function optionFindings(sourceCode: SourceCode, options: ObjectNode): Finding[] {
  return options.properties.flatMap((property) => {
    if (property.type !== "Property") return [];
    const key = staticName(property.key, property.computed);
    if (key === undefined) return [];
    if (SKIP_OPTIONS.has(key)) {
      return skipsOff(property.value) ? [skipped(sourceCode, asNode(property))] : [];
    }
    const retry = RETRY_KEYS.has(key) && !isLiteral(property.value, 0);
    return retry ? [retried(asNode(property), key)] : [];
  });
}

/** The object literals among a call's arguments, from `first` to the third argument. */
function objectArguments(call: CallNode, first: number): ObjectNode[] {
  return call.arguments.slice(first, 3).flatMap((argument) => {
    const value = unwrapped(argument);
    return value.type === "ObjectExpression" ? [value] : [];
  });
}

/** `<test>.describe.configure({ … })`: its argument holds options too. */
function isDescribeConfigure(call: CallNode): boolean {
  const callee = call.callee;
  if (callee.type !== "MemberExpression" || memberName(asNode(callee)) !== "configure")
    return false;
  return memberName(asNode(callee.object)) === "describe";
}

/** A test chain: its first skip, the options of each of its calls, the bodies it receives. */
function testFindings(sourceCode: SourceCode, root: Root): RootResult {
  const links = chainOf(root.node);
  const skip = links.map((link) => linkSkip(sourceCode, root, link)).find(Boolean);
  const calls = links.filter((link): link is CallNode => link.type === "CallExpression");
  const options = calls.flatMap((call) =>
    objectArguments(call, isDescribeConfigure(call) ? 0 : 1).flatMap((object) =>
      optionFindings(sourceCode, object),
    ),
  );
  const bodies = calls.flatMap((call) =>
    call.arguments.filter((argument) => argument.type === "FunctionExpression").map(asNode),
  );
  return { findings: [...(skip ? [skip] : []), ...options], bodies };
}

/** Each `retry` or `retries` key in the object and array literals of a config, at any depth. */
function configFindings(node: { type: string }): Finding[] {
  const value = unwrapped(node);
  if (value.type === "ArrayExpression") {
    return value.elements.flatMap((element) =>
      element === null || element.type === "SpreadElement" ? [] : configFindings(element),
    );
  }
  if (value.type === "ArrowFunctionExpression") {
    return value.body.type === "BlockStatement" ? [] : configFindings(value.body);
  }
  if (value.type !== "ObjectExpression") return [];
  return value.properties.flatMap((property) => {
    if (property.type !== "Property") return [];
    const key = staticName(property.key, property.computed);
    if (key === undefined || !RETRY_KEYS.has(key)) return configFindings(property.value);
    return isLiteral(property.value, 0) ? [] : [retried(asNode(property), key)];
  });
}

/** `<root>.<method>(<argument>, …)`: the call, when the chain goes on that way. */
function methodCall(root: Root, method: string): CallNode | undefined {
  const member = root.node.parent;
  if (member?.type !== "MemberExpression" || member.object !== root.node) return undefined;
  return memberName(member) === method ? callOf(member) : undefined;
}

/** `jest.retryTimes(n)` with `n` not the literal `0`. */
function jestFindings(sourceCode: SourceCode, root: Root): Finding[] {
  const call = methodCall(root, "retryTimes");
  const count = call?.arguments[0];
  if (call === undefined || count === undefined || isLiteral(count, 0)) return [];
  return [retried(call, sourceCode.getText(call.callee))];
}

/** `cy.wait(<number literal>)`; `cy.wait("@alias")` waits on a request. */
function cypressFindings(sourceCode: SourceCode, root: Root): Finding[] {
  const call = methodCall(root, "wait");
  const duration = call?.arguments[0] === undefined ? undefined : unwrapped(call.arguments[0]);
  if (call === undefined || duration?.type !== "Literal" || typeof duration.value !== "number") {
    return [];
  }
  return [{ node: call, messageId: "slept", data: { call: sourceCode.getText(call.callee) } }];
}

/** What one use of a runner binding reports, by what the binding is. */
export function rootFindings(sourceCode: SourceCode, root: Root): RootResult {
  switch (root.kind) {
    case "test":
      return testFindings(sourceCode, root);
    case "skipped":
      return { findings: [skipped(sourceCode, root.node)], bodies: [] };
    case "jest":
      return { findings: jestFindings(sourceCode, root), bodies: [] };
    case "cy":
      return { findings: cypressFindings(sourceCode, root), bodies: [] };
    case "config": {
      const argument = callOf(root.node)?.arguments[0];
      return { findings: argument === undefined ? [] : configFindings(argument), bodies: [] };
    }
  }
}
