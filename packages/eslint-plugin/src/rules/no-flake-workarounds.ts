// Rule `no-flake-workarounds` (PRD G-5): the three ways out of a failing or flaky test that leave
// its cause in place: switch the test off, run it again until it passes, or wait a guessed time.
// Test calls are found by scope analysis (`./no-flake-workarounds-roots.ts`), so a local function
// named `it` is never reported; only literals decide, so a value the rule cannot see is not
// reported. `setTimeout` sleeps are `no-imperative-timers`' reports; the `test` preset turns both on.
import type { Rule } from "eslint";
import { rootFindings, type Finding } from "./no-flake-workarounds-forms.ts";
import { asNode, runnerRoots, staticName } from "./no-flake-workarounds-roots.ts";

type Node = Rule.Node;

const messages = {
  skipped:
    "`{{call}}` switches a test off. Fix: make it pass by fixing the cause of the failure; a " +
    "test that cannot run on a platform states the condition with `skipIf(<condition>)`; a test " +
    "that is wrong is deleted, with the reason in the commit message.",
  retried:
    "`{{key}}` runs a failing test again until it passes. Fix: find what differs between a " +
    "passing and a failing run (shared state, order, time, a port) and remove it; keep `{{key}}` " +
    "at 0.",
  slept:
    "`{{call}}` waits for a guessed duration. Fix: wait on the condition the test needs (a " +
    "locator, a response, `expect.poll`).",
};

/** The function whose `this` a node sees: the nearest enclosing non-arrow function. */
function thisFunction(node: Node): Node | undefined {
  for (let current = node.parent; current !== null; current = current.parent) {
    if (current.type === "FunctionExpression" || current.type === "FunctionDeclaration") {
      return current;
    }
  }
  return undefined;
}

export const noFlakeWorkarounds: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow skipping, retrying and sleeping in tests: workarounds that leave a flaky test's cause in place",
    },
    schema: [],
    messages,
  },
  create(context) {
    const { sourceCode } = context;
    // Mocha's `this.retries(n)`: reported once the test calls, and so their bodies, are known.
    const retries: { call: Node; body: Node | undefined }[] = [];
    const report = ({ node, messageId, data }: Finding) => {
      context.report({ node, messageId, data });
    };
    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== "MemberExpression") return;
        const name = staticName(callee.property, callee.computed);
        if (name === "waitForTimeout") {
          report({ node, messageId: "slept", data: { call: sourceCode.getText(callee) } });
          return;
        }
        const [count] = node.arguments;
        const zero = count?.type === "Literal" && count.value === 0;
        if (name === "retries" && callee.object.type === "ThisExpression" && count && !zero) {
          retries.push({ call: node, body: thisFunction(node) });
        }
      },
      "Program:exit"() {
        const results = runnerRoots(sourceCode).map((root) => rootFindings(sourceCode, root));
        const bodies = new Set(results.flatMap(({ bodies: found }) => found));
        results.flatMap(({ findings }) => findings).forEach(report);
        for (const { call, body } of retries) {
          if (body !== undefined && bodies.has(body)) {
            report({ node: asNode(call), messageId: "retried", data: { key: "this.retries" } });
          }
        }
      },
    };
  },
};
