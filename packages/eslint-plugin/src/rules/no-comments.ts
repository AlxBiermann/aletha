// Rule `no-comments` (PRD G-1): a comment drifts from the code it describes. Only the directives a
// tool reads stay, in the exact form that tool reads them; everything else has a home in code, in
// a tool's config, or in the commit message.
import type { AST, Rule } from "eslint";

type Comment = AST.Program["comments"][number];

// TypeScript's own patterns (`commentDirectiveRegExSingleLine` and `…MultiLine` in its scanner),
// applied to a line comment's text after `//` and to a block comment's last line.
const EXPECT_ERROR_LINE = /^\/?\s*@ts-expect-error/;
const EXPECT_ERROR_BLOCK = /^[/*]*\s*@ts-expect-error/;
// TypeScript's triple-slash reference pragma, the text after `//`; TypeScript lowercases the tag.
const REFERENCE = /^\/\s*<reference\s.*?\/>/i;
const LINE_BREAK = /\r\n|[\r\n\u2028\u2029]/;

const messages = {
  comment:
    "Comments drift from the code they describe. Fix: say it in code (a clearer name, an " +
    "extracted function, a type, or a test that pins the behaviour); put a tool setting in the " +
    "tool's config; record the reason for a decision in the commit message or the architecture doc.",
};

/** A comment TypeScript reads as `@ts-expect-error`, with or without a description. */
function isExpectError(comment: Comment): boolean {
  if (comment.type === "Line") return EXPECT_ERROR_LINE.test(comment.value);
  const lastLine = `/*${comment.value}*/`.split(LINE_BREAK).at(-1) ?? "";
  return EXPECT_ERROR_BLOCK.test(lastLine.trimStart());
}

/**
 * `@ts-expect-error`, or `/// <reference …/>` before the first token: the only place TypeScript
 * reads a reference.
 */
function isTypeScriptDirective(comment: Comment, beforeFirstToken: boolean): boolean {
  if (beforeFirstToken && comment.type === "Line" && REFERENCE.test(comment.value)) return true;
  return isExpectError(comment);
}

export const noComments: Rule.RuleModule = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Disallow comments, except the `@ts-expect-error` and triple-slash reference directives TypeScript reads",
    },
    schema: [],
    messages,
  },
  create(context) {
    const { sourceCode } = context;
    return {
      Program() {
        // Angular presents HTML comments as Block tokens, but TypeScript never reads templates.
        const template = "templateNodes" in sourceCode.ast;
        const firstToken = sourceCode.ast.tokens[0]?.range[0] ?? Infinity;
        for (const comment of sourceCode.getAllComments()) {
          // ESLint lists a shebang as a comment of type `Shebang`, which its types leave out.
          const isShebang = (comment.type as string) === "Shebang";
          const beforeFirstToken = sourceCode.getRange(comment)[1] <= firstToken;
          if (isShebang || (!template && isTypeScriptDirective(comment, beforeFirstToken)))
            continue;
          context.report({ loc: sourceCode.getLoc(comment), messageId: "comment" });
        }
      },
    };
  },
};
