// The verdicts of the `dead-code` check (dead-code.mjs) over the module facts of
// dead-code-parse.mjs and the entry data of dead-code.json. Pure.
//
// Two sides: `prod` (every file but tests and test helpers) and `test` (`test` and `support`
// entries). A file is live when an entry of its side reaches it through imports; a production
// file only tests reach is dead. Code is live per owner (a top-level declaration, see
// dead-code-parse.mjs): the top-level statements of every reached file run, and so does whatever
// live code references, within the module and through imports and re-exports. A cycle of
// declarations nothing live reaches stays dead. An export is live when production code uses it,
// or, in a test-side file, any code does; the exports of a `public` entry are read from outside
// the import graph (a package's API, a module a generated script imports by URL), so they are
// live and not judged.
import { posix } from "node:path";
import { firstMatch } from "../../lib/glob.mjs";

/** The entry kinds of dead-code.json. */
export const KINDS = ["public", "script", "test", "support", "importer"];
const TEST_KINDS = ["test", "support"];
const ROOT_KINDS = { prod: ["public", "script", "importer"], test: TEST_KINDS };
const ROOT = "#root";

const matches = (file, glob) => firstMatch(file, [glob], { caseSensitive: true }) !== null;

/** The kind of the first entry whose glob matches `file`, or null. */
export function kindOf(file, entries) {
  return entries.find((entry) => matches(file, entry.glob))?.kind ?? null;
}

/** Whether `file` is judged: an analysed glob matches it and no skipped glob does. */
export function isAnalysed(file, data) {
  const any = (globs) => globs.some((glob) => matches(file, glob));
  return any(data.analysed) && !any(data.skipped.map((skip) => skip.glob));
}

const sideOf = (file, entries) => (TEST_KINDS.includes(kindOf(file, entries)) ? "test" : "prod");

/** Resolves a specifier of `from`: a relative path or a package name to a file with facts. */
function resolverOf(facts, packages) {
  return (from, spec) => {
    const target = spec.startsWith(".")
      ? posix.normalize(posix.join(posix.dirname(from), spec))
      : packages.get(spec);
    return target !== undefined && facts.has(target) ? target : null;
  };
}

/** Breadth-first closure of `roots` under `next(item)`. */
function closure(roots, next) {
  const seen = new Set(roots);
  const queue = [...roots];
  while (queue.length > 0) {
    for (const item of next(queue.pop())) {
      if (seen.has(item)) continue;
      seen.add(item);
      queue.push(item);
    }
  }
  return seen;
}

const nodeKey = (file, local) => `${file}\0${local}`;

/** The use graph over owners: `node(file, local)`, `allNodes(file)` and `edges(node)`. */
function useGraph(facts, resolve) {
  const node = (file, local) => nodeKey(file, facts.get(file).declarations.get(local) ?? local);
  const viaStars = (file, step) =>
    facts.get(file).stars.flatMap((spec) => {
      const target = resolve(file, spec);
      return target === null ? [] : step(target);
    });
  const exportNodes = (file, name, seen = new Set()) => {
    if (seen.has(file)) return [];
    seen.add(file);
    const entry = facts.get(file).exports.get(name);
    if (entry) return [node(file, entry.local)];
    return viaStars(file, (target) => exportNodes(target, name, seen));
  };
  const allNodes = (file, seen = new Set()) => {
    if (seen.has(file)) return [];
    seen.add(file);
    const own = [...facts.get(file).exports.values()].map((entry) => node(file, entry.local));
    return [...own, ...viaStars(file, (target) => allNodes(target, seen))];
  };
  const into = (file, spec, name) => {
    const target = resolve(file, spec);
    if (target === null) return [];
    return name === null || name === "*" ? allNodes(target) : exportNodes(target, name);
  };
  return { node, allNodes, edges: (key) => edgesOf(key, { facts, node, into }) };
}

/** What owner, import binding or re-export `key` uses. */
function edgesOf(key, { facts, node, into }) {
  const [file, local] = key.split("\0");
  const fileFacts = facts.get(file);
  if (local.startsWith("#re:")) {
    const reexport = fileFacts.reexports.find((r) => r.as === local.slice(4));
    return into(file, reexport.spec, reexport.from);
  }
  if (local.startsWith("#*"))
    return into(file, fileFacts.namespaceExports.get(local.slice(2)), null);
  const binding = fileFacts.bindings.get(local);
  if (binding) return into(file, binding.spec, binding.name);
  const owner = fileFacts.owners.get(local);
  return owner ? ownerEdges(file, owner, { fileFacts, node, into }) : [];
}

