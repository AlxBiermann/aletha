// What the `dead-code` check (dead-code.mjs) reads from one module, by syntax only: the caller
// passes the TypeScript module (`ts`) and the file's text, `ts.createSourceFile` parses it, and
// nothing of the file runs. Comments, JSDoc included, are never read: a comment cannot keep code
// alive. Pure.
//
// A module is a set of owners: each top-level declaration (one per binding name; the declarators
// of one destructuring share one), `#default` for an anonymous `export default`, and `#root` for
// every other top-level statement, which runs when the module is loaded. Each owner records what
// its code references, so dead-code-graph.mjs can follow uses from declaration to declaration
// across modules and find code that only dead code uses. The facts:
// - `exports`: name → `{ line, local }`; `local` names an owner or an import binding, `#re:<name>`
//   for `export { … } from`, `#*<name>` for `export * as <name> from`.
// - `declarations`: binding name → its owner.
// - `owners`: owner → `{ refs, members, dynamics }`: the names it references, `x.y` reads
//   (`{ local, name }`), and `import("…")`/`require("…")`/import types (`{ spec, name }`, `name`
//   null for every export).
// - `bindings`: import binding → `{ spec, name }` (`default`, the imported name, or `*`).
// - `reexports` (`{ spec, from, as }`), `namespaceExports` (name → spec), `stars` (specs).
// - `specs`: every specifier the module loads, for file reachability.
// - `commonJs`: the module is CommonJS by its extension (`.cjs`, `.cts`) or reads `module.exports`;
//   CommonJS exports are not tracked.

const ROOT = "#root";
const DEFAULT = "#default";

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

function importFacts(ts, statement, facts) {
  const spec = statement.moduleSpecifier.text;
  facts.specs.push(spec);
  const clause = statement.importClause;
  if (clause?.name) facts.bindings.set(clause.name.text, { spec, name: "default" });
  const bindings = clause?.namedBindings;
  if (bindings && ts.isNamespaceImport(bindings)) {
    facts.bindings.set(bindings.name.text, { spec, name: "*" });
  }
  for (const s of bindings && ts.isNamedImports(bindings) ? bindings.elements : []) {
    facts.bindings.set(s.name.text, { spec, name: (s.propertyName ?? s.name).text });
  }
}

/** `export { a, b as c }` (`spec` null) or `export { a, b as c } from spec`. */
function exportListFacts(clause, spec, facts, sourceFile) {
  for (const specifier of clause.elements) {
    const as = specifier.name.text;
    const from = (specifier.propertyName ?? specifier.name).text;
    if (spec !== null) facts.reexports.push({ spec, from, as });
    const local = spec === null ? from : `#re:${as}`;
    facts.exports.set(as, { line: lineOf(sourceFile, specifier), local });
  }
}

function exportDeclarationFacts(ts, statement, facts, sourceFile) {
  const spec = statement.moduleSpecifier?.text ?? null;
  if (spec !== null) facts.specs.push(spec);
  const clause = statement.exportClause;
  if (!clause) {
    // `export * from spec`: the only export declaration without a clause.
    facts.stars.push(spec);
  } else if (ts.isNamespaceExport(clause)) {
    const name = clause.name.text;
    facts.namespaceExports.set(name, spec);
    facts.exports.set(name, { line: lineOf(sourceFile, statement), local: `#*${name}` });
  } else {
    exportListFacts(clause, spec, facts, sourceFile);
  }
}

/** The owner of each part of a top-level statement: `[[node, owner, names]]`. */
function ownedParts(ts, statement) {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.map((declaration) => {
      const names = bindingNames(ts, declaration.name);
      return [declaration, names[0], names];
    });
  }
  if (ts.isExportAssignment(statement)) return [[statement, DEFAULT, []]];
  const named = statement.name && ts.isIdentifier(statement.name);
  if (named) return [[statement, statement.name.text, [statement.name.text]]];
  const anonymousDefault = hasModifier(statement, ts.SyntaxKind.DefaultKeyword);
  return [[statement, anonymousDefault ? DEFAULT : ROOT, []]];
}

