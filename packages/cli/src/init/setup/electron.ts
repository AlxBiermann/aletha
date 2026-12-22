import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ELECTRON_BOUNDARIES_PATH,
  PACKAGE_MANAGERS,
  boundariesRow,
  electronBoundariesConfig,
  electronSources,
  layoutOf,
} from "@aletha/core";
import type { ElectronSources, InitialGateCheck, PackageManagerName, PathKind } from "@aletha/core";

/** An Electron repository's process boundaries: how a package's command runs there, and over what. */
export interface ElectronSetup {
  readonly exec: string;
  /** The tsconfig at the root whose `paths` dependency-cruiser follows; null when none has any. */
  readonly tsConfig: string | null;
  /** Null when the place of a process's code could not be told by its name. */
  readonly sources: ElectronSources | null;
}

/** Whether git ignores `path`: a build made it, and another clone lacks it. */
function ignored(root: string, path: string): boolean {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
  return spawnSync("git", ["check-ignore", "-q", "--", path], { cwd: root, env }).status === 0;
}

/** What is at `path` below `root` itself; a link, which is not followed, and an ignored path are nothing. */
function kindAt(root: string, path: string): PathKind {
  if (path.split("/").includes("..") || path.includes("\0")) return null;
  const stat = lstatSync(join(root, path), { throwIfNoEntry: false });
  const kind = stat?.isFile() === true ? "file" : stat?.isDirectory() === true ? "folder" : null;
  return kind !== null && ignored(root, path) ? null : kind;
}

/** Where the templates keep `paths`: electron-vite in the page's config, others in the one there is. */
const TS_CONFIGS = ["tsconfig.web.json", "tsconfig.json", "tsconfig.node.json"];

const tsConfigWithPaths = (root: string): string | null =>
  TS_CONFIGS.find(
    (path) =>
      kindAt(root, path) === "file" && /"paths"\s*:/.test(readFileSync(join(root, path), "utf8")),
  ) ?? null;

/** npx and bunx fetch a package that is not installed; told not to, a missing one is red. */
const NO_INSTALL: Readonly<Record<string, string>> = {
  npx: "npx --no --",
  bunx: "bunx --no-install",
};

export function electronSetup(
  root: string,
  manifest: unknown,
  manager: PackageManagerName,
): ElectronSetup {
  const entry: unknown =
    typeof manifest === "object" && manifest !== null ? Reflect.get(manifest, "main") : undefined;
  const { exec } = PACKAGE_MANAGERS[manager];
  return {
    exec: NO_INSTALL[exec] ?? exec,
    tsConfig: tsConfigWithPaths(root),
    sources: electronSources(typeof entry === "string" ? entry : null, (path) =>
      kindAt(root, path),
    ),
  };
}

/** The gate row and the config `init` plans for `electron`; neither without known sources. */
export function boundariesPlan(
  electron: ElectronSetup | null | undefined,
  cli: string,
): { readonly row: InitialGateCheck; readonly path: string; readonly text: string } | null {
  const sources = electron?.sources ?? null;
  if (!electron || sources === null) return null;
  const { exec, tsConfig } = electron;
  return {
    row: boundariesRow({ cli, exec, sources }),
    path: ELECTRON_BOUNDARIES_PATH,
    text: electronBoundariesConfig(layoutOf(sources), tsConfig),
  };
}

/** `dependency-cruiser` for an Electron repository whose gate has the row; nothing for any other. */
export function boundariesPackages(electron: ElectronSetup | null | undefined): string[] {
  return electron?.sources ? ["dependency-cruiser"] : [];
}

const PLACEHOLDERS: ElectronSources = {
  main: "<main folder>/",
  preload: "<preload folder>/",
  renderer: "<renderer folder>/",
  targets: ["<source folder>"],
};

/** The next step of an Electron repository whose layout `init` cannot name; none for any other. */
export function unknownLayoutStep(
  electron: ElectronSetup | null | undefined,
  cli: string,
): (readonly [string, ...string[]])[] {
  if (electron?.sources !== null) return [];
  const { exec, tsConfig } = electron;
  const alias = tsConfig === null ? "" : ` --ts-config ${tsConfig}`;
  const row = boundariesRow({ cli, exec, sources: PLACEHOLDERS });
  return [
    [
      `Electron's process boundaries are not checked: init could not tell where the code of the main process, the preload script and the page is. Install dependency-cruiser as a dev dependency, write the rules for your three paths, then add the row below to the checks of .aletha/gate.json with your folders filled in:`,
      `mkdir -p .aletha/ratchet && ${cli} gate boundaries --main '^<main folder>/' --preload '^<preload folder>/' --renderer '^<renderer folder>/'${alias} > ${ELECTRON_BOUNDARIES_PATH}`,
      JSON.stringify(row),
    ],
  ];
}
