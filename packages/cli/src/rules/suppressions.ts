import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ANY_DEPTH_FOLDERS, ROOT_ONLY_FOLDERS } from "@aletha/core";

/**
 * The file extensions ast-grep 0.51.3 parses as each language of `rules/<language>/`; a test holds
 * every rules folder to an entry here.
 */
export const LANGUAGE_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
  go: [".go"],
  java: [".java"],
  php: [".php"],
  python: [".py", ".py3", ".pyi", ".bzl"],
  rust: [".rs"],
};

/** The text that makes ast-grep drop a finding on its line or the next; no flag turns that off. */
const SUPPRESSION = /ast-grep-ignore/g;

/** The rule id a suppression is counted under; with ast-grep's tool name it reads `ast-grep/suppression`. */
const SUPPRESSION_RULE = "suppression";

/** The message of every suppression finding, per `packages/core/src/message-contract.ts`. */
export const SUPPRESSION_MESSAGE =
  "`ast-grep-ignore` hides findings from the ratchet. Fix: remove the suppression and fix the finding";

/**
 * The `--globs` arguments that keep ast-grep out of environments, caches and dependency folders
 * at any depth and out of build output at the root, as the ruff preset is, and out of `generated`.
 */
export function excludedGlobs(generated: readonly string[]): string[] {
  return [
    ...ANY_DEPTH_FOLDERS.map((folder) => `!${folder}`),
    ...ROOT_ONLY_FOLDERS.map((folder) => `!/${folder}`),
    ...generated.map((glob) => `!${glob}`),
  ].flatMap((glob) => ["--globs", glob]);
}

/** Whether the file at `path`, POSIX and relative to the root, is left out of the scan. */
export type Skip = (path: string) => boolean;

/**
 * The files below `root` that ast-grep scans with `excludedGlobs([])` and every ignore file off,
 * hidden ones included, as POSIX paths relative to it: those ending in one of `extensions`, outside
 * the excluded folders, symlinks not followed.
 */
function sourceFiles(root: string, extensions: readonly string[]): string[] {
  const files: string[] = [];
  const folders = [""];
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
      const path = folder === "" ? entry.name : `${folder}/${entry.name}`;
      const skipped =
        ANY_DEPTH_FOLDERS.includes(entry.name) ||
        (folder === "" && ROOT_ONLY_FOLDERS.includes(entry.name));
      if (entry.isDirectory() && !skipped) folders.push(path);
      if (entry.isFile() && extensions.some((extension) => entry.name.endsWith(extension))) {
        files.push(path);
      }
    }
  }
  return files.sort();
}

/** One SARIF result per `ast-grep-ignore` in `text`, at its line and column. */
function suppressionsIn(uri: string, text: string): unknown[] {
  return text.split("\n").flatMap((line, index) =>
    [...line.matchAll(SUPPRESSION)].map((match) => ({
      ruleId: SUPPRESSION_RULE,
      level: "warning",
      message: { text: SUPPRESSION_MESSAGE },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri },
            region: { startLine: index + 1, startColumn: match.index + 1 },
          },
        },
      ],
    })),
  );
}

/**
 * A SARIF run of every `ast-grep-ignore` in the files of the languages in `languages` below `root`,
 * one result each, or null when there is none. ast-grep obeys the comment with no switch to turn
 * it off, so the ratchet counts each one instead: adding one is a new finding. A string holding the
 * text counts too. Files `skip` names are not read.
 */
export function suppressionRun(root: string, languages: readonly string[], skip: Skip): unknown {
  const extensions = languages.flatMap((language) => LANGUAGE_EXTENSIONS[language] ?? []);
  const results = sourceFiles(root, extensions)
    .filter((path) => !skip(path))
    .flatMap((path) => suppressionsIn(path, readFileSync(join(root, path), "utf8")));
  return results.length === 0 ? null : { tool: { driver: { name: "ast-grep" } }, results };
}
