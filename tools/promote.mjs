// Stage 1 promote: `pnpm promote [--check [--lagging]]`.
//
// Bundles each product package the gate runs into a single ESM file under `tools/vendor/`, every
// dependency inlined, which the gate loads instead of the `packages/` sources it judges: the CLI
// (`packages/cli/src/bin.ts` into `tools/vendor/aletha.mjs`) and the ESLint plugin
// (`packages/eslint-plugin/src/index.ts` into `tools/vendor/eslint-plugin.mjs`). The bundler is the
// rolldown that `pnpm-lock.yaml` pins, run through its binary with every option on the command line:
// no bundler config file is read, and each tsconfig is named explicitly (protected) instead of being
// discovered. Same sources and lockfile, same bytes, on every platform: `--check` builds every
// bundle into a temp directory, writes nothing, and exits 1 naming each committed bundle that
// differs from that build; with `--lagging` it builds the sources the branch promoted, not newer
// ones a merge of `main` brought (promote-lagging.mjs). The bundles change only in a human-merged
// PR, since `tools/` is protected; a package change without a promote leaves the gate on the
// promoted version. Every build passes a guard (`foreignImports`) that refuses a load of anything
// but a Node builtin and the one admitted import, and code that compiles text or starts Node with
// another script but the admitted lines (promote-code.mjs); it tells code from string and template
// literal text with the TypeScript parser (promote-parse.mjs).
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { COMMENT_LINE, codeRuns } from "./promote-code.mjs";
import {
  laggingSources,
  movedDependencies,
  sourceTree,
  unlockedDependencies,
} from "./promote-lagging.mjs";
import { literalSpans, loadTypescript, spanAt } from "./promote-parse.mjs";
import { ROOT, run } from "./lib/sh.mjs";

/** Repo-relative path of the promoted CLI; the gate's Stage 1 checks run it. */
export const BUNDLE = "tools/vendor/aletha.mjs";
/** Repo-relative path of the promoted ESLint plugin; a static check's ESLint config loads it. */
export const PLUGIN_BUNDLE = "tools/vendor/eslint-plugin.mjs";
/**
 * The CLI build: `{ path, entry, tsconfig }`, repo-relative. `tools/package.mjs` builds the npm
 * package's bundle with it through `buildBundle`, so both are the same bytes.
 */
export const CLI_BUNDLE = Object.freeze({
  path: BUNDLE,
  entry: "packages/cli/src/bin.ts",
  tsconfig: "packages/cli/tsconfig.json",
});
/**
 * The ESLint plugin build: `{ path, entry, tsconfig }`, repo-relative. `tools/package.mjs` builds
 * the npm package's plugin bundle with it through `buildBundle`, so both are the same bytes.
 */
export const PLUGIN_BUILD = Object.freeze({
  path: PLUGIN_BUNDLE,
  entry: "packages/eslint-plugin/src/index.ts",
  tsconfig: "packages/eslint-plugin/tsconfig.json",
});
/** Every bundle `promote` builds, in this order: `{ path, entry, tsconfig }`, repo-relative. */
export const BUNDLES = [CLI_BUNDLE, PLUGIN_BUILD];
const USAGE = "usage: pnpm promote [--check [--lagging]]";

