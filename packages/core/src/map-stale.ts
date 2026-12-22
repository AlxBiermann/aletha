import { printable } from "./policy.ts";
import type { FeatureMapCoverage, GlobMatcher } from "./feature-map-drift.ts";
import { MetricsError } from "./metrics.ts";
import type { LoggedCommit } from "./metrics.ts";

// V-6, `aletha map stale`: which verified feature maps describe code that has moved on. Pure: the
// CLI reads the history and the texts from git. Rules: `docs/architecture/verify-skill.md`,
// "Stale maps".

/** The version of the JSON document `staleMapsJson` prints. */
const STALE_MAPS_SCHEMA = 1;

const FEATURE_MAP = /^(\.agents\/skills\/verify-[^/\n]+\/features\/)([^/\n]+)\.md$/;

/** Whether `path` is a feature map of a verify skill: a direct `features/*.md`, not the README. */
export function isFeatureMapPath(path: string): boolean {
  const id = FEATURE_MAP.exec(path)?.[2];
  return id !== undefined && id !== "README";
}

/** The run record beside the feature map `file` (`features/<id>.run.json`). */
const recordOf = (file: string) => file.replace(/\.md$/, ".run.json");

/** Every path `commit` touches against its first parent: added, modified, retyped or deleted. */
function touched(commit: LoggedCommit): string[] {
  return [...commit.changedPaths, ...(commit.typeChangedPaths ?? []), ...commit.removedPaths];
}

/** Whether `commit` is a root whose paths git did not list (`log.showRoot=false`). */
const isHiddenRoot = (commit: LoggedCommit) =>
  commit.parent === null && touched(commit).length === 0;

/** The commits of `commits` (oldest first) that may hold another version of the map `file`. */
export function mapVersions(commits: readonly LoggedCommit[], file: string): LoggedCommit[] {
  return commits.filter((commit) => isHiddenRoot(commit) || touched(commit).includes(file));
}

/** What `lastVerifiedIn` returns: the map's `last_verified` in a commit; null without one. */
export type LastVerifiedIn = (sha: string, file: string) => string | null;

/**
 * The index in `commits` (oldest first) of the commit that last verified the map `file`: the later
 * of the one that last moved its `last_verified` forward and the one that last wrote its run record.
 * A date that is lost and comes back, or goes back, verifies nothing. The commit, not the date, so a
 * change later on the same day counts. 0 when neither is in the log.
 */
function verifiedIn(
  commits: readonly LoggedCommit[],
  file: string,
  lastVerifiedIn: LastVerifiedIn,
): number {
  let dated = 0;
  let latest = "";
  for (const version of mapVersions(commits, file)) {
    const now = lastVerifiedIn(version.sha, file);
    if (now === null || now <= latest) continue;
    latest = now;
    dated = commits.indexOf(version);
  }
  const record = recordOf(file);
  const recorded = commits.reduce(
    (last, { changedPaths }, index) => (changedPaths.includes(record) ? index : last),
    0,
  );
  return Math.max(dated, recorded);
}

/** A feature map at the judged commit. */
export interface MapAtRef extends FeatureMapCoverage {
  readonly status: "verified" | "draft" | "stale";
}

/** A commit as the result names it: full SHA, UTC day, subject. */
interface NamedCommit {
  readonly sha: string;
  readonly date: string;
  readonly subject: string;
}

/** A verified map whose covered files changed after its last verification. */
export interface StaleMap {
  readonly file: string;
  /** The commit that last verified the map. */
  readonly verified: NamedCommit;
  /** Whole UTC days from that commit to the judged one. */
  readonly days: number;
  /** The commits after it that touch a covered file, oldest first. */
  readonly commits: readonly NamedCommit[];
  /** The covered files they touch, sorted; a deleted one included. */
  readonly files: readonly string[];
}

/** Every feature map of the judged commit, sorted into what its history says. */
export interface StaleMaps {
  /** The judged commit. */
  readonly at: NamedCommit;
  /** Verified maps with changed files: most files first, then by name. */
  readonly stale: readonly StaleMap[];
  /** Verified maps whose `covers` match no file any more. */
  readonly gone: readonly FeatureMapCoverage[];
  /** Maps with another status than `verified`: nothing is claimed, so nothing is stale. */
  readonly unverified: readonly { readonly file: string; readonly status: "draft" | "stale" }[];
  /** Verified maps whose covered files did not change since. */
  readonly fresh: readonly string[];
}

