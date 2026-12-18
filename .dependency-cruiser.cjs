const { existsSync, readdirSync, readFileSync } = require("node:fs");
const { builtinModules } = require("node:module");
const ts = require("typescript");

const deterministic = /^packages\/cli\/src\/(gate|ratchet|map)\//;

// Stage 0 parity tests import untyped tools by file URL. A parameterized loader is safe
// only if it stays private and *every* reference is a call with a literal tools path.
function importsTool(source, call) {
  if (!source.fileName.endsWith(".test.ts")) return false;
  const target = call.arguments[0].getText(source);
  if (/^pathToFileURL\(join\(REPO_ROOT, "tools\/[\w/-]+\.mjs"\)\)\.href$/.test(target)) return true;
  const wrapper = call.parent;
  if (!ts.isArrowFunction(wrapper) || wrapper.parameters.length !== 1) return false;
  const parameter = wrapper.parameters[0].name;
  if (
    !ts.isIdentifier(parameter) ||
    target !== `pathToFileURL(join(REPO_ROOT, ${parameter.text})).href`
  )
    return false;
  const declaration = wrapper.parent;
  if (!ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)) return false;
  const statement = declaration.parent.parent;
  if (!ts.isVariableStatement(statement) || statement.modifiers?.length) return false;
  function escapes(node) {
    if (ts.isIdentifier(node) && node.text === declaration.name.text && node !== declaration.name) {
      const use = node.parent;
      return (
        !ts.isCallExpression(use) ||
        use.expression !== node ||
        use.arguments.length !== 1 ||
        !ts.isStringLiteral(use.arguments[0]) ||
        !/^tools\/[\w/-]+\.mjs$/.test(use.arguments[0].text)
      );
    }
    return ts.forEachChild(node, escapes);
  }
  return !escapes(source);
}

// depcruise sees import("x"), but not import(("x")), import("x" as const) or a computed
// target. Fail closed on those modules and on specifiers Node can resolve differently.
function opaqueImport(file) {
  const text = readFileSync(file, "utf8");
  if (
    !/\b(?:import\s*[(/]|require|createRequire|getBuiltinModule)|%|\\(?:x|u)|file:|data:/.test(text)
  )
    return false;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  function visit(node) {
    if (
      ts.isIdentifier(node) &&
      ["createRequire", "getBuiltinModule", "require"].includes(node.text)
    )
      return true;
    const dynamic =
      ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;
    const target = dynamic ? node.arguments[0] : node.moduleSpecifier;
    if (target) {
      if (!ts.isStringLiteralLike(target)) return !dynamic || !importsTool(source, node);
      if (/%|^(file|data):/i.test(target.text)) return true;
    }
    return ts.forEachChild(node, visit);
  }
  return visit(source);
}

function* sources(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = `${directory}/${entry.name}`;
    if (entry.isDirectory() && entry.name !== "node_modules") yield* sources(file);
    if (entry.isFile() && /\.[cm]?[jt]sx?$/.test(file)) yield file;
  }
}

function decisionTargets() {
  // Only scanned repository code, Node builtins and installed packages may be reached.
  // A bridge outside those trees (or an unresolved package alias) could hide the next edge.
  const roots = ["packages", "fixtures"];
  const builtins = builtinModules.map((name) => RegExp.escape(name)).join("|");
  const paths = [
    "^packages/cli/src/decide/",
    "^(node:)?module$",
    `^(?!(?:${roots.join("|")}|node_modules)/|node:|(?:${builtins})$)`,
  ];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const file of sources(root)) {
      if (!opaqueImport(file)) continue;
      // Reachability considers other modules only, not the starting module itself.
      if (deterministic.test(file)) {
        throw new Error(`decision-isolation: ${file}: use an unencoded literal ES import`);
      }
      paths.push(`^${RegExp.escape(file)}$`);
    }
  }
  return paths;
}

// Every way an npm package can be reached, listed in the package.json or not.
const NPM_DEPENDENCY_TYPES = [
  "npm",
  "npm-dev",
  "npm-optional",
  "npm-peer",
  "npm-bundled",
  "npm-no-pkg",
  "npm-unknown",
];