/** Declarations, exported declarations and the owner of each part of `statement`. */
function declarationFacts(ts, statement, facts, sourceFile) {
  const exported = hasModifier(statement, ts.SyntaxKind.ExportKeyword);
  const isDefault = hasModifier(statement, ts.SyntaxKind.DefaultKeyword);
  const parts = ownedParts(ts, statement);
  for (const [node, owner, names] of parts) {
    for (const name of names) facts.declarations.set(name, owner);
    if (exported && !isDefault) {
      for (const name of names)
        facts.exports.set(name, { line: lineOf(sourceFile, node), local: name });
    }
  }
  if (isDefault || ts.isExportAssignment(statement)) {
    facts.exports.set("default", { line: lineOf(sourceFile, statement), local: parts[0][1] });
  }
  return parts;
}

/** The first pass: imports, exports, declarations; returns the parts to visit with their owner. */
function statementFacts(ts, statement, facts, sourceFile) {
  if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
    importFacts(ts, statement, facts);
    return [];
  }
  if (ts.isExportDeclaration(statement)) {
    exportDeclarationFacts(ts, statement, facts, sourceFile);
    return [];
  }
  return declarationFacts(ts, statement, facts, sourceFile);
}

/** Whether identifier `node` names something rather than referencing it. */
function isNameOnly(ts, node) {
  const parent = node.parent;
  if (ts.isShorthandPropertyAssignment(parent)) return false;
  if (parent.name === node || parent.propertyName === node) return true;
  return ts.isQualifiedName(parent) && parent.right === node;
}

/** The property `x.y` or `X.Y` reads of identifier `node`, or null. */
function memberName(ts, node) {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === node) return parent.name.text;
  if (ts.isQualifiedName(parent) && parent.left === node) return parent.right.text;
  return null;
}

/** `import("./x").T` and `typeof import("./x")` in a type. */
function typeImport(ts, node) {
  const argument = node.argument;
  if (!ts.isLiteralTypeNode(argument) || !ts.isStringLiteral(argument.literal)) return null;
  let qualifier = node.qualifier;
  while (qualifier && ts.isQualifiedName(qualifier)) qualifier = qualifier.left;
  return { spec: argument.literal.text, name: qualifier ? qualifier.text : null };
}

/** `import("…")` and `require("…")` with a string literal: every export may be read. */
function callImport(ts, node) {
  const [first] = node.arguments;
  if (!first || !ts.isStringLiteralLike(first)) return null;
  const callee = node.expression;
  const isImport = callee.kind === ts.SyntaxKind.ImportKeyword;
  const isRequire = ts.isIdentifier(callee) && callee.text === "require";
  return isImport || isRequire ? { spec: first.text, name: null } : null;
}

/** What `node` loads by specifier, or null. */
function dynamicImport(ts, node) {
  if (ts.isImportTypeNode(node)) return typeImport(ts, node);
  return ts.isCallExpression(node) ? callImport(ts, node) : null;
}

function identifierFacts(ts, node, owner, facts) {
  if (isNameOnly(ts, node)) return;
  const member = memberName(ts, node);
  if (node.text === "module" && member === "exports") facts.commonJs = true;
  if (member === null) owner.refs.add(node.text);
  else owner.members.push({ local: node.text, name: member });
}

function visitOwned(ts, root, owner, facts) {
  const visit = (node) => {
    if (ts.isIdentifier(node)) identifierFacts(ts, node, owner, facts);
    const loaded = dynamicImport(ts, node);
    if (loaded) {
      owner.dynamics.push(loaded);
      facts.specs.push(loaded.spec);
    }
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

function emptyFacts() {
  return {
    exports: new Map(),
    declarations: new Map(),
    owners: new Map(),
    bindings: new Map(),
    reexports: [],
    namespaceExports: new Map(),
    stars: [],
    specs: [],
    commonJs: false,
  };
}

/** The facts of module `file` (repo-relative) with source `text`; see the header. */
export function moduleFacts(ts, file, text) {
  const sourceFile = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKind(ts, file),
  );
  const facts = emptyFacts();
  facts.commonJs = /\.c[jt]s$/.test(file);
  const parts = sourceFile.statements.flatMap((s) => statementFacts(ts, s, facts, sourceFile));
  facts.owners.set(ROOT, { refs: new Set(), members: [], dynamics: [] });
  for (const [node, name] of parts) {
    if (!facts.owners.has(name))
      facts.owners.set(name, { refs: new Set(), members: [], dynamics: [] });
    visitOwned(ts, node, facts.owners.get(name), facts);
  }
  return facts;
}
