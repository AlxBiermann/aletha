// Gate check `dead-code` (#114): unused files and unused exports in `packages/` and `tools/`.
// Each module of the judged tree is read with the TypeScript parser of the judged tree's
// `node_modules` (syntax only: no program, no type checker, nothing of the tree runs; the same
// trust as the `tsc` the `typecheck` check runs), and the import graph is built here
// (dead-code-parse.mjs, dead-code-graph.mjs). What runs on its own, so nothing has to import it,
// is data: `DATA_FILE`, protected, one glob, kind and reason per entry. Phase `static`.
// A false positive is fixed in that data, never by a comment in the code. The `dead-code` row of
// `.aletha/gate.json` runs this file of the judge (`$ALETHA_GATE_JUDGE`, #394), Stage 0's check
// before. Usage: node tools/gate/checks/dead-code.mjs --root <dir>
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, posix } from "node:path";
import { KINDS, deadCodeFindings, isAnalysed, kindOf } from "./dead-code-graph.mjs";
import { moduleFacts } from "./dead-code-parse.mjs";
import { checkRow, main } from "./tool.mjs";
import { committablePaths } from "../../lib/git.mjs";
import { ROOT } from "../../lib/sh.mjs";

/** The entry data, relative to the judged tree; protected by `tools/**`. */
export const DATA_FILE = "tools/gate/checks/dead-code.json";
// Every JS and TS extension, as `gate:ratchet` judges them, so code cannot move out of reach.
const CODE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const PACKAGE_MANIFEST = /^packages\/[^/]+\/package\.json$/;
const DATA_KEYS = ["analysed", "skipped", "entries"];

const isText = (value) => typeof value === "string" && value.trim() !== "";

/** Problems of the list item `item` at path `at`: each of `fields` must be a non-empty string. */
function itemProblems(item, at, fields) {
  if (item === null || typeof item !== "object" || Array.isArray(item))
    return [`${at}: not an object`];
  return fields.filter((field) => !isText(item[field])).map((field) => `${at}.${field}: missing`);
}

function listProblems(data) {
  const lists = DATA_KEYS.filter((key) => Array.isArray(data[key]));
  if (lists.length < DATA_KEYS.length) return [`needs the lists ${DATA_KEYS.join(", ")}`];
  return [
    ...(data.analysed.length === 0 ? ["analysed: empty; name the globs to judge"] : []),
    ...data.analysed.filter((glob) => !isText(glob)).map(() => "analysed: a glob is not a string"),
    ...data.skipped.flatMap((item, i) =>
      itemProblems(item, `skipped.${String(i)}`, ["glob", "reason"]),
    ),
    ...data.entries.flatMap((item, i) =>
      itemProblems(item, `entries.${String(i)}`, ["glob", "kind", "reason"]),
    ),
    ...data.entries
      .filter((entry) => isText(entry?.kind) && !KINDS.includes(entry.kind))
      .map(
        (entry) => `entry ${String(entry.glob)}: kind ${entry.kind}; valid: ${KINDS.join(", ")}`,
      ),
  ];
}

/** The entry data of `text`: `{ data }`, or `{ error }` naming each problem. Pure. */
export function parseData(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return { error: `${DATA_FILE}: not JSON: ${error.message}` };
  }
  const problems =
    data !== null && typeof data === "object" ? listProblems(data) : ["not an object"];
  return problems.length === 0
    ? { data }
    : { error: problems.map((problem) => `${DATA_FILE}: ${problem}`).join("\n") };
}

/** Package name → its entry file (`exports["."]`), from the manifests among `paths`. */
function packageEntries(paths, readText) {
  const entries = new Map();
  for (const manifest of paths.filter((path) => PACKAGE_MANIFEST.test(path))) {
    const { name, exports } = JSON.parse(readText(manifest));
    const main = typeof exports === "object" && exports !== null ? exports["."] : exports;
    if (typeof name === "string" && typeof main === "string") {
      entries.set(name, posix.normalize(posix.join(posix.dirname(manifest), main)));
    }
  }
  return entries;
}

/**
 * The findings for the tree `paths` (repo-relative, every path git would commit that exists),
 * read through `readText(path)`, judged with entry data `data` and the TypeScript module `ts`.
 */
export function findDeadCode({ ts, paths, readText, data }) {
  const files = paths.filter((path) => CODE.test(path));
  const read = files.filter(
    (file) => isAnalysed(file, data) || kindOf(file, data.entries) === "importer",
  );
  const facts = new Map(read.map((file) => [file, moduleFacts(ts, file, readText(file))]));
  const packages = packageEntries(paths, readText);
  return deadCodeFindings({ facts, data, packages, files }, DATA_FILE);
}

/** The judged tree's TypeScript: `{ ts }`, or `{ error }` naming the install to run. */
function loadTypescript(root) {
  const path = join(root, "node_modules", "typescript");
  try {
    return { ts: createRequire(import.meta.url)(path) };
  } catch (error) {
    return {
      error: `${path} cannot be loaded (${error.code ?? error.message}); run \`pnpm install\` in ${root}`,
    };
  }
}

export function check(root = ROOT) {
  const dataPath = join(root, DATA_FILE);
  if (!existsSync(dataPath)) return { status: "fail", output: `${DATA_FILE} not found in ${root}` };
  const { data, error } = parseData(readFileSync(dataPath, "utf8"));
  if (error) return { status: "fail", output: error };
  const { ts, error: tsError } = loadTypescript(root);
  if (tsError) return { status: "fail", output: tsError };
  const paths = committablePaths(root).filter((path) => existsSync(join(root, path)));
  const readText = (path) => readFileSync(join(root, path), "utf8");
  const findings = findDeadCode({ ts, paths, readText, data });
  return findings.length === 0
    ? { status: "pass", output: "no unused file or export" }
    : { status: "fail", output: findings.join("\n") };
}

if (import.meta.main) main("dead-code.mjs", checkRow(check));
