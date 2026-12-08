// Rule `no-swallowed-catch` (PRD G-1): a `catch` that discards its error hides every failure
// behind the one its author expected. A `catch` passes when its block throws or when it reads its
// binding. A `throw` in a nested function or static block runs later, if at all, and one in the
// protected block of a nested `try` with a handler is caught there: neither leaves the `catch`.
import type { Rule } from "eslint";

/** A `catch` being walked, and whether a `throw` of its own block has been seen yet. */
interface OpenCatch {
  throws: boolean;
}

const messages = {
  swallowed:
    "This `catch` swallows every error, not only the one it expects. Fix: let the error pass; " +
    "or catch the one expected failure (test its `code` or type and rethrow the rest) and return " +
    "a result that names it.",
};

const FRAMES =
  "FunctionDeclaration, FunctionExpression, ArrowFunctionExpression, StaticBlock, " +
  "TryStatement[handler] > BlockStatement.block";

export const noSwallowedCatch: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow a `catch` that neither throws nor reads the error it caught",
    },
    schema: [],
    messages,
  },
  create(context) {
    const frames: OpenCatch[][] = [[]];
    const currentFrame = (): OpenCatch[] => frames[frames.length - 1] ?? [];
    return {
      [FRAMES]() {
        frames.push([]);
      },
      [`${FRAMES}:exit`]() {
        frames.pop();
      },
      CatchClause() {
        currentFrame().push({ throws: false });
      },
      ThrowStatement() {
        for (const open of currentFrame()) open.throws = true;
      },
      "CatchClause:exit"(node) {
        const open = currentFrame().pop();
        if (open?.throws === true) return;
        const read = context.sourceCode
          .getDeclaredVariables(node)
          .some((variable) => variable.references.some((reference) => reference.isRead()));
        if (!read) context.report({ node, messageId: "swallowed" });
      },
    };
  },
};