function ownerEdges(file, owner, { fileFacts, node, into }) {
  const known = (name) => fileFacts.declarations.has(name) || fileFacts.bindings.has(name);
  const member = ({ local, name }) => {
    const binding = fileFacts.bindings.get(local);
    if (binding?.name === "*") return into(file, binding.spec, name);
    return known(local) ? [node(file, local)] : [];
  };
  return [
    ...[...owner.refs].filter(known).map((name) => node(file, name)),
    ...owner.members.flatMap(member),
    ...owner.dynamics.flatMap((loaded) => into(file, loaded.spec, loaded.name)),
  ];
}

/** The finding for export `name` of `file`, or null when it is live. */
function exportFinding({ file, name, entry, side }, context) {
  const key = context.graph.node(file, entry.local);
  const live = (by) => context.live[by].has(key);
  if (live("prod") || (side === "test" && live("test"))) return null;
  const at = `${file}:${String(entry.line)}: export ${name}`;
  return live("test")
    ? `${at} is used only by tests: delete it with its tests, or use it`
    : `${at} is unused: delete it, or use it`;
}

function fileFindings(file, context) {
  const { facts, entries, reach } = context;
  const side = sideOf(file, entries);
  if (!reach.prod.has(file) && !reach.test.has(file)) {
    return [`${file}: unused file, no entry point reaches it: delete it, or import it`];
  }
  if (side === "prod" && !reach.prod.has(file)) {
    return [`${file}: only tests reach this file: delete it with its tests, or use it`];
  }
  if (kindOf(file, entries) === "public") return [];
  const fileFacts = facts.get(file);
  const commonJs = fileFacts.commonJs
    ? [
        `${file}: is CommonJS (.cjs, .cts or module.exports), which dead-code cannot judge: write it as an ES module`,
      ]
    : [];
  const exports = [...fileFacts.exports].map(([name, entry]) =>
    exportFinding({ file, name, entry, side }, context),
  );
  return [...commonJs, ...exports.filter((finding) => finding !== null)];
}

/**
 * Problems of the entry data itself, against `files` (every code file git lists): an analysed,
 * skipped or entry glob that matches no file, an `importer` entry that matches an analysed file.
 */
function dataFindings(data, files, dataFile) {
  const none = (glob) => !files.some((file) => matches(file, glob));
  const stale = [...data.analysed, ...[...data.skipped, ...data.entries].map((item) => item.glob)]
    .filter(none)
    .map((glob) => `${dataFile}: ${glob} matches no file: remove it`);
  const misplaced = data.entries
    .filter((entry) => entry.kind === "importer")
    .flatMap((entry) => files.filter((f) => matches(f, entry.glob) && isAnalysed(f, data)))
    .map((file) => `${dataFile}: importer ${file} is analysed: importers live outside it`);
  return [...stale, ...misplaced];
}

/** Reached files and live code per side. */
function liveness(facts, entries, resolve) {
  const rootsOf = (kinds) => [...facts.keys()].filter((f) => kinds.includes(kindOf(f, entries)));
  const loads = (file) =>
    facts
      .get(file)
      .specs.map((spec) => resolve(file, spec))
      .filter((target) => target !== null);
  const reach = {
    prod: closure(rootsOf(ROOT_KINDS.prod), loads),
    test: closure(rootsOf(ROOT_KINDS.test), loads),
  };
  const graph = useGraph(facts, resolve);
  const publicExports = rootsOf(["public"]).flatMap((file) => graph.allNodes(file));
  const runs = (side) => [...reach[side]].map((file) => nodeKey(file, ROOT));
  const live = {
    prod: closure([...runs("prod"), ...publicExports], graph.edges),
    test: closure(runs("test"), graph.edges),
  };
  return { reach, graph, live };
}

/**
 * The findings, sorted: `facts` maps every analysed and importer file to its module facts,
 * `packages` a package name to its entry file, `files` lists every code file git lists.
 */
export function deadCodeFindings({ facts, data, packages, files }, dataFile) {
  const entries = data.entries;
  const context = { facts, entries, ...liveness(facts, entries, resolverOf(facts, packages)) };
  const judged = [...facts.keys()].filter((file) => isAnalysed(file, data)).sort();
  return [
    ...dataFindings(data, files, dataFile),
    ...judged.flatMap((file) => fileFindings(file, context)),
  ];
}
