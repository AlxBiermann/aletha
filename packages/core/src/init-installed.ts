import { z } from "zod";
import { STOP_HOOK_HARNESSES } from "./init-hooks.ts";
import type { StopHookHarness } from "./init-hooks.ts";

/** Where a repository set up by `aletha init` keeps the record of what Aletha wrote there (#581). */
export const INSTALLED_PATH = ".aletha/installed.json";

/** The values that decide the rendered variant, so `update` renders what `init` rendered. */
export interface InstalledInputs {
  /** `--cli`: the Aletha CLI's command line in the repository. */
  readonly cli: string;
  /** The harnesses whose files were rendered, in `STOP_HOOK_HARNESSES` order. */
  readonly harnesses: readonly StopHookHarness[];
  /** `<owner>/<repo>` on GitHub, or null when none was known. */
  readonly repo: string | null;
}

/** One path's record; each hash is `sha256:` and 64 lower-case hex digits, computed by the caller. */
export interface InstalledEntry {
  /** The hash of the bytes Aletha last wrote to the path; null when Aletha never wrote it. */
  readonly written: string | null;
  /** The hash of what Aletha last rendered for the path, written or only shown. */
  readonly rendered: string;
}

/** `.aletha/installed.json`, version 1. */
export interface InstalledManifest {
  readonly version: 1;
  readonly inputs: InstalledInputs;
  /** Keyed by the path relative to the repository root, `/`-separated. */
  readonly files: Readonly<Record<string, InstalledEntry>>;
}

/** A manifest that cannot be read; `issues` holds one `<key>: <message>` line per problem. */
export class InstalledError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "InstalledError";
    this.issues = issues;
  }
}

const hash = z
  .string()
  .regex(/^sha256:[0-9a-f]{64}$/, "expected sha256: and 64 lower-case hex digits");

/** Why a manifest path is refused, or null for a relative path without empty, `.` or `..` parts. */
function pathProblem(path: string): string | null {
  if (path === "") return "the path is empty";
  if (path.startsWith("/")) return "the path is absolute: expected one relative to the root";
  const segments = path.split("/");
  if (segments.some((segment) => segment === "." || segment === "..")) {
    return "the path holds a . or .. segment";
  }
  if (segments.includes("")) return "the path holds an empty segment";
  return null;
}

const relativePath = z.string().superRefine((path, context) => {
  const problem = pathProblem(path);
  if (problem !== null) context.addIssue({ code: "custom", message: problem });
});

const harnesses = z
  .array(z.enum(STOP_HOOK_HARNESSES, `expected one of ${STOP_HOOK_HARNESSES.join(", ")}`))
  .refine((names) => new Set(names).size === names.length, "a harness is named twice");

const manifestSchema = z.strictObject({
  version: z.literal(1, "expected 1"),
  inputs: z.strictObject({
    cli: z
      .string()
      .regex(/\S/, "expected the command line that runs aletha, not a blank one")
      .regex(/^[^\r\n]*$/, "expected one line"),
    harnesses,
    repo: z
      .string()
      .regex(/^[^/\s]+\/[^/\s]+$/, "expected <owner>/<repo>")
      .nullable(),
  }),
  files: z.record(relativePath, z.strictObject({ written: hash.nullable(), rendered: hash })),
});

/** A key path as a line names it: `files[".aletha/gate.json"].written`, `(root)` for the top. */
function keyOf(path: readonly PropertyKey[]): string {
  if (path.length === 0) return "(root)";
  return path
    .map((segment, index) => {
      if (typeof segment === "number") return `[${String(segment)}]`;
      const name = String(segment);
      if (/^[A-Za-z_$][\w$]*$/.test(name)) return index === 0 ? name : `.${name}`;
      return `[${JSON.stringify(name)}]`;
    })
    .join("");
}

/** One line per problem; an unknown key and a refused path key each get a line of their own. */
function issueLines(issue: z.core.$ZodIssue): string[] {
  if (issue.code === "unrecognized_keys") {
    return issue.keys.map((key) => `${keyOf([...issue.path, key])}: unknown key`);
  }
  if (issue.code === "invalid_key") {
    return issue.issues.map((inner) => `${keyOf(issue.path)}: ${inner.message}`);
  }
  return [`${keyOf(issue.path)}: ${issue.message}`];
}

/** Validates parsed JSON as a version 1 manifest; throws an `InstalledError` naming each key. */
export function parseInstalled(value: unknown): InstalledManifest {
  const result = manifestSchema.safeParse(value);
  if (result.success) return result.data;
  throw new InstalledError(result.error.issues.flatMap(issueLines));
}

/** Two-space JSON with a final newline; paths sorted and harnesses in a fixed order, so equal manifests are equal bytes. */
export function renderInstalled(manifest: InstalledManifest): string {
  const files = Object.entries(manifest.files)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([path, { written, rendered }]): [string, InstalledEntry] => [
      path,
      { written, rendered },
    ]);
  const ordered = {
    version: manifest.version,
    inputs: {
      cli: manifest.inputs.cli,
      harnesses: STOP_HOOK_HARNESSES.filter((name) => manifest.inputs.harnesses.includes(name)),
      repo: manifest.inputs.repo,
    },
    files: Object.fromEntries(files),
  };
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

/** What `fileState` compares, each hash of the form `sha256:<hex>`. */
export interface FileStateRequest {
  /** The path's record in the manifest; undefined when it has none. */
  readonly entry: InstalledEntry | undefined;
  /** The hash of the file at the path now; null when nothing is there. */
  readonly present: string | null;
  /** The hash of what this Aletha renders for the path. */
  readonly rendered: string;
}

/** Where a path stands against this Aletha's template. */
export type FileStateName =
  "current" | "deleted locally" | "will be created" | "will be replaced" | "changed locally";

export interface FileState {
  readonly state: FileStateName;
  /** True when the path is behind its template: `update --check` fails on it. */
  readonly behind: boolean;
}

/**
 * Tells an untouched file from a locally changed one by the manifest. A file deleted after Aletha
 * recorded it was deleted on purpose and is not behind; a changed file, recorded or not, is behind
 * until its entry records the current rendering as shown (`update` does that once).
 */
export function fileState({ entry, present, rendered }: FileStateRequest): FileState {
  if (present === rendered) return { state: "current", behind: false };
  if (present === null) {
    return entry === undefined
      ? { state: "will be created", behind: true }
      : { state: "deleted locally", behind: false };
  }
  if (present === entry?.written) {
    return { state: "will be replaced", behind: true };
  }
  return { state: "changed locally", behind: entry?.rendered !== rendered };
}
