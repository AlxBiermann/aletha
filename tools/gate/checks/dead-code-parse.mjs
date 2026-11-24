// What the `dead-code` check (dead-code.mjs) reads from one module, by syntax only: the caller
// passes the TypeScript module (`ts`) and the file's text, `ts.createSourceFile` parses it, and
// nothing of the file runs. Pure.
//
// The facts of a module:
// - `exports`: name → `{ line, local }`; `local` is the binding the module itself can use (`null`
//   for a re-export or an anonymous default).
// - `imports`: `{ spec, names, all }` per import; `all` when every export of `spec` may be read
//   (`import("…")`, `require("…")`, `export * as`, a namespace used other than as `ns.x`).
// - `reexports`: `{ spec, from, as }` per name of `export { from as as } from spec`.
// - `stars`: the specifiers of `export * from`.
// - `refs`: the identifiers the module references (declaration names, property names and import
//   or export specifiers excluded), so an export its own module uses is live.

function lineOf(sourceFile, node) {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function hasModifier(node, kind) {
  return (node.modifiers ?? []).some((modifier) => modifier.kind === kind);
}

/** The names a binding pattern declares: `a`, `{ a, b: c }`, `[d, ...e]`. */
function bindingNames(ts, name) {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements
    .filter((element) => !ts.isOmittedExpression(element))
    .flatMap((element) => bindingNames(ts, element.name));
}

function importFacts(ts, statement, facts, namespaces) {
  const record = { spec: statement.moduleSpecifier.text, names: [], all: false };
  const clause = statement.importClause;
  if (clause?.name) record.names.push("default");
  const bindings = clause?.namedBindings;
  if (bindings && ts.isNamedImports(bindings)) {
    record.names.push(...bindings.elements.map((s) => (s.propertyName ?? s.name).text));
  }
  if (bindings && ts.isNamespaceImport(bindings)) namespaces.set(bindings.name.text, record);
  facts.imports.push(record);
}

/** `export { a, b as c }` (`spec` null) or `export { a, b as c } from spec`. */
function exportListFacts(clause, spec, facts, sourceFile) {
  for (const specifier of clause.elements) {
    const as = specifier.name.text;
    const from = (specifier.propertyName ?? specifier.name).text;
    const line = lineOf(sourceFile, specifier);
    if (spec !== null) facts.reexports.push({ spec, from, as });
    facts.exports.set(as, { line, local: spec === null ? from : null });
  }
}

function exportDeclarationFacts(ts, statement, facts, sourceFile) {
  const spec = statement.moduleSpecifier?.text ?? null;
  const clause = statement.exportClause;
  if (!clause) {
    // `export * from spec`: the only export declaration without a clause.
    facts.stars.push(spec);
  } else if (ts.isNamespaceExport(clause)) {
    // `export * as ns from spec`.
    facts.exports.set(clause.name.text, { line: lineOf(sourceFile, statement), local: null });
    facts.imports.push({ spec, names: [], all: true });
  } else {
    exportListFacts(clause, spec, facts, sourceFile);
  }
}

function exportedDeclarationFacts(ts, statement, facts, sourceFile) {
  if (ts.isVariableStatement(statement)) {
    for (const declaration of statement.declarationList.declarations) {
      const line = lineOf(sourceFile, declaration);
      for (const name of bindingNames(ts, declaration.name)) {
        facts.exports.set(name, { line, local: name });
      }
    }
    return;
  }
  const local = statement.name && ts.isIdentifier(statement.name) ? statement.name.text : null;
  const name = hasModifier(statement, ts.SyntaxKind.DefaultKeyword) ? "default" : local;
  if (name !== null) facts.exports.set(name, { line: lineOf(sourceFile, statement), local });
}

function statementFacts(ts, statement, facts, context) {
  const { sourceFile, namespaces } = context;
  if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
    importFacts(ts, statement, facts, namespaces);
  } else if (ts.isExportDeclaration(statement)) {
    exportDeclarationFacts(ts, statement, facts, sourceFile);
  } else if (ts.isExportAssignment(statement)) {
    facts.exports.set("default", { line: lineOf(sourceFile, statement), local: null });
  } else if (hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
    exportedDeclarationFacts(ts, statement, facts, sourceFile);
  }
}

/** Whether identifier `node` names something rather than referencing it. */
function isNameOnly(ts, node) {
  const parent = node.parent;
  if (ts.isShorthandPropertyAssignment(parent)) return false;
  if (parent.name === node || parent.propertyName === node) return true;
  return ts.isQualifiedName(parent) && parent.right === node;
}

/** A use of namespace import `record` at identifier `node`: `ns.x` reads `x`, anything else all. */
function namespaceUse(ts, node, record) {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
    record.names.push(parent.name.text);
  } else if (ts.isQualifiedName(parent) && parent.left === node) {
    record.names.push(parent.right.text);
  } else {
    record.all = true;
  }
}

/** `import("…")` and `require("…")` with a string literal: every export may be read. */
function callImport(ts, node) {
  const [first] = node.arguments;
  if (!first || !ts.isStringLiteralLike(first)) return null;
  const callee = node.expression;
  const isImport = callee.kind === ts.SyntaxKind.ImportKeyword;
  const isRequire = ts.isIdentifier(callee) && callee.text === "require";
  return isImport || isRequire ? { spec: first.text, names: [], all: true } : null;
}

/** `import("./x").T` and `typeof import("./x")` in a type, JSDoc included. */
function typeImport(ts, node) {
  const argument = node.argument;
  if (!ts.isLiteralTypeNode(argument) || !ts.isStringLiteral(argument.literal)) return null;
  let qualifier = node.qualifier;
  while (qualifier && ts.isQualifiedName(qualifier)) qualifier = qualifier.left;
  const names = qualifier ? [qualifier.text] : [];
  return { spec: argument.literal.text, names, all: names.length === 0 };
}

function identifierFacts(ts, node, facts, namespaces) {
  if (isNameOnly(ts, node)) return;
  facts.refs.add(node.text);
  const record = namespaces.get(node.text);
  if (record) namespaceUse(ts, node, record);
}

function nodeFacts(ts, node, facts, namespaces) {
  if (ts.isIdentifier(node)) identifierFacts(ts, node, facts, namespaces);
  const found = ts.isCallExpression(node)
    ? callImport(ts, node)
    : ts.isImportTypeNode(node) && typeImport(ts, node);
  if (found) facts.imports.push(found);
}

function visitAll(ts, root, facts, namespaces) {
  const visit = (node) => {
    nodeFacts(ts, node, facts, namespaces);
    for (const doc of node.jsDoc ?? []) visit(doc);
    ts.forEachChild(node, visit);
  };
  visit(root);
}

/** The script kind of `file` by its extension: `.ts`, `.mts`, `.cts`, `.tsx`, `.jsx`, else JS. */
function scriptKind(ts, file) {
  if (/\.[cm]?ts$/.test(file)) return ts.ScriptKind.TS;
  if (file.endsWith(".tsx")) return ts.ScriptKind.TSX;
  return file.endsWith(".jsx") ? ts.ScriptKind.JSX : ts.ScriptKind.JS;
}

/** The facts of module `file` (repo-relative) with source `text`; see the header. */
export function moduleFacts(ts, file, text) {
  const kind = scriptKind(ts, file);
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const facts = { exports: new Map(), imports: [], reexports: [], stars: [], refs: new Set() };
  const namespaces = new Map();
  for (const statement of sourceFile.statements) {
    statementFacts(ts, statement, facts, { sourceFile, namespaces });
  }
  visitAll(ts, sourceFile, facts, namespaces);
  return facts;
}
