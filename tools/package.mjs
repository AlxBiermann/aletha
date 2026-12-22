// The npm packages `aletha` and `eslint-plugin-aletha`: `node tools/package.mjs --out <dir>`.
//
// Writes each package into its own folder below `<dir>` (`<dir>/aletha/`,
// `<dir>/eslint-plugin-aletha/`), ready for `npm pack` or `npm publish`
// (docs/architecture/release.md). Each bundle is built as `pnpm promote` builds its vendored
// counterpart (`CLI_BUNDLE` and `PLUGIN_BUILD` through `buildBundle`, with the same guard), so
// neither package has a dependency; the plugin names `eslint` as its peer. Next to the CLI bundle
// lie the data folders the CLI reads relative to its own module
// (`packages/cli/src/verify-skill/template/` as `template/`: `verify new`, the generator install of
// `init`; `packages/cli/src/rules/ast-grep/` as `ast-grep/`: `aletha rules`), and the script it
// starts, `tty-holder.mjs` (`aletha drive tty`). Each package holds
// the repo's `README.md`, `LICENSE` and `NOTICE`, and a `package.json` naming exactly its entries.
// A failed build writes nothing; an existing package folder is refused, never overwritten.
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { CLI_BUNDLE, PLUGIN_BUILD, buildBundle } from "./promote.mjs";
import { ROOT } from "./lib/sh.mjs";

/** The CLI package's name on npm: no scope, the npm org `aletha` is someone else's (#651). */
export const PACKAGE = "aletha";
/** The CLI bundle's file name in the package, also its `bin`. */
export const BIN = "aletha.mjs";
/** The ESLint plugin package's name on npm, after ESLint's naming convention (#652). */
export const PLUGIN_PACKAGE = "eslint-plugin-aletha";
/** The plugin bundle's file name in its package, also its `exports`. */
export const PLUGIN_MAIN = "index.mjs";
/** Repo-relative folder copied into the CLI package as `template/`. */
const TEMPLATE = "packages/cli/src/verify-skill/template";
/** Repo-relative folder of Aletha's own ast-grep rules, copied into the CLI package as `ast-grep/`. */
const RULES = "packages/cli/src/rules/ast-grep";
/** The script that owns the terminal of an `aletha drive tty` session, copied beside the bundle. */
const HOLDER = "tty-holder.mjs";
/** Repo-relative files copied into each package as they are. */
const DOCS = ["README.md", "LICENSE", "NOTICE"];
/** The CLI package's `files`: every entry but `package.json`, which npm always packs. */
export const FILES = [BIN, HOLDER, "template", "ast-grep", ...DOCS];
/** The plugin package's `files`, likewise. */
export const PLUGIN_FILES = [PLUGIN_MAIN, ...DOCS];
const REPOSITORY = "https://github.com/AlxBiermann/aletha";
const USAGE = "usage: node tools/package.mjs --out <dir>";

/** What every manifest shares: license, Node, repository and homepage. Pure. */
const common = () => ({
  license: "Apache-2.0",
  type: "module",
  engines: { node: ">=24" },
  repository: { type: "git", url: `git+${REPOSITORY}.git` },
  homepage: `${REPOSITORY}#readme`,
});

/** The CLI package's `package.json` for the CLI `version`. Pure. */
export function manifest(version) {
  const { license, type, engines, repository, homepage } = common();
  return {
    name: PACKAGE,
    version,
    description: "Trust layer between coding harness and merge button",
    license,
    type,
    bin: { [PACKAGE]: BIN },
    files: FILES,
    engines,
    repository,
    homepage,
  };
}

/** The plugin package's `package.json` for the CLI `version`, which it shares. Pure. */
export function pluginManifest(version) {
  const { license, type, engines, repository, homepage } = common();
  return {
    name: PLUGIN_PACKAGE,
    version,
    description: "Aletha's guardrail presets for ESLint, with messages that name the fix",
    keywords: ["eslint", "eslintplugin", "eslint-plugin"],
    license,
    type,
    exports: `./${PLUGIN_MAIN}`,
    files: PLUGIN_FILES,
    peerDependencies: { eslint: ">=10" },
    engines,
    repository,
    homepage,
  };
}

