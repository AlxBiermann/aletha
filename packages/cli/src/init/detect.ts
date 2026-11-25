import { lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { detectRepo, detectionLines, onOneLine } from "@aletha/core";
import type { RepoFacts } from "@aletha/core";

const MANIFEST = "package.json";
const WORKFLOWS = [".github", "workflows"];

/** True when `root` is a folder; the root itself may be reached through a symlink. */
function isFolder(root: string): boolean {
  try {
    return statSync(root).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The names of the regular files in `<root>/.github/workflows`; none unless `.github` and
 * `workflows` are folders themselves (a symlink in their place is not followed).
 */
function workflowFiles(root: string): string[] {
  let dir = root;
  for (const part of WORKFLOWS) {
    dir = join(dir, part);
    if (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() !== true) return [];
  }
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);
}

/** The root `package.json` parsed, null without one; a problem when it is no JSON file. */
function readManifest(
  root: string,
): { readonly packageJson: RepoFacts["packageJson"] } | { readonly problem: string } {
  const path = join(root, MANIFEST);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined) return { packageJson: null };
  if (!stat.isFile()) {
    const kind = stat.isSymbolicLink() ? "a symlink" : "no file";
    return {
      problem: `${MANIFEST} is ${kind}: init reads the manifest only from a regular file; put the file itself at the root`,
    };
  }
  const text = readFileSync(path, "utf8");
  try {
    return { packageJson: { json: JSON.parse(text) as unknown } };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { problem: `${MANIFEST} is not JSON (${onOneLine(message)}): fix its syntax` };
  }
}

/** The problem for a path the file system refuses to list or read; any other error is thrown on. */
function unreadable(error: unknown): string {
  if (!(error instanceof Error && "code" in error && "path" in error)) throw error;
  const code = String(error.code);
  const fix =
    code === "EACCES" || code === "EPERM"
      ? "let init read it and the folder it is in"
      : "check the path and run init detect again";
  return `${String(error.path)} cannot be read (${code}): ${fix}`;
}

/**
 * Reads what `detectRepo` decides on at the root `root` (shown as typed): the names of its
 * entries, the workflow files and the manifest. It lists the root and `.github/workflows` and
 * reads `package.json`, nothing else, and follows no symlink below the root.
 */
export function readRepoFacts(
  root: string,
): { readonly facts: RepoFacts } | { readonly problems: readonly string[] } {
  if (!isFolder(root)) {
    return { problems: [`${root} is no folder: name the repository's root folder with --root`] };
  }
  try {
    const manifest = readManifest(root);
    if ("problem" in manifest) return { problems: [manifest.problem] };
    return {
      facts: {
        entries: readdirSync(root),
        workflows: workflowFiles(root),
        packageJson: manifest.packageJson,
      },
    };
  } catch (error) {
    return { problems: [unreadable(error)] };
  }
}

/** What `aletha init detect` prints for the root `root`, and its exit code. It writes nothing. */
export function initDetect(root: string): {
  readonly code: 0 | 1;
  readonly lines: readonly string[];
} {
  const reading = readRepoFacts(root);
  const result = "facts" in reading ? detectRepo(reading.facts) : reading;
  if ("detection" in result) return { code: 0, lines: detectionLines(result.detection) };
  return { code: 1, lines: result.problems.map((problem) => `init detect: ${problem}`) };
}