/** What `staleMaps` reads: the maps, the first-parent history (oldest first) and the tree. */
export interface StaleMapsInput {
  readonly maps: readonly MapAtRef[];
  /** Not empty: its last commit is the judged one. */
  readonly commits: readonly LoggedCommit[];
  /** Every file of the judged commit. */
  readonly paths: readonly string[];
  readonly lastVerifiedIn: LastVerifiedIn;
  readonly matches: GlobMatcher;
}

function named({ sha, committedAt, subject }: LoggedCommit): NamedCommit {
  return { sha, date: committedAt.slice(0, 10), subject };
}

/** The verified map `map` against the commits after its verification. */
function judge(map: MapAtRef, input: StaleMapsInput, at: NamedCommit): StaleMap {
  const { commits, matches } = input;
  const start = verifiedIn(commits, map.file, input.lastVerifiedIn);
  const own = new Set([map.file, recordOf(map.file)]);
  const known = new Map<string, boolean>();
  const covered = (path: string) => {
    let hit = known.get(path);
    if (hit === undefined) {
      hit = !own.has(path) && map.covers.some((glob) => matches(path, glob));
      known.set(path, hit);
    }
    return hit;
  };
  const files = new Set<string>();
  const later = commits.slice(start + 1).filter((commit) => {
    const hits = touched(commit).filter(covered);
    for (const path of hits) files.add(path);
    return hits.length > 0;
  });
  const from = commits[start];
  const verified = from === undefined ? at : named(from);
  const days = Math.round((Date.parse(at.date) - Date.parse(verified.date)) / 86_400_000);
  return { file: map.file, verified, days, commits: later.map(named), files: [...files].sort() };
}

/**
 * The maps of one commit by what the first-parent commits after each map's last verification
 * touched. Its own map file and run record never make a map stale, also when `covers` match them.
 */
export function staleMaps(input: StaleMapsInput): StaleMaps {
  const last = input.commits.at(-1);
  if (last === undefined) throw new MetricsError("a history without a commit");
  const at = named(last);
  const verified = input.maps.filter(({ status }) => status === "verified");
  const isGone = ({ covers }: MapAtRef) =>
    !input.paths.some((path) => covers.some((glob) => input.matches(path, glob)));
  const gone = verified.filter(isGone);
  const judged = verified.filter((map) => !gone.includes(map)).map((map) => judge(map, input, at));
  const byName = (a: string, b: string) => (a < b ? -1 : 1);
  return {
    at,
    stale: judged
      .filter(({ files }) => files.length > 0)
      .sort((a, b) => b.files.length - a.files.length || byName(a.file, b.file)),
    gone: gone.map(({ file, covers }) => ({ file, covers })),
    unverified: input.maps.flatMap(({ file, status }) =>
      status === "verified" ? [] : [{ file, status }],
    ),
    fresh: judged.filter(({ files }) => files.length === 0).map(({ file }) => file),
  };
}

const count = (n: number, one: string) => `${String(n)} ${n === 1 ? one : `${one}s`}`;
const short = ({ sha, date }: NamedCommit) => `${sha.slice(0, 12)} ${date}`;

function staleLines({ file, verified, days, commits, files }: StaleMap): string[] {
  return [
    `${file}: ${count(files.length, "covered file")} changed in ${count(commits.length, "commit")} in the ${count(days, "day")} since ${short(verified)}`,
    ...commits.map((commit) => `  ${short(commit)} ${printable(commit.subject)}`),
    ...files.map((path) => `    ${printable(path)}`),
  ];
}

/** `aletha map stale --format text`: a count, then the stale, the gone and the unverified maps. */
export function staleMapsText({ at, stale, gone, unverified, fresh }: StaleMaps): string {
  const verified = stale.length + gone.length + fresh.length;
  const lines = [
    `map stale: ${String(stale.length)} of ${count(verified, "verified map")} stale at ${short(at)}`,
    ...stale.flatMap(staleLines),
    ...gone.map(
      ({ file, covers }) =>
        `${file}: its code is gone: no file matches its covers (${covers.map(printable).join(", ")})`,
    ),
    ...unverified.map(({ file, status }) => `${file}: status ${status}, not judged`),
  ];
  if (stale.length > 0) {
    lines.push("fix: drive each stale feature again, correct its map and set `last_verified`");
  }
  if (gone.length > 0)
    lines.push("fix: correct the covers of a map whose code is gone, or delete it");
  return `${lines.join("\n")}\n`;
}

/** `aletha map stale --format json`: the same as one document. */
export function staleMapsJson(maps: StaleMaps): string {
  return `${JSON.stringify({ schema: STALE_MAPS_SCHEMA, ...maps }, null, 2)}\n`;
}
