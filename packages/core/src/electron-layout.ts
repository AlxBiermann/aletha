// G-1 in a consumer's repository: where an Electron app keeps the code of its processes, found by
// name, and the dependency-cruiser config and gate row `aletha init` writes for it. The config is
// `electronBoundaries` rendered as data, so it loads without `@aletha/core`.
// docs/architecture/module-map.md, "Electron's process boundaries".
import { electronBoundaries } from "./electron-boundaries.ts";
import type { ElectronLayout } from "./electron-boundaries.ts";
import type { InitialGateCheck } from "./init-gate-builtins.ts";

/** The dependency-cruiser config of the `boundaries` row, under the protected `.aletha/ratchet/`. */
export const ELECTRON_BOUNDARIES_PATH = ".aletha/ratchet/dependency-cruiser.cjs";

/** What is at a repo-relative path of the repository. */
export type PathKind = "file" | "folder" | null;

/** Where the code of each process lives: a file, or a folder with a trailing `/`. */
export interface ElectronSources {
  readonly main: string;
  readonly preload: string;
  readonly renderer: string;
  readonly shared?: string;
  /** What dependency-cruiser is run over: the folder that holds them all, else each of them. */
  readonly targets: readonly string[];
}

const EXTENSIONS = ["js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx"];
/** The folders the templates of electron-vite and Electron Forge keep their sources in. */
const SOURCE_FOLDERS = ["src/", "app/", "electron/", ""];

type Look = (path: string) => PathKind;

/** The one folder or file `<base><role>`; null for none, or for more than one. */
function sourceOf(base: string, role: string, look: Look): string | null {
  const folder = look(`${base}${role}`) === "folder" ? [`${base}${role}/`] : [];
  const files = EXTENSIONS.map((extension) => `${base}${role}.${extension}`);
  const found = [...folder, ...files.filter((path) => look(path) === "file")];
  return found.length === 1 ? (found[0] ?? null) : null;
}

/** The sources below `base`, with the main process's code given or by its name; null when one is missing. */
function sourcesAt(base: string, look: Look, entry?: string): ElectronSources | null {
  const main = entry ?? sourceOf(base, "main", look);
  const preload = sourceOf(base, "preload", look);
  const renderer = sourceOf(base, "renderer", look);
  if (main === null || preload === null || renderer === null) return null;
  const shared = look(`${base}shared`) === "folder" ? { shared: `${base}shared/` } : {};
  const roles = { main, preload, renderer, ...shared };
  return { ...roles, targets: base === "" ? Object.values(roles) : [base.slice(0, -1)] };
}

/** The sources next to the `main` entry of `package.json`, when that is a source file itself. */
function sourcesOfEntry(entry: string, look: Look): ElectronSources | null {
  const path = entry.replace(/^(?:\.\/)+/, "");
  if (look(path) !== "file") return null;
  const folder = path.slice(0, path.lastIndexOf("/") + 1);
  const inMain = /^((?:.*\/)?)main\/$/.exec(folder);
  return inMain === null ? sourcesAt(folder, look, path) : sourcesAt(inMain[1] ?? "", look, folder);
}

/**
 * Where the processes' code is: next to the `main` entry of `package.json` when that names a
 * source file, else in the one source folder of the common templates that has all three of
 * `main`, `preload` and `renderer`, each a folder or a file. Null when that leaves a doubt: a
 * layout is never guessed.
 */
export function electronSources(entry: string | null, look: Look): ElectronSources | null {
  const named = entry === null ? null : sourcesOfEntry(entry, look);
  if (named !== null) return named;
  const found = SOURCE_FOLDERS.flatMap((base) => sourcesAt(base, look) ?? []);
  return found.length === 1 ? (found[0] ?? null) : null;
}

/** The pattern that matches `path`, a file or everything below a folder. */
function patternOf(path: string): string {
  const literal = path.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  return path.endsWith("/") ? `^${literal}` : `^${literal}$`;
}

/** The layout of `sources` as `electronBoundaries` and `aletha gate boundaries` take it. */
export function layoutOf({ main, preload, renderer, shared }: ElectronSources): ElectronLayout {
  return {
    main: patternOf(main),
    preload: patternOf(preload),
    renderer: patternOf(renderer),
    ...(shared === undefined ? {} : { shared: patternOf(shared) }),
  };
}

