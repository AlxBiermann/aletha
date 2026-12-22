import { statSync } from "node:fs";
import { posix } from "node:path";
import {
  isFeatureMapPath,
  mapVersions,
  readFeatureMapHead,
  readFrontmatter,
  staleMaps,
  staleMapsJson,
  staleMapsText,
} from "@aletha/core";
import type { LastVerifiedIn, LoggedCommit, MapAtRef, StaleMaps } from "@aletha/core";
import {
  MetricsFailure,
  TREE_TEXT_BOUNDS,
  readBlobs,
  readFirstParentLog,
  readTreeFiles,
  readTreeTexts,
  resolveRef,
} from "../metrics/index.ts";

const COMMAND = "map stale";

/** The output formats of `aletha map stale`. */
export const STALE_FORMATS = ["text", "json"] as const;

export interface StaleOptions {
  readonly ref: string;
  readonly root?: string;
  readonly format: (typeof STALE_FORMATS)[number];
}

/** The start of a glob before its first special character, when that start is a plain path. */
const LITERAL_START = /^(?!\.\.?\/)[\w@.-]+(?:\/(?!\.\.?\/)[\w@.-]+)*\//;

/**
 * `posix.matchesGlob`, asked only for a path that begins as the glob does, whatever the case (some
 * systems ignore it): the call compiles the glob each time, and a history holds many paths.
 */
function matchesGlob(path: string, glob: string): boolean {
  const start = LITERAL_START.exec(glob)?.[0] ?? "";
  if (path.slice(0, start.length).toLowerCase() !== start.toLowerCase()) return false;
  return posix.matchesGlob(path, glob);
}

/** The feature maps among the texts `texts` of `files`; refuses when one is invalid, naming each. */
function mapsOf(files: readonly string[], texts: Readonly<Record<string, string>>): MapAtRef[] {
  const problems: string[] = [];
  const maps = files.flatMap((file) => {
    const text = texts[file];
    if (text === undefined) {
      problems.push(`${file}: its text was not read`);
      return [];
    }
    const read = readFeatureMapHead(text);
    if (read.ok) return [{ file, covers: read.head.covers, status: read.head.status }];
    problems.push(
      ...read.findings.map(({ line, message }) => `${file}:${String(line)} ${message}`),
    );
    return [];
  });
  if (problems.length === 0) return maps;
  throw new MetricsFailure([
    ...problems,
    `${COMMAND}: ${String(files.length - maps.length)} invalid map(s); nothing judged`,
    "fix: correct what `aletha map lint` reports",
  ]);
}

/** The `last_verified` of every version of the verified `maps` in `commits`. */
function lastVerified(
  maps: readonly MapAtRef[],
  commits: readonly LoggedCommit[],
  cwd: string,
): LastVerifiedIn {
  const names = maps
    .filter(({ status }) => status === "verified")
    .flatMap(({ file }) => mapVersions(commits, file).map(({ sha }) => `${sha}:${file}`));
  const dates = new Map<string, string>();
  for (const { name, text } of readBlobs(names, cwd)) {
    const date = text === null ? undefined : readFrontmatter(text).fields?.last_verified;
    if (typeof date === "string") dates.set(name, date);
  }
  return (sha, file) => dates.get(`${sha}:${file}`) ?? null;
}

/** The feature maps of the tree of `ref` in the repository at `cwd`, judged on its history. */
function readStaleMaps(ref: string, cwd: string): StaleMaps {
  const sha = resolveRef(COMMAND, ref, cwd);
  const files = readTreeFiles(sha, cwd);
  const paths = files.map(({ path }) => path);
  const mapFiles = paths.filter(isFeatureMapPath);
  const maps = mapsOf(mapFiles, readTreeTexts(files, mapFiles, cwd, TREE_TEXT_BOUNDS));
  const commits = readFirstParentLog(sha, cwd);
  return staleMaps({
    maps,
    commits,
    paths,
    lastVerifiedIn: lastVerified(maps, commits, cwd),
    matches: matchesGlob,
  });
}

/**
 * `aletha map stale`: prints the feature maps in the tree of `--ref` whose covered files changed on
 * its first-parent history after their last verification. Reads git objects only, never the working
 * directory. Displays: exit 0 whatever it finds; 1 for an invalid map, an unknown ref, a shallow or
 * partial clone and a `--root` that is no repository. Returns the exit code.
 */
export function runMapStale({ ref, root = ".", format }: StaleOptions): number {
  try {
    if (statSync(root, { throwIfNoEntry: false })?.isDirectory() !== true) {
      throw new MetricsFailure([`${COMMAND}: --root ${root} is not a directory`]);
    }
    const maps = readStaleMaps(ref, root);
    process.stdout.write(format === "json" ? staleMapsJson(maps) : staleMapsText(maps));
    return 0;
  } catch (error) {
    if (!(error instanceof MetricsFailure)) throw error;
    for (const line of error.lines) console.error(line);
    return 1;
  }
}
