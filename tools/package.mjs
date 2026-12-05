// The npm package `aletha`: `node tools/package.mjs --out <dir>`.
//
// Writes the package into `<dir>/aletha/`, ready for `npm pack` or `npm publish`
// (docs/architecture/release.md). Its bundle `aletha.mjs` is built as `pnpm promote` builds
// `tools/vendor/aletha.mjs` (`CLI_BUNDLE` through `buildBundle`, with the same guard), so the
// package has no dependency. Next to it lie the template folders the CLI reads relative to its own
// module (`packages/cli/src/verify-skill/template/` as `template/`: `verify new`, the generator
// install of `init`), the repo's `README.md`, `LICENSE` and `NOTICE`, and a `package.json` naming
// exactly these entries. A failed build writes nothing; an existing `<dir>/aletha/` is refused,
// never overwritten.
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
import { CLI_BUNDLE, buildBundle } from "./promote.mjs";
import { ROOT } from "./lib/sh.mjs";

/** The package's name on npm: no scope, the npm org `aletha` is someone else's (#651). */
export const PACKAGE = "aletha";
/** The bundle's file name in the package, also its `bin`. */
export const BIN = "aletha.mjs";
/** Repo-relative folder copied into the package as `template/`. */
const TEMPLATE = "packages/cli/src/verify-skill/template";
/** Repo-relative files copied into the package as they are. */
const DOCS = ["README.md", "LICENSE", "NOTICE"];
/** The package's `files`: every entry but `package.json`, which npm always packs. */
export const FILES = [BIN, "template", ...DOCS];
const REPOSITORY = "https://github.com/AlxBiermann/aletha";
const USAGE = "usage: node tools/package.mjs --out <dir>";

/** The package's `package.json` for the CLI `version`. Pure. */
export function manifest(version) {
  return {
    name: PACKAGE,
    version,
    description: "Trust layer between coding harness and merge button",
    license: "Apache-2.0",
    type: "module",
    bin: { [PACKAGE]: BIN },
    files: FILES,
    engines: { node: ">=24" },
    repository: { type: "git", url: `git+${REPOSITORY}.git` },
    homepage: `${REPOSITORY}#readme`,
  };
}

/** The guarded CLI bundle of the repo at `root`, built in a temp dir: `{ bytes }` or `{ error }`. */
function bundle(root) {
  const scratch = mkdtempSync(join(tmpdir(), "aletha-package-"));
  try {
    return buildBundle(CLI_BUNDLE, join(scratch, BIN), root);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Writes the package of the repo at `root` into `<out>/aletha/`: `{ dir, version }`, or `{ error }`
 * with nothing written. Dotfiles in the template (a `.DS_Store` the Finder left) stay out.
 */
export function writePackage(out, root = ROOT) {
  const dir = join(out, PACKAGE);
  if (existsSync(dir)) return { error: `${dir} exists; remove it or choose another --out` };
  const cli = JSON.parse(readFileSync(join(root, "packages/cli/package.json"), "utf8"));
  const built = bundle(root);
  if (built.error !== undefined) return { error: `${CLI_BUNDLE.entry}: ${built.error}` };
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, BIN), built.bytes, { mode: 0o755 });
  cpSync(join(root, TEMPLATE), join(dir, "template"), {
    recursive: true,
    filter: (source) => !basename(source).startsWith("."),
  });
  for (const file of DOCS) cpSync(join(root, file), join(dir, file));
  writeFileSync(join(dir, "package.json"), `${JSON.stringify(manifest(cli.version), null, 2)}\n`);
  return { dir, version: cli.version };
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
  console.log(`package: wrote ${result.dir} (${PACKAGE} ${result.version})`);
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
