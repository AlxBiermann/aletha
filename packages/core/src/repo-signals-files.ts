// The files of one tree as the repository signals read them (docs/architecture/level-signals.md).
// The caller lists the tree and reads the texts; nothing here or in a signal touches a disk.

/** The regular files of one tree, for example of a commit. */
export interface RepoFiles {
  /** The repo-relative POSIX paths of the tree's regular files. */
  readonly paths: readonly string[];
  /** The text of the paths `signalPaths(paths)` names, by path; one the caller could not read is left out. */
  readonly texts: Readonly<Record<string, string>>;
}

/** What one signal found: its number, and one line that says what stands behind it. */
export interface SignalResult {
  readonly value: number;
  /** What was found, or the first thing that is missing or invalid, naming the file. */
  readonly detail: string;
  /** What the value does not show, when that differs from the signal's `SIGNAL_LIMITS`. */
  readonly limit?: string;
  /** Why the source that should decide the value was not read, so that files stand in for it. */
  readonly unread?: string;
}

/** The caller's sha256 of a text, in lowercase hex: core imports no `node:` module. */
export type TextHash = (text: string) => string;

/** `RepoFiles` as the signals ask it. */
export interface Tree {
  /** The tree's paths, each once, sorted: the same files in another order give the same details. */
  readonly paths: readonly string[];
  readonly has: (path: string) => boolean;
  /** The text of a file of the tree; undefined when the tree lacks it or its text was not given. */
  readonly text: (path: string) => string | undefined;
}

export function treeOf(files: RepoFiles): Tree {
  const known = new Set(files.paths);
  return {
    paths: [...known].sort(),
    has: (path) => known.has(path),
    text: (path) =>
      known.has(path) && Object.hasOwn(files.texts, path) ? files.texts[path] : undefined,
  };
}

/** A signal that found nothing, with the reason. */
export function none(detail: string): SignalResult {
  return { value: 0, detail };
}

/** Why `tree.text(path)` gave nothing. */
export function noText(tree: Tree, path: string): string {
  return tree.has(path) ? `${path}: its text was not read` : `${path}: missing`;
}

/** A run of line breaks and other control characters: C0, DEL, C1, U+2028 and U+2029. */
const CONTROLS = /[\p{Cc}\u2028\u2029]+/u;

/**
 * `text` on one line without control characters: its parts between them (line breaks, tabs,
 * escapes), without the blanks around them, joined by one blank. Format characters (a bidi
 * override) stay. Linear in the text's length, whatever it holds.
 */
export function oneLine(text: string): string {
  return text
    .split(CONTROLS)
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .join(" ");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A contract file read by its parser, or the one line that says why it could not be. */
export type Parsed<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly detail: string };

/**
 * The JSON file `path` of the tree as `parse` returns it. A missing file, text that is no JSON and
 * a value `parse` refuses (its first issue) come back as a detail; nothing is thrown.
 */
export function readJson<T>(tree: Tree, path: string, parse: (input: unknown) => T): Parsed<T> {
  const text = tree.text(path);
  if (text === undefined) return { ok: false, detail: noText(tree, path) };
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch (error) {
    return { ok: false, detail: `${path}: not valid JSON (${messageOf(error)})` };
  }
  return readWith(path, () => parse(input));
}

/** What `parse` returns, or `<path>: invalid: <the first line of what it threw>`. */
export function readWith<T>(path: string, parse: () => T): Parsed<T> {
  try {
    return { ok: true, value: parse() };
  } catch (error) {
    const [first = ""] = messageOf(error).split("\n");
    return { ok: false, detail: `${path}: invalid: ${first}` };
  }
}
