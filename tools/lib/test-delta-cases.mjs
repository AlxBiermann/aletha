// What test-delta.mjs reads from one Vitest file, by syntax only: `ts.createSourceFile` parses the
// text and nothing of the file runs, is imported or resolved. Pure.
//
// A case is a call of `it` or `test` (also `.only`, `.each(…)`, `.skipIf(…)` and the like, and
// under another name imported from vitest); its suites are the `describe` and `suite` calls around
// it. A direct assertion is a matcher call on `expect(…)` or a call of `assert` written inside the
// case. An assertion in a helper, a hook or anywhere else outside a case belongs to no case: it is
// counted for the file, so a change there can be named without guessing which case lost it.
import ts from "typescript";

const CASES = new Set(["it", "test"]);
const SUITES = new Set(["describe", "suite"]);
/** `expect.<name>(…)` that checks something without a matcher after it. */
const EXPECT_CHECKS = new Set(["unreachable", "fail", "assertions", "hasAssertions"]);
/** `expect.<name>(value)` that needs a matcher after it, as `expect(value)` does. */
const EXPECT_SUBJECTS = new Set(["soft", "poll"]);
const ASSERT_MODULES = new Set(["node:assert", "node:assert/strict", "assert", "assert/strict"]);

/** The names an import of a module that matters here binds: `[local, imported]`, `*` for all. */
function importedNames(clause) {
  const bindings = clause?.namedBindings;
  const names = clause?.name ? [[clause.name.text, "default"]] : [];
  if (bindings === undefined) return names;
  if (ts.isNamespaceImport(bindings)) return [...names, [bindings.name.text, "*"]];
  const named = bindings.elements.map((e) => [e.name.text, (e.propertyName ?? e.name).text]);
  return [...names, ...named];
}

/** Local name → what it is: a Vitest global or, for `node:assert` and its members, `assert`. */
function knownNames(source) {
  const names = new Map(["it", "test", "describe", "suite", "expect", "assert"].map((n) => [n, n]));
  for (const statement of source.statements.filter(ts.isImportDeclaration)) {
    const from = statement.moduleSpecifier.text;
    if (from !== "vitest" && !ASSERT_MODULES.has(from)) continue;
    for (const [local, imported] of importedNames(statement.importClause)) {
      names.set(local, from === "vitest" ? imported : "assert");
    }
  }
  return names;
}

/**
 * The call chain ending in `call`: its root identifier (null when it has none), the members read
 * on the way and the calls, first one first, each with whether it calls the root itself.
 */
function chainOf(call) {
  const members = [];
  const calls = [];
  let node = call;
  for (;;) {
    if (ts.isCallExpression(node) || ts.isTaggedTemplateExpression(node)) {
      const callee = ts.isCallExpression(node) ? node.expression : node.tag;
      calls.unshift({ node, ofRoot: ts.isIdentifier(callee) });
      node = callee;
    } else if (ts.isPropertyAccessExpression(node)) {
      members.unshift(node.name.text);
      node = node.expression;
    } else break;
  }
  return { root: ts.isIdentifier(node) ? node.text : null, members, calls };
}

/** Whether another member or call follows `call` in its own chain. */
function continues(call) {
  const { parent } = call;
  return (
    (ts.isPropertyAccessExpression(parent) && parent.expression === call) ||
    (ts.isCallExpression(parent) && parent.expression === call)
  );
}

function isAssertion(call, names) {
  if (continues(call)) return false;
  const { root, members, calls } = chainOf(call);
  const kind = names.get(root);
  if (kind === "assert") return true;
  if (kind !== "expect") return false;
  if (EXPECT_CHECKS.has(members[0])) return true;
  // `expect(x)` alone checks nothing: a matcher call has to follow it, as after `expect.soft(x)`.
  return calls.length > 1 && (calls[0].ofRoot || EXPECT_SUBJECTS.has(members[0]));
}

function titleOf(call) {
  const [title] = call.arguments;
  return title !== undefined && ts.isStringLiteralLike(title) ? title.text : null;
}

/** The function argument of a case or suite call, or null when it is not written in place. */
function bodyOf(call) {
  const inPlace = (node) => ts.isArrowFunction(node) || ts.isFunctionExpression(node);
  return call.arguments.find(inPlace) ?? null;
}