/** The column Prettier breaks a line after, by default. */
const WIDTH = 80;
/** The longest key, with its colon, after which Prettier leaves a long string on the line. */
const SHORT_KEY = 5;

/**
 * `value` as JavaScript the way Prettier's defaults leave it, `lead` being what stands before it
 * on its line: an object on one line per key, an array on one line while it fits, and a string
 * that does not fit after a key of five letters or more on the next line.
 */
function literal(value: unknown, indent: string, lead: string): string {
  const inner = `${indent}  `;
  if (Array.isArray(value)) {
    const flat = `[${value.map((item) => JSON.stringify(item)).join(", ")}]`;
    const short = value.every((item) => typeof item !== "object");
    if (short && lead.length + flat.length < WIDTH) return flat;
    const items = value.map((item) => `${inner}${literal(item, inner, inner)},\n`);
    return `[\n${items.join("")}${indent}]`;
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value).map(([key, item]) => {
      const start = `${inner}${key}: `;
      return `${start}${literal(item, inner, start)},\n`;
    });
    return `{\n${entries.join("")}${indent}}`;
  }
  const text = JSON.stringify(value);
  const long = typeof value === "string" && lead.length + text.length >= WIDTH;
  return long && lead.trim().length > SHORT_KEY ? `\n${inner}${text}` : text;
}

/**
 * The text of a dependency-cruiser config that holds the rules of `electronBoundaries` for
 * `layout`, and nothing to load: `electron` counts as built in, so a type-only import of it is
 * seen as one where the app's dependencies are not installed. Throws an `ElectronBoundariesError` for a layout it refuses.
 */
export function electronBoundariesConfig(layout: ElectronLayout): string {
  const config = {
    forbidden: electronBoundaries(layout),
    options: {
      builtInModules: { add: ["electron"] },
      doNotFollow: { path: "node_modules" },
      tsPreCompilationDeps: true,
    },
  };
  return [
    "// Electron's process boundaries. Changed the layout? Write this file again with",
    "// `aletha gate boundaries --main <regex> --preload <regex> --renderer <regex>`.",
    `module.exports = ${literal(config, "", "module.exports = ")};`,
    "",
  ]
    .join("\n")
    .replaceAll(": \n", ":\n");
}

const shellWord = (word: string): string =>
  /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;

/** What the `boundaries` row needs of the repository. */
export interface BoundariesRowInput {
  /** The Aletha CLI, for example `pnpm exec aletha`. */
  readonly cli: string;
  /** The repository's dependency-cruiser, for example `pnpm exec dependency-cruiser`. */
  readonly depcruise: string;
  readonly sources: ElectronSources;
}

/**
 * The gate row `boundaries`: dependency-cruiser with the written config over the sources. Red
 * too when a process's code is gone from the place its rules name, or when no module was
 * cruised: rules that match nothing would pass. dependency-cruiser exits with the number of
 * violations, which a shell cuts to 8 bits, so its closing line decides, not the exit code alone.
 */
export function boundariesRow({ cli, depcruise, sources }: BoundariesRowInput): InitialGateCheck {
  const { main, preload, renderer, shared, targets } = sources;
  const paths = [main, preload, renderer, ...(shared === undefined ? [] : [shared])];
  const words = (list: readonly string[]) => list.map(shellWord).join(" ");
  const cruise = `${depcruise} --config ${ELECTRON_BOUNDARIES_PATH} --output-type err-long ${words(targets)}`;
  return {
    id: "boundaries",
    run: `ls -d ${words(paths)} > /dev/null && { out=$(${cruise}); code=$?; printf '%s\\n' "$out"; [ "$code" -eq 0 ] && printf '%s\\n' "$out" | grep -Eq 'no dependency violations found \\([1-9][0-9]* modules'; }`,
    phase: "static",
    group: "guardrails",
    fix: `each crossing names its rule, why, and after \`Fix:\` what to do: move that import, never the rule; dependency-cruiser did not run: install \`dependency-cruiser\` as a dev dependency; the code of a process moved: write ${ELECTRON_BOUNDARIES_PATH} again with \`${cli} gate boundaries --main <regex> --preload <regex> --renderer <regex>\` and change the paths of this row`,
  };
}
