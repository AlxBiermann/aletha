// The verdicts of the `dead-code` check (dead-code.mjs) over the module facts of
// dead-code-parse.mjs and the entry data of dead-code.json. Pure.
//
// Two sides: `prod` (every file but tests and test helpers) and `test` (`test` and `support`
// entries). A file is live when an entry of its side reaches it through imports; a production
// file only tests reach is dead. An export is live when its module uses it, a production file
// imports it (through any chain of `export … from`), or, in a test-side file, any file imports
// it. The exports of a `public` entry are read from outside the import graph (a package's API, a
// module a generated script imports by URL) and are not judged.
import { posix } from "node:path";
import { firstMatch } from "../../lib/glob.mjs";

/** The entry kinds of dead-code.json. */
export const KINDS = ["public", "script", "test", "support", "importer"];
const TEST_KINDS = ["test", "support"];
const ROOT_KINDS = { prod: ["public", "script", "importer"], test: TEST_KINDS };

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

function specsOf(fileFacts) {
  return [
    ...fileFacts.imports.map((record) => record.spec),
    ...fileFacts.reexports.map((reexport) => reexport.spec),
    ...fileFacts.stars,
  ];
}

/** The files reachable from `roots` through imports and re-exports. */
function reachable(roots, facts, resolve) {
  const seen = new Set(roots);
  const queue = [...roots];
  while (queue.length > 0) {
    const file = queue.pop();
    const targets = specsOf(facts.get(file)).map((spec) => resolve(file, spec));
    for (const target of targets.filter((t) => t !== null && !seen.has(t))) {
      seen.add(target);
      queue.push(target);
    }
  }
  return seen;
}

/** Marks uses per side: `uses[side]` maps a file to the export names that side reads. */
function useMarker(facts, resolve) {
  const uses = { prod: new Map(), test: new Map() };
  const seen = new Set();
  const mark = (file, name, side) => {
    const key = `${side}\0${file}\0${name}`;
    if (seen.has(key)) return;
    seen.add(key);
    uses[side].set(file, (uses[side].get(file) ?? new Set()).add(name));
    const fileFacts = facts.get(file);
    for (const reexport of fileFacts.reexports.filter((r) => r.as === name)) {
      const target = resolve(file, reexport.spec);
      if (target !== null) mark(target, reexport.from, side);
    }
    if (fileFacts.exports.has(name)) return;
    for (const target of fileFacts.stars.map((spec) => resolve(file, spec))) {
      if (target !== null) mark(target, name, side);
    }
  };
  const markAll = (file, side, visited = new Set()) => {
    if (visited.has(file)) return;
    visited.add(file);
    for (const name of facts.get(file).exports.keys()) mark(file, name, side);
    for (const target of facts.get(file).stars.map((spec) => resolve(file, spec))) {
      if (target !== null) markAll(target, side, visited);
    }
  };
  return { uses, mark, markAll };
}

/** Every use in the tree, per side. */
function usesOf(facts, entries, resolve) {
  const { uses, mark, markAll } = useMarker(facts, resolve);
  const markImport = (file, record, side) => {
    const target = resolve(file, record.spec);
    if (target === null) return;
    if (record.all) markAll(target, side);
    else for (const name of record.names) mark(target, name, side);
  };
  for (const [file, fileFacts] of facts) {
    const side = sideOf(file, entries);
    if (kindOf(file, entries) === "public") markAll(file, "prod");
    for (const record of fileFacts.imports) markImport(file, record, side);
  }
  return uses;
}

/** The finding for export `name` of `file`, or null when it is live. */
function exportFinding({ file, name, entry, side }, uses) {
  const usedBy = (by) => uses[by].get(file)?.has(name) === true;
  if (usedBy("prod") || (side === "test" && usedBy("test"))) return null;
  const at = `${file}:${String(entry.line)}: export ${name}`;
  return usedBy("test")
    ? `${at} is used only by tests: delete it with its tests, or use it`
    : `${at} is unused: delete it, or use it`;
}

function fileFindings(file, context) {
  const { facts, entries, reach, uses } = context;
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
        `${file}: assigns module.exports or exports.x, which dead-code cannot judge: write it as an ES module`,
      ]
    : [];
  const exports = [...fileFacts.exports]
    .filter(([, entry]) => !entry.usedLocally)
    .map(([name, entry]) => exportFinding({ file, name, entry, side }, uses));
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

/**
 * The findings, sorted: `facts` maps every analysed and importer file to its module facts,
 * `packages` a package name to its entry file, `files` lists every code file git lists.
 */
export function deadCodeFindings({ facts, data, packages, files }, dataFile) {
  const entries = data.entries;
  const resolve = resolverOf(facts, packages);
  const rootsOf = (kinds) => [...facts.keys()].filter((f) => kinds.includes(kindOf(f, entries)));
  const reach = {
    prod: reachable(rootsOf(ROOT_KINDS.prod), facts, resolve),
    test: reachable(rootsOf(ROOT_KINDS.test), facts, resolve),
  };
  const context = { facts, entries, reach, uses: usesOf(facts, entries, resolve) };
  const judged = [...facts.keys()].filter((file) => isAnalysed(file, data)).sort();
  return [
    ...dataFindings(data, files, dataFile),
    ...judged.flatMap((file) => fileFindings(file, context)),
  ];
}
