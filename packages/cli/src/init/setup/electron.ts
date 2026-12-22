import { lstatSync } from "node:fs";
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

/** An Electron repository's process boundaries: how dependency-cruiser runs there, and over what. */
export interface ElectronSetup {
  readonly depcruise: string;
  /** Null when the place of a process's code could not be told by its name. */
  readonly sources: ElectronSources | null;
}

/** What is at `path` below `root` itself; a link, which is not followed, is nothing. */
function kindAt(root: string, path: string): PathKind {
  if (path.split("/").includes("..") || path.includes("\0")) return null;
  const stat = lstatSync(join(root, path), { throwIfNoEntry: false });
  if (stat?.isFile() === true) return "file";
  return stat?.isDirectory() === true ? "folder" : null;
}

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
    depcruise: `${NO_INSTALL[exec] ?? exec} dependency-cruiser`,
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
  if (electron == null || electron.sources === null) return null;
  const { depcruise, sources } = electron;
  return {
    row: boundariesRow({ cli, depcruise, sources }),
    path: ELECTRON_BOUNDARIES_PATH,
    text: electronBoundariesConfig(layoutOf(sources)),
  };
}

/** `dependency-cruiser` for an Electron repository whose gate has the row; nothing for any other. */
export function boundariesPackages(electron: ElectronSetup | null | undefined): string[] {
  return electron?.sources == null ? [] : ["dependency-cruiser"];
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
  if (electron == null || electron.sources !== null) return [];
  const { depcruise } = electron;
  const row = boundariesRow({ cli, depcruise, sources: PLACEHOLDERS });
  return [
    [
      `Electron's process boundaries are not checked: init could not tell where the code of the main process, the preload script and the page is. Install dependency-cruiser as a dev dependency, write the rules for your three paths, then add the row below to the checks of .aletha/gate.json with your folders filled in:`,
      `mkdir -p .aletha/ratchet && ${cli} gate boundaries --main '^<main folder>/' --preload '^<preload folder>/' --renderer '^<renderer folder>/' > ${ELECTRON_BOUNDARIES_PATH}`,
      JSON.stringify(row),
    ],
  ];
}
