import { z } from "zod";

/** What a rule forbids: paths, or Node.js built-in modules other than Electron's own. */
type Target = { path: string } | { dependencyTypes: ["core"]; pathNot: string };

/**
 * A `forbidden` rule of dependency-cruiser 18, the part of its shape this preset uses. Declared
 * here because `core` may not depend on dependency-cruiser (`core-only-zod`); a consumer spreads
 * the rules into its own config. `to.dependencyTypesNot` leaves out the imports TypeScript erases
 * (seen with `tsPreCompilationDeps`): they load nothing at run time.
 */
export interface ElectronBoundaryRule {
  name: string;
  severity: "error";
  comment: string;
  from: { path: string };
  to: Target & { dependencyTypesNot: ("type-only" | "type-import" | "pre-compilation-only")[] };
}

/** Where the processes' code lives: regular expressions over the paths dependency-cruiser reports. */
export interface ElectronLayout {
  main: string;
  preload: string;
  renderer: string;
  /** Code every process imports (channel names, types); adds the two shared-code rules. */
  shared?: string;
}

/** Invalid layout; `issues` holds one `<key>: <message>` line per problem. */
export class ElectronBoundariesError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "ElectronBoundariesError";
    this.issues = issues;
  }
}

function compiles(pattern: string): boolean {
  try {
    new RegExp(pattern);
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
  return true;
}

const pattern = z
  .string({ error: "expected a regular expression (a string)" })
  .min(1, "must not be empty")
  .refine(compiles, "is not a valid regular expression");

const layoutSchema = z.strictObject(
  {
    main: pattern,
    preload: pattern,
    renderer: pattern,
    shared: pattern.optional(),
  },
  { error: "expected an object with the keys main, preload, renderer and optionally shared" },
);

type Layout = z.infer<typeof layoutSchema>;

/** `electron` (also its subpaths) and `@electron/remote`, resolved under `node_modules` or not. */
const ELECTRON_MODULES =
  "^(electron|@electron/remote)(/|$)|(^|/)node_modules/(electron|@electron/remote)/";
/** `electron/main`: the main-process modules, which a sandboxed preload's `require` cannot load. */
const ELECTRON_MAIN = "^electron/main$";

const DOCS = "https://www.electronjs.org/docs/latest/tutorial";
const SANDBOXING = `${DOCS}/security#4-enable-process-sandboxing`;
const CONTEXT_ISOLATION_CHECK = `${DOCS}/security#3-enable-context-isolation`;
const RENDERER_PROCESS = `${DOCS}/process-model#the-renderer-process`;
const CONTEXT_ISOLATION = `${DOCS}/context-isolation`;
const PRELOAD_SANDBOX = `${DOCS}/sandbox#preload-scripts`;

/** The fix for anything the page needs from Node, Electron or the main process. */
const VIA_IPC =
  "do that work in the main process behind `ipcMain.handle` and call it through the API the preload script exposes with `contextBridge.exposeInMainWorld`";

/** One sentence why, the Electron documentation it comes from, and the fix. */
function comment(why: string, source: string, fix: string): string {
  return `${why} (Electron: ${source}). Fix: ${fix}.`;
}

/** Joins patterns into one alternation, each in its own group so anchors stay with it. */
function anyOf(...patterns: string[]): string {
  return patterns.map((each) => `(?:${each})`).join("|");
}

function rule(name: string, text: string, from: string, target: Target): ElectronBoundaryRule {
  const erased: ElectronBoundaryRule["to"]["dependencyTypesNot"] = [
    "type-only",
    "type-import",
    "pre-compilation-only",
  ];
  return {
    name,
    severity: "error",
    comment: text,
    from: { path: from },
    to: { ...target, dependencyTypesNot: erased },
  };
}

/**
 * A fresh target for Node.js built-in modules (dependency-cruiser's dependency type `core`), except
 * Electron's, which dependency-cruiser counts as built in when a config adds `electron` to
 * `builtInModules` (as its documentation suggests for Electron code).
 */
function nodeBuiltins(): Target {
  return { dependencyTypes: ["core"], pathNot: ELECTRON_MODULES };
}

function rendererRules({ main, preload, renderer }: Layout): ElectronBoundaryRule[] {
  return [
    rule(
      "electron-renderer-no-node",
      comment("The renderer is a sandboxed web page without Node.js", SANDBOXING, VIA_IPC),
      renderer,
      nodeBuiltins(),
    ),
    rule(
      "electron-renderer-no-electron",
      comment(
        "The renderer reaches Electron only through what the preload script exposes; with context isolation it cannot load `electron` or `@electron/remote`",
        CONTEXT_ISOLATION_CHECK,
        VIA_IPC,
      ),
      renderer,
      { path: ELECTRON_MODULES },
    ),
    rule(
      "electron-renderer-no-main",
      comment(
        "Main-process code runs in another process, with Node.js and Electron's main-process modules",
        RENDERER_PROCESS,
        `${VIA_IPC}; code both sides need belongs in shared code without Node.js or Electron`,
      ),
      renderer,
      { path: main },
    ),
    rule(
      "electron-renderer-no-preload",
      comment(
        "The preload script's API reaches the page through `contextBridge`, never by import",
        CONTEXT_ISOLATION,
        "expose the function from the preload script with `contextBridge.exposeInMainWorld` and call it on `window` in the renderer",
      ),
      renderer,
      { path: preload },
    ),
  ];
}

function preloadRules({ main, preload }: Layout): ElectronBoundaryRule[] {
  return [
    rule(
      "electron-preload-no-node",
      comment(
        "A sandboxed preload script has no Node.js built-in modules; its `require` loads only `electron`",
        PRELOAD_SANDBOX,
        `${VIA_IPC}; for data, use the web APIs (\`URL\`, \`TextEncoder\`, \`Uint8Array\`)`,
      ),
      preload,
      nodeBuiltins(),
    ),
    rule(
      "electron-preload-no-main",
      comment(
        "The preload script runs in the renderer process, where main-process code and `electron/main` do not load",
        PRELOAD_SANDBOX,
        `register the work in the main process with \`ipcMain.handle\` and call it from the preload script with \`ipcRenderer.invoke\``,
      ),
      preload,
      { path: anyOf(main, ELECTRON_MAIN) },
    ),
  ];
}

function mainRules({ main, renderer }: Layout): ElectronBoundaryRule[] {
  return [
    rule(
      "electron-main-no-renderer",
      comment(
        "The page runs in its own renderer process; the main process reaches it only over IPC",
        RENDERER_PROCESS,
        "send the data to the page with `webContents.send` or answer its `ipcRenderer.invoke` in `ipcMain.handle`; code both sides need belongs in shared code",
      ),
      main,
      { path: renderer },
    ),
  ];
}

function sharedRules({ main, preload, renderer, shared }: Layout): ElectronBoundaryRule[] {
  if (shared === undefined) return [];
  return [
    rule(
      "electron-shared-no-node",
      comment(
        "Shared code runs in the renderer too, which has no Node.js",
        RENDERER_PROCESS,
        VIA_IPC,
      ),
      shared,
      nodeBuiltins(),
    ),
    rule(
      "electron-shared-no-process-code",
      comment(
        "Shared code runs in every process, so it imports no process's code and no Electron module",
        RENDERER_PROCESS,
        "move the import into the process that needs it and keep shared code to plain data and functions (channel names, types)",
      ),
      shared,
      { path: anyOf(ELECTRON_MODULES, main, preload, renderer) },
    ),
  ];
}

/** One `<key>: <message>` line; `(root)` when the layout itself is no object, as `parsePolicy` says. */
function issueLine(issue: z.core.$ZodIssue): string {
  if (issue.code === "unrecognized_keys") {
    return `${issue.keys.join(", ")}: unknown key; expected main, preload, renderer, shared`;
  }
  return `${issue.path.length === 0 ? "(root)" : issue.path.map(String).join(".")}: ${issue.message}`;
}

/**
 * dependency-cruiser `forbidden` rules that hold Electron's process boundaries for the layout:
 * the renderer imports no Node.js, no `electron`, no main-process and no preload code; the
 * preload imports no Node.js and no main-process code; main imports no renderer code; shared code
 * (when given) imports none of those. Throws an `ElectronBoundariesError` naming each bad key.
 */
export function electronBoundaries(layout: ElectronLayout): ElectronBoundaryRule[] {
  const result = layoutSchema.safeParse(layout);
  if (!result.success) throw new ElectronBoundariesError(result.error.issues.map(issueLine));
  return [
    ...rendererRules(result.data),
    ...preloadRules(result.data),
    ...mainRules(result.data),
    ...sharedRules(result.data),
  ];
}