/** The packages: folder name, bundle file and its mode, promote build, manifest, what is copied. */
const PACKAGES = [
  {
    name: PACKAGE,
    file: BIN,
    mode: 0o755,
    build: CLI_BUNDLE,
    manifest,
    copies: [
      { from: TEMPLATE, to: "template" },
      { from: RULES, to: "ast-grep" },
      { from: `packages/cli/src/verify/${HOLDER}`, to: HOLDER },
    ],
  },
  {
    name: PLUGIN_PACKAGE,
    file: PLUGIN_MAIN,
    build: PLUGIN_BUILD,
    manifest: pluginManifest,
    mode: 0o644,
    copies: [],
  },
];

/** The guarded bundle of `build` of the repo at `root`, built in a temp dir: `{ bytes }` or `{ error }`. */
function bundle(build, file, root) {
  const scratch = mkdtempSync(join(tmpdir(), "aletha-package-"));
  try {
    return buildBundle(build, join(scratch, file), root);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Every package's bytes: `{ built: [{ ...pkg, bytes }] }`, or `{ error }` naming the first failed entry. */
function buildAll(root) {
  const built = [];
  for (const pkg of PACKAGES) {
    const result = bundle(pkg.build, pkg.file, root);
    if (result.error !== undefined) return { error: `${pkg.build.entry}: ${result.error}` };
    built.push({ ...pkg, bytes: result.bytes });
  }
  return { built };
}

/** Writes one built package of the repo at `root` into `dir`. Dotfiles in its data folders stay out. */
function writeOne(dir, pkg, version, root) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, pkg.file), pkg.bytes, { mode: pkg.mode });
  for (const { from, to } of pkg.copies) {
    cpSync(join(root, from), join(dir, to), {
      recursive: true,
      filter: (source) => !basename(source).startsWith("."),
    });
  }
  for (const file of DOCS) cpSync(join(root, file), join(dir, file));
  writeFileSync(join(dir, "package.json"), `${JSON.stringify(pkg.manifest(version), null, 2)}\n`);
}

/** The `version` of the workspace manifest `packages/<name>/package.json` of the repo at `root`. */
const versionOf = (root, name) =>
  JSON.parse(readFileSync(join(root, "packages", name, "package.json"), "utf8")).version;

/**
 * Writes the packages of the repo at `root` into `<out>/aletha/` and `<out>/eslint-plugin-aletha/`:
 * `{ dirs, version }` (`dirs` in that order), or `{ error }` with nothing written. Both carry the
 * CLI's version; the plugin's workspace manifest must say the same, since its bundle reports that
 * one as `meta.version`, which ESLint puts into its cache key.
 */
export function writePackage(out, root = ROOT) {
  const dirs = PACKAGES.map(({ name }) => join(out, name));
  const taken = dirs.find((dir) => existsSync(dir));
  if (taken !== undefined) return { error: `${taken} exists; remove it or choose another --out` };
  const version = versionOf(root, "cli");
  const plugin = versionOf(root, "eslint-plugin");
  if (plugin !== version) {
    return {
      error: `packages/eslint-plugin/package.json: version ${plugin} is not the CLI's ${version}; set it to ${version}`,
    };
  }
  const { built, error } = buildAll(root);
  if (error !== undefined) return { error };
  built.forEach((pkg, index) => writeOne(dirs[index], pkg, version, root));
  return { dirs, version };
}

/** `--out <dir>` of `argv`, or `undefined` when it is missing or anything else is given. */
function outOf(argv) {
  const args = argv.filter((arg) => arg !== "--");
  const [flag, value] = args;
  return args.length === 2 && flag === "--out" && value !== undefined ? value : undefined;
}

/** `package --out <dir>` in the repo at `root`; returns the exit code. */
export function main(argv, root = ROOT) {
  const out = outOf(argv);
  if (out === undefined) {
    console.error(`package: ${USAGE}`);
    return 1;
  }
  const result = writePackage(resolve(out), root);
  if (result.error !== undefined) {
    console.error(`package: ${result.error}`);
    return 1;
  }
  for (const dir of result.dirs) {
    console.log(`package: wrote ${dir} (${basename(dir)} ${result.version})`);
  }
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