/** The tokens of `node` without comments, layout and trailing commas: equal for equal code. */
function tokensOf(node, source) {
  const tokens = [];
  const visit = (child) => {
    const inner = child.getChildren(source).filter((c) => !ts.isJSDoc(c));
    if (inner.length > 0) inner.forEach(visit);
    else if (child.getWidth(source) > 0) tokens.push(child.getText(source));
  };
  visit(node);
  return tokens
    .filter((token, i) => !(token === "," && /^[)\]}]$/.test(tokens[i + 1] ?? "")))
    .join("\0");
}

/** The array literal `node` is, also under `as const` or `satisfies …`; null for anything else. */
function arrayLiteral(node) {
  let inner = node;
  while (inner && (ts.isAsExpression(inner) || ts.isSatisfiesExpression(inner))) {
    inner = inner.expression;
  }
  return inner && ts.isArrayLiteralExpression(inner) ? inner : null;
}

/** Name → length of each variable a file sets to an array literal; null for a name set twice. */
function arrayLengths(source) {
  const lengths = new Map();
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const { text } = node.name;
      const length = arrayLiteral(node.initializer)?.elements.length ?? null;
      lengths.set(text, lengths.has(text) ? null : length);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return lengths;
}

/**
 * Rows of the table of `.each(table)` or `.for(table)`: an array literal in place or in a variable
 * of the file. Null without a table or when its length cannot be read. One case or suite stands
 * for all rows.
 */
function tableRows({ calls, members }, lengths) {
  if (!members.includes("each") && !members.includes("for")) return null;
  const [table] = calls[0].node.arguments ?? [];
  if (table !== undefined && ts.isIdentifier(table)) return lengths.get(table.text) ?? null;
  return arrayLiteral(table)?.elements.length ?? null;
}

function lineOf(source, node) {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

function caseOf(call, { source, suites, path, rows }) {
  const body = bodyOf(call);
  return {
    path,
    line: lineOf(source, call),
    suites,
    title: titleOf(call),
    assertions: 0,
    rows,
    inPlace: body !== null || call.arguments.length < 2,
    // Everything but the title: the options, the table and the body.
    code: [
      tokensOf(call.expression, source),
      ...call.arguments.slice(1).map((argument) => tokensOf(argument, source)),
    ].join("\0\0"),
  };
}

/**
 * The cases of the test file `text` at `path`, in source order; `tables`, its suites that run once
 * per row; and `outside`, the assertions that belong to no case. Throws, naming only the line, when the text does not parse.
 */
export function readTestFile(path, text) {
  const kind = path.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);
  if (source.parseDiagnostics.length > 0) {
    const { start } = source.parseDiagnostics[0];
    const { line } = source.getLineAndCharacterOfPosition(start);
    throw new Error(`syntax error at line ${line + 1}`);
  }
  const names = knownNames(source);
  const lengths = arrayLengths(source);
  const file = { cases: [], tables: [], outside: 0 };

  const visit = (node, suites, current) => {
    let next = { suites, current };
    if (ts.isCallExpression(node)) next = visitCall(node, suites, current);
    ts.forEachChild(node, (child) => visit(child, next.suites, next.current));
  };
  const countAssertion = (call, current) => {
    if (!isAssertion(call, names)) return;
    if (current === null) file.outside += 1;
    else current.assertions += 1;
  };
  const visitCall = (call, suites, current) => {
    countAssertion(call, current);
    const chain = chainOf(call);
    const role = names.get(chain.root);
    // `it.each(table)("title", fn)`: only the last call of the chain declares the case;
    // `test.extend({ … })` declares none.
    const declares =
      !continues(call) && call.arguments.length > 0 && !chain.members.includes("extend");
    const rows = tableRows(chain, lengths);
    if (declares && SUITES.has(role)) {
      const title = titleOf(call);
      if (rows !== null)
        file.tables.push({ path, line: lineOf(source, call), suites, title, rows });
      return { suites: [...suites, title], current };
    }
    if (!declares || !CASES.has(role) || current !== null) return { suites, current };
    const found = caseOf(call, { source, suites, path, rows });
    file.cases.push(found);
    return { suites, current: found };
  };
  visit(source, [], null);
  return file;
}
