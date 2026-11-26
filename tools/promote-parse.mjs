// What the `pnpm promote` guard (promote.mjs, `foreignImports`) learns from the TypeScript parser
// about a bundle (#503): where its string and template literal text lies, so that code written as
// text (`aletha init` writes hook modules and ESLint configs from template literals) is no load.
// Syntax only: `ts.createSourceFile` reads the text and `getSyntacticDiagnostics` reports what it
// could not parse; no program is type-checked, nothing of the bundle runs. The TypeScript module is
// the one in the root's `node_modules` (root devDependency), as the `dead-code` check loads it.
import { createRequire } from "node:module";
import { join } from "node:path";

const FILE = "bundle.mjs";

/** The TypeScript of the repo at `root`: `{ ts }`, or `{ error }` naming the install to run. */
export function loadTypescript(root) {
  const path = join(root, "node_modules", "typescript");
  try {
    return { ts: createRequire(import.meta.url)(path) };
  } catch (error) {
    return {
      error: `${path} cannot be loaded (${error.code ?? error.message}); run \`pnpm install\``,
    };
  }
}

/** The syntax errors of `sourceFile` (JavaScript): the parser's, then JavaScript's own. */
function syntaxErrors(ts, sourceFile) {
  const options = { allowJs: true, noLib: true, noResolve: true, types: [] };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (name) => (name === FILE ? sourceFile : undefined);
  const program = ts.createProgram({ rootNames: [FILE], options, host });
  return program.getSyntacticDiagnostics(sourceFile);
}

/**
 * Where the literal text of `code` (an ES module) lies, by the TypeScript module `ts`: `{ spans }`,
 * the `[start, end)` offsets of every string literal, no-substitution template and template head,
 * middle and tail, in source order, each from its opening to past its closing delimiter
 * (`node.getStart`, which skips leading comments and whitespace, to `node.end`). A `${…}`
 * substitution lies between a head or middle and the next middle or tail, so it is never inside a
 * span. Tokens do not overlap, so no span holds a character of code. `{ error }` names the first
 * syntax error and its line: text the parser had to recover from has no trustworthy spans. Pure.
 */
export function literalSpans(ts, code) {
  const { Latest } = ts.ScriptTarget;
  const sourceFile = ts.createSourceFile(FILE, code, Latest, true, ts.ScriptKind.JS);
  const [first] = syntaxErrors(ts, sourceFile);
  if (first !== undefined) {
    const { line } = sourceFile.getLineAndCharacterOfPosition(first.start ?? 0);
    const message = ts.flattenDiagnosticMessageText(first.messageText, " ");
    return { error: `the bundle does not parse: ${message} (line ${String(line + 1)})` };
  }
  const { SyntaxKind } = ts;
  const literal = new Set([
    SyntaxKind.StringLiteral,
    SyntaxKind.NoSubstitutionTemplateLiteral,
    SyntaxKind.TemplateHead,
    SyntaxKind.TemplateMiddle,
    SyntaxKind.TemplateTail,
  ]);
  const spans = [];
  const visit = (node) => {
    if (literal.has(node.kind)) spans.push([node.getStart(sourceFile), node.end]);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { spans };
}

/** The index of the span of `spans` (sorted by start, disjoint) that holds `offset`, or -1. Pure. */
export function spanAt(spans, offset) {
  let low = 0;
  let high = spans.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const [start, end] = spans[middle];
    if (offset < start) high = middle - 1;
    else if (offset >= end) low = middle + 1;
    else return middle;
  }
  return -1;
}