/** @type {import("dependency-cruiser").IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      comment: "Circular dependencies make module boundaries meaningless.",
      from: {},
      to: { circular: true },
    },
    {
      name: "core-is-pure",
      severity: "error",
      comment: "packages/core is pure: no Node builtins. IO belongs in the calling package.",
      from: { path: "^packages/core/src" },
      to: { dependencyTypes: ["core"] },
    },
    {
      name: "core-only-zod",
      severity: "error",
      comment: "packages/core source may depend on zod only, whatever kind of npm dependency.",
      from: { path: "^packages/core/src", pathNot: "\\.test\\.ts$" },
      to: { dependencyTypes: NPM_DEPENDENCY_TYPES, pathNot: "(^|/)node_modules/zod/" },
    },
    {
      name: "core-tests-only-vitest",
      severity: "error",
      comment: "packages/core tests may depend on zod and vitest only.",
      from: { path: "^packages/core/src/.*\\.test\\.ts$" },
      to: { dependencyTypes: NPM_DEPENDENCY_TYPES, pathNot: "(^|/)node_modules/(zod|vitest)/" },
    },
    {
      name: "core-no-siblings",
      severity: "error",
      comment: "packages/core is the bottom layer and imports no other package.",
      from: { path: "^packages/core/" },
      to: { path: "^packages/(?!core/)" },
    },
    {
      name: "eslint-plugin-pure",
      severity: "error",
      comment:
        "packages/eslint-plugin runs inside ESLint and is bundled by pnpm promote: it imports only its own non-test src files, its package.json, the @aletha/core entry and eslint's types; no Node builtin, no npm package (declared, undeclared, unresolvable or by relative path), no other file (tests excepted).",
      from: { path: "^packages/eslint-plugin/src", pathNot: "\\.test\\.ts$" },
      to: {
        pathNot:
          "^packages/eslint-plugin/(src/(?!.*\\.test\\.ts$)|package\\.json$)|^packages/core/src/index\\.ts$|^@aletha/core$|(^|/)node_modules/eslint/",
      },
    },
    {
      name: "eslint-plugin-pure",
      severity: "error",
      comment:
        "packages/eslint-plugin imports eslint for its types only; ESLint passes everything else in.",
      from: { path: "^packages/eslint-plugin/src", pathNot: "\\.test\\.ts$" },
      to: { path: "(^|/)node_modules/eslint/", dependencyTypesNot: ["type-only"] },
    },
    {
      name: "verifier-pure",
      severity: "error",
      comment:
        "A verifier package (packages/verify-<stack>, #273) is bundled into the CLI and holds knowledge only: it imports only its own non-test src files and the @aletha/core entry; no Node builtin, no npm package, no other file (tests excepted).",
      from: { path: "^packages/verify-([^/]+)/src", pathNot: "\\.test\\.ts$" },
      to: {
        pathNot:
          "^packages/verify-$1/src/(?!.*\\.test\\.ts$)|^packages/core/src/index\\.ts$|^@aletha/core$",
      },
    },
    {
      name: "package-entry-only",
      severity: "error",
      comment: "Packages reach each other only through src/index.ts.",
      from: { path: "^packages/([^/]+)/" },
      to: { path: "^packages/[^/]+/src/(?!index\\.ts$)", pathNot: "^packages/$1/" },
    },
    {
      name: "cli-module-entry",
      severity: "error",
      comment:
        "Inside packages/cli, a module is reached from outside only through src/<module>/index.ts.",
      from: { path: "^packages/cli/src/([^/]+)" },
      to: { path: "^packages/cli/src/[^/]+/(?!index\\.ts$)", pathNot: "^packages/cli/src/$1/" },
    },
    {
      name: "decision-isolation",
      severity: "error",
      comment:
        "Gate, ratchet and map must not reach advisory decisions, even through helpers or the CLI package entry.",
      from: { path: deterministic.source },
      to: { path: decisionTargets(), reachable: true },
    },
    {
      name: "tracker-entry-only",
      severity: "error",
      comment:
        "The ticket tracker is reached only through its interface: trackerFor(policy) and adapterName in tools/ticket/tracker/index.mjs, plus the label migration in tools/ticket/tracker/migrate.mjs. The adapters and test stubs in that folder are private to it: import index.mjs instead (docs/architecture/ticket-tracker.md).",
      from: { pathNot: "^tools/ticket/tracker/" },
      to: { path: "^tools/ticket/tracker/(?!(index|migrate)\\.mjs$)" },
    },
    {
      name: "tools-standalone",
      severity: "error",
      comment: "Stage 0 tools never import product code (the gate never runs the code it checks).",
      from: { path: "^tools/" },
      to: { path: "^packages/" },
    },
  ],
  options: {
    tsPreCompilationDeps: true,
    // Follow exports-only workspace helpers through pnpm links, not just relative imports.
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["node", "import", "module-sync", "node-addons", "default"],
    },
    tsConfig: { fileName: "tsconfig.base.json" },
    doNotFollow: { path: "node_modules" },
  },
};