// Each pattern consumes only where its candidate starts and looks ahead for the rest, so every
// start is tried on its own: a candidate dropped as literal text cannot swallow the code after it.
// A statement's lookahead captures its whole text, too.
const STATEMENTS = [
  /^(?=((?:import|export)\s[^;]*?\sfrom\s*["']([^"']+)["']))/gm,
  /^(?=(import\s*["']([^"']+)["']))/gm,
];
const DYNAMIC_LOAD = /\b(import|require|__require)(?=\s*\(\s*(?:(["'`])([^"'`\n]*)\2\s*\))?)/g;
const CREATE_REQUIRE = /\bcreateRequire\b/g;
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * The one dynamic import a bundle may hold: `aletha verify host` loading a verify skill's
 * `app.mjs` and drivers (docs/architecture/promote.md, "The one admitted import"). It is admitted
 * only on a line that rolldown's source map attributes to `source` alone, only with exactly this
 * text, and only when it is the one dynamic load from `source` in the whole bundle. The source map
 * is the bundler's record of its module graph; a module comment (`// <path>`) is not, since any
 * file can print one through a template literal or a doc comment.
 */
export const ADMITTED_IMPORT = Object.freeze({
  source: "packages/cli/src/verify-skill/host.ts",
  line: "return await import(pathToFileURL(join(spec.skill, file)).href);",
});

/** The integers of one base64 VLQ source-map segment. Pure. */
function vlq(segment) {
  const values = [];
  let value = 0;
  let shift = 0;
  for (const char of segment) {
    const digit = BASE64.indexOf(char);
    value += (digit & 31) * 2 ** shift;
    shift += 5;
    if (digit & 32) continue;
    values.push(value % 2 === 1 ? -(value - 1) / 2 : value / 2);
    value = 0;
    shift = 0;
  }
  return values;
}

/**
 * For each generated line of a source map's `mappings`, the `sources` its segments map to, sorted
 * and without repeats; `[]` for a line without a mapped segment. Pure.
 */
export function lineSources({ mappings, sources }) {
  let source = 0;
  return mappings.split(";").map((line) => {
    const found = new Set();
    for (const segment of line.split(",")) {
      const values = vlq(segment);
      if (values.length < 4) continue;
      source += values[1];
      found.add(sources[source]);
    }
    return [...found].sort();
  });
}

/** The offset in the whole text at which each of `lines` starts. Pure. */
function lineStarts(lines) {
  let offset = 0;
  return lines.map((line) => {
    const start = offset;
    offset += line.length + 1;
    return start;
  });
}

/**
 * Every `import(…)`, `require(…)` and `__require(…)` on a code line, but of a `node:` literal,
 * with the offset where it starts.
 */
function dynamicLoads(lines, starts) {
  return lines.flatMap((line, i) => {
    if (COMMENT_LINE.test(line)) return [];
    return [...line.matchAll(DYNAMIC_LOAD)]
      .filter(([, , , literal]) => !literal?.startsWith("node:"))
      .map(({ 1: fn, 3: literal, index }) => ({
        index: i,
        offset: starts[i] + index,
        found: `${fn}(${literal === undefined ? "<expression>" : literal}) on line ${i + 1}`,
      }));
  });
}

/** `createRequire on line <n>` for each code line with a `createRequire` outside `spans`. */
function createRequires(lines, starts, spans) {
  return lines.flatMap((line, i) => {
    if (COMMENT_LINE.test(line)) return [];
    const code = [...line.matchAll(CREATE_REQUIRE)].some(
      ({ index }) => spanAt(spans, starts[i] + index) === -1,
    );
    return code ? [`createRequire on line ${i + 1}`] : [];
  });
}

/**
 * The dynamic loads `ADMITTED_IMPORT` does not cover: all of `loads`, except the one load on a
 * line that `sourcesOf` attributes to `ADMITTED_IMPORT.source` alone and whose text is
 * `ADMITTED_IMPORT.line`, when it is the only load attributed to that source. Pure.
 */
function unadmitted(loads, lines, sourcesOf) {
  const fromHost = loads.filter(({ index }) => {
    const sources = sourcesOf[index] ?? [];
    return sources.length === 1 && sources[0] === ADMITTED_IMPORT.source;
  });
  const [only] = fromHost;
  const admitted =
    fromHost.length === 1 &&
    only !== undefined &&
    lines[only.index]?.trim() === ADMITTED_IMPORT.line;
  return admitted ? loads.filter((load) => load !== only) : loads;
}

/**
 * The first line of the bundle built from `entry` (`packages/<name>/…`): the package it comes from
 * and how to verify it. Pure.
 */
export function banner(entry) {
  const source = entry.split("/").slice(0, 2).join("/");
  return `// Generated by \`pnpm promote\` from ${source}; do not edit. Verify: \`pnpm promote --check\`.`;
}

/**
 * What a bundle would load from outside itself, sorted: the specifier of every `import … from`,
 * `import "x"` and `export … from` statement at the start of a line (where rolldown hoists
 * externals) that is not a Node builtin (`node:` prefix), and every `import(…)`, `require(…)`,
 * `__require(…)` or `createRequire` on a code line whose argument is not a `node:` string literal
 * (`import(<expression>) on line 12`), but the one `ADMITTED_IMPORT`. `sourcesOf` (`lineSources`
 * of the bundle's source map, repo-relative) tells which module each line comes from; without it
 * nothing is admitted. Comment lines (`* @typedef { import("./x.js") }`) do not count. Text in
 * `spans` (`literalSpans` of the bundle: string and template literal tokens) is no load: a
 * statement whose whole text lies in one span, and a dynamic load or `createRequire` that starts
 * in one (its `(` then lies in the same span, since only whitespace may come between), do not
 * count either. The admitted import is judged before, on every match, as without spans. Then the
 * code forms of `codeRuns` (`Function on line 12`, …), but the `ADMITTED_CODE` lines. Empty means
 * the bundle loads only Node builtins and the admitted import, and runs only admitted code. Pure.
 */
export function foreignImports(code, sourcesOf = [], spans = []) {
  const inText = (start, end) => {
    const span = spanAt(spans, start);
    return span !== -1 && span === spanAt(spans, end - 1);
  };
  const statements = STATEMENTS.flatMap((pattern) =>
    [...code.matchAll(pattern)]
      .filter(({ index, 1: text }) => !inText(index, index + text.length))
      .map((m) => m[2]),
  );
  const found = statements.filter((specifier) => !specifier.startsWith("node:"));
  const lines = code.split("\n");
  const starts = lineStarts(lines);
  for (const load of unadmitted(dynamicLoads(lines, starts), lines, sourcesOf)) {
    if (spanAt(spans, load.offset) === -1) found.push(load.found);
  }
  found.push(...createRequires(lines, starts, spans), ...codeRuns(lines, starts, spans, sourcesOf));
  return [...new Set(found)].sort();
}

/**
 * rolldown's output minus its progress lines (`[log] …`, `[success] …`, blank): what remains is a
 * warning. Pure.
 */
export function rolldownWarnings(out) {
  return out
    .split("\n")
    .filter((line) => line.trim() !== "" && !/^\[(log|success)\]/.test(line))
    .join("\n");
}

/**
 * Makes the bundle's module comments (`// <path>`, one per inlined module, relative to the repo
 * root) independent of where `node_modules` lives: a store path reached through a linked
 * `node_modules` outside the repo (`// ../../…/node_modules/.pnpm/x@1/…`) becomes
 * `// node_modules/.pnpm/x@1/…`, as in a regular install. Returns `{ code, outside }`, `outside`
 * listing module comments that still leave the repo. Pure.
 */
export function canonicalModulePaths(code) {
  const canonical = code.replace(
    /^\/\/ (?:\.\.\/)+[^\n]*?\/(node_modules\/\.pnpm\/[^\n]*)$/gm,
    "// $1",
  );
  const outside = [...canonical.matchAll(/^\/\/ ((?:\.\.\/|\/)[^\n]*)$/gm)].map((m) => m[1]);
  return { code: canonical, outside };
}

function describe(bytes) {
  const sha = createHash("sha256").update(bytes).digest("hex");
  return `${bytes.length} bytes, sha256 ${sha}`;
}

function rolldownVersion(root) {
  const manifest = join(root, "node_modules", "rolldown", "package.json");
  return existsSync(manifest) ? JSON.parse(readFileSync(manifest, "utf8")).version : null;
}

/**
 * The codes of a path lookup that cannot resolve the path: missing, not a directory, a link loop,
 * no access, too long, or a name no file can have (a NUL byte, as in a bundler's virtual module).
 */
const UNRESOLVED = new Set([
  "ENOENT",
  "ENOTDIR",
  "ELOOP",
  "EACCES",
  "ENAMETOOLONG",
  "ERR_INVALID_ARG_VALUE",
]);

/**
 * `path` with its links resolved, or `path` itself when its lookup fails with a code of
 * `UNRESOLVED`; any other failure propagates.
 */
function real(path) {
  try {
    return realpathSync(path);
  } catch (error) {
    if (!UNRESOLVED.has(error.code)) throw error;
    return path;
  }
}

/**
 * `lineSources` of the hidden source map rolldown wrote beside `outFile`, each source relative to
 * the repo at `root` (both sides real paths, as rolldown resolves modules); `[]` without a map.
 */
function sourcesByLine(outFile, root) {
  const file = `${outFile}.map`;
  if (!existsSync(file)) return [];
  const map = JSON.parse(readFileSync(file, "utf8"));
  const base = real(root);
  const sources = map.sources.map((source) =>
    relative(base, real(resolve(dirname(outFile), source))),
  );
  return lineSources({ mappings: map.mappings, sources });
}

/**
 * Why the guard refuses the built `code` (`<outFile>` of the repo at `root`), parsed with the
 * TypeScript module `ts`: the first syntax error, or every foreign load; `undefined` for none.
 */
function refusal(code, outFile, root, ts) {
  const parsed = literalSpans(ts, code);
  if (parsed.error !== undefined) return parsed.error;
  const foreign = foreignImports(code, sourcesByLine(outFile, root), parsed.spans);
  if (foreign.length > 0) return `the bundle loads code from outside itself: ${foreign.join(", ")}`;
  return undefined;
}

/**
 * Builds `bundle` (an entry of `BUNDLES`) of the repo at `root` via `outFile`, with a hidden source
 * map beside it (`<outFile>.map`; the bundle's bytes do not mention it), which tells
 * `foreignImports` which module each line comes from, and judges it with the TypeScript parser of
 * the repo (`refusal`); returns `{ error }` or `{ bytes }`.
 */
export function buildBundle(bundle, outFile, root) {
  const bin = join(root, "node_modules", ".bin", "rolldown");
  if (!existsSync(bin)) return { error: `${bin} not found; run \`pnpm install\`` };
  const { ts, error } = loadTypescript(root);
  if (error !== undefined) return { error };
  const args = [bundle.entry, "--file", outFile, "--format", "esm", "--platform", "node"];
  const options = ["--tsconfig", bundle.tsconfig, "--banner", banner(bundle.entry)];
  const map = ["--sourcemap", "hidden"];
  const result = run(bin, [...args, ...options, ...map, "--logLevel", "warn"], {
    cwd: root,
    env: { NO_COLOR: "1", FORCE_COLOR: "0" },
  });
  if (result.code !== 0 || !existsSync(outFile)) {
    return { error: `rolldown failed (exit ${result.code}):\n${result.out.trim()}` };
  }
  // rolldown keeps an unresolved import as an external and exits 0; any warning means the bundle
  // is not what the sources say.
  const warnings = rolldownWarnings(result.out);
  if (warnings !== "") return { error: `rolldown warned:\n${warnings}` };
  const { code, outside } = canonicalModulePaths(readFileSync(outFile, "utf8"));
  if (outside.length > 0) {
    return { error: `module paths outside the repo:\n  ${outside.join("\n  ")}` };
  }
  const refused = refusal(code, outFile, root, ts);
  if (refused !== undefined) return { error: refused };
  return { bytes: Buffer.from(code, "utf8") };
}

/**
 * Builds every bundle into `scratch`: `{ built: [{ ...bundle, bytes }] }`, or `{ errors }` with one
 * message per bundle that failed, each naming the bundle.
 */
function buildAll(scratch, root) {
  const built = [];
  const errors = [];
  for (const bundle of BUNDLES) {
    const result = buildBundle(bundle, join(scratch, basename(bundle.path)), root);
    if (result.error) errors.push(`${bundle.path}: ${result.error}`);
    else built.push({ ...bundle, bytes: result.bytes });
  }
  return errors.length > 0 ? { errors } : { built };
}

/**
 * `--check`: compares each fresh build with its committed bundle; returns the exit code. `commit`
 * is the source commit `--lagging` built.
 */
function checkAll(built, root, via, commit) {
  let differs = 0;
  for (const { path, entry, bytes } of built) {
    const target = join(root, path);
    const committed = existsSync(target) ? readFileSync(target) : null;
    if (committed !== null && committed.equals(bytes)) {
      console.log(`promote: ${path} is up to date (${describe(bytes)}; ${via})`);
      continue;
    }
    differs += 1;
    console.error(`promote: ${path} differs from a fresh build of ${entry} (${via})`);
    console.error(`  committed: ${committed === null ? "missing" : describe(committed)}`);
    console.error(`  fresh:     ${describe(bytes)}`);
    const moved =
      commit === undefined || committed === null
        ? null
        : movedDependencies(root, commit, committed.toString("utf8"), bytes.toString("utf8"));
    if (moved !== null) console.error(`  ${moved}`);
    console.error("  fix: run `pnpm promote` and commit the bundle in a promote PR");
  }
  return differs > 0 ? 1 : 0;
}

/** Writes every fresh build over its committed bundle; returns the exit code. */
function writeAll(built, root, via) {
  for (const { path, bytes } of built) {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
    console.log(`promote: wrote ${path} (${describe(bytes)}; ${via})`);
  }
  return 0;
}

const FLAGS = ["--check", "--lagging", "--"];

/** The first argument `promote` does not take; `--lagging` counts as one without `--check`. */
function unknownArgument(argv) {
  if (argv.includes("--lagging") && !argv.includes("--check")) return "--lagging";
  return argv.find((arg) => !FLAGS.includes(arg));
}

function failed(errors) {
  for (const error of errors) console.error(`promote: ${error}`);
  return 1;
}

/** One message per bundle in `built` that inlines a package `commit`'s lockfile resolves otherwise. */
function unlockedErrors(built, root, commit) {
  return built.flatMap(({ path, bytes }) => {
    const names = unlockedDependencies(root, commit, bytes.toString("utf8"));
    if (names.length === 0) return [];
    return [
      `${path} inlines ${names.join(", ")}, which pnpm-lock.yaml of ${commit} does not resolve as HEAD does`,
    ];
  });
}

/** `--check --lagging`: compares the committed bundles with builds of the branch's own sources. */
function checkLagging(scratch, root, via) {
  const { commits, error } = laggingSources(root);
  if (error !== undefined) return failed([error]);
  for (const commit of commits) {
    const { built, errors } = buildAll(scratch, sourceTree(root, commit, scratch));
    if (errors) return failed([...errors, `the sources are those of ${commit}`]);
    const code = checkAll(built, root, `sources of ${commit}, ${via}`, commit);
    if (code !== 0) return code;
    const unlocked = unlockedErrors(built, root, commit);
    if (unlocked.length > 0) return failed(unlocked);
  }
  return 0;
}

/**
 * `promote [--check [--lagging]]` in the repo at `root`; returns the exit code. Every bundle is
 * built before any is written, so a failed build writes nothing.
 */
export function main(argv, root = ROOT) {
  const unknown = unknownArgument(argv);
  if (unknown !== undefined) return failed([`unknown argument "${unknown}"; ${USAGE}`]);
  const via = `rolldown ${rolldownVersion(root) ?? "(unknown version)"}`;
  const scratch = mkdtempSync(join(tmpdir(), "aletha-promote-"));
  try {
    if (argv.includes("--lagging")) return checkLagging(scratch, root, via);
    const { built, errors } = buildAll(scratch, root);
    if (errors) return failed(errors);
    return argv.includes("--check") ? checkAll(built, root, via) : writeAll(built, root, via);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
