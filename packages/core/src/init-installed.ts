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

/**
 * The `--cli` rule of `aletha init`, and of `inputs.cli`: one line that is not blank, with no C0 or
 * C1 control character (line breaks, NEL, ESC, TAB and NUL among them) and no line or paragraph
 * separator, since every file that calls the CLI holds it.
 */
export function isCliLine(cli: string): boolean {
  return cli.trim() !== "" && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(cli);
}

/**
 * The `--repo` rule of `aletha init`, and of `inputs.repo`: `<owner>/<repo>` in GitHub's characters,
 * neither part `.` or `..`.
 */
export function isRepoName(repo: string): boolean {
  return /^[\w.-]+\/[\w.-]+$/.test(repo) && !repo.split("/").some((part) => /^\.\.?$/.test(part));
}

/** Each rule a path key must pass, with the line that refuses it; the first failing one is named. */
const PATH_RULES: readonly (readonly [(path: string, segments: string[]) => boolean, string])[] = [
  [(path) => path === "", "the path is empty"],
  [(path) => /[\u0000-\u001f\u007f]/.test(path), "the path holds a control character"],
  [(path) => path.includes("\\"), "the path holds a backslash: separate segments with /"],
  [(path) => path.startsWith("/"), "the path is absolute: expected one relative to the root"],
  [
    (_, segments) => segments.some((s) => s === "." || s === ".."),
    "the path holds a . or .. segment",
  ],
  [(_, segments) => segments.includes(""), "the path holds an empty segment"],
  [(_, segments) => segments.some((s) => s.toLowerCase() === ".git"), "the path is inside .git"],
];

/** Why a manifest path is refused, or null for a relative path Aletha may write. */
function pathProblem(path: string): string | null {
  const segments = path.split("/");
  return PATH_RULES.find(([refuses]) => refuses(path, segments))?.[1] ?? null;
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
      .refine(isCliLine, "expected the one line that runs aletha: not blank, no control character"),
    harnesses,
    repo: z
      .string()
      .refine(isRepoName, "expected <owner>/<repo> of letters, digits, _, . and -, neither . or ..")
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

const PROTO_PROBLEM = "the path __proto__ is no file Aletha writes";

/** Whether `value.files` has an own key `__proto__`, which JSON text can hold. */
function holdsProtoFile(value: unknown): boolean {
  if (typeof value !== "object" || value === null || !("files" in value)) return false;
  const { files } = value;
  return typeof files === "object" && files !== null && Object.hasOwn(files, "__proto__");
}

/** Validates parsed JSON as a version 1 manifest; throws an `InstalledError` naming each key. */
export function parseInstalled(value: unknown): InstalledManifest {
  const result = manifestSchema.safeParse(value);
  // zod's record skips the key `__proto__` without a word; the manifest would lose the entry.
  const proto = holdsProtoFile(value) ? [`files["__proto__"]: ${PROTO_PROBLEM}`] : [];
  if (result.success && proto.length === 0) return result.data;
  throw new InstalledError([...proto, ...(result.error?.issues.flatMap(issueLines) ?? [])]);
}

/** The longest manifest text `readInstalled` reads: about 7000 entries. */
const INSTALLED_MAX_LENGTH = 1_048_576;

/** An object (`keys` holds its keys so far) or an array being scanned, and its current child. */
interface ScanFrame {
  readonly keys: Set<string> | null;
  key: string | number;
  expectKey: boolean;
}

/** The index of the quote that closes the JSON string opening at `start`. */
function stringEnd(text: string, start: number): number {
  let index = start + 1;
  while (text[index] !== '"') index += text[index] === "\\" ? 2 : 1;
  return index;
}

/** Follows one structural character of JSON text outside strings. */
function scanStep(char: string | undefined, stack: ScanFrame[]): void {
  const top = stack.at(-1);
  if (char === "{") stack.push({ keys: new Set(), key: "", expectKey: true });
  else if (char === "[") stack.push({ keys: null, key: 0, expectKey: false });
  else if (char === "}" || char === "]") stack.pop();
  else if (char === "," && top !== undefined) {
    if (top.keys === null) top.key = Number(top.key) + 1;
    else top.expectKey = true;
  }
}

/** The key path of the first key an object of valid JSON text holds twice, or null. */
function duplicateKeyPath(text: string): (string | number)[] | null {
  const stack: ScanFrame[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const top = stack.at(-1);
    if (text[index] !== '"') {
      scanStep(text[index], stack);
      continue;
    }
    const end = stringEnd(text, index);
    if (top?.keys && top.expectKey) {
      const key = JSON.parse(text.slice(index, end + 1)) as string;
      if (top.keys.has(key)) return [...stack.slice(0, -1).map((frame) => frame.key), key];
      top.keys.add(key);
      top.key = key;
      top.expectKey = false;
    }
    index = end;
  }
  return null;
}

/**
 * Reads the text of `.aletha/installed.json`, in any formatting: refuses a text longer than
 * 1048576 characters, one that is not JSON, and a key an object holds twice (`JSON.parse` would keep the
 * last, while a reviewer of the diff reads the first), then checks it as `parseInstalled` does.
 */
export function readInstalled(text: string): InstalledManifest {
  if (text.length > INSTALLED_MAX_LENGTH) {
    throw new InstalledError([`(root): longer than ${String(INSTALLED_MAX_LENGTH)} characters`]);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new InstalledError([
      `(root): not JSON: ${error instanceof Error ? error.message : String(error)}`,
    ]);
  }
  const duplicate = duplicateKeyPath(text);
  if (duplicate !== null) throw new InstalledError([`${keyOf(duplicate)}: the key appears twice`]);
  return parseInstalled(value);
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
