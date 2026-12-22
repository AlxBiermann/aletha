/** A feature-map file (repo-relative POSIX path) and the globs of the files it covers. */
export interface FeatureMapCoverage {
  file: string;
  covers: readonly string[];
}

/** A feature-map file whose covered `paths` changed while the file itself did not. */
export interface FeatureMapDrift {
  file: string;
  paths: string[];
}

/** Whether a repo-relative POSIX path matches a glob; injected so `core` needs no Node builtins. */
export type GlobMatcher = (path: string, glob: string) => boolean;

/**
 * Feature-map files that drifted: a changed path matches one of their `covers` globs, but the map
 * file itself is not among the changed paths. Keeps the order of `maps` and of `changed`.
 */
export function findFeatureMapDrift(
  maps: readonly FeatureMapCoverage[],
  changed: readonly string[],
  matches: GlobMatcher,
): FeatureMapDrift[] {
  const changedSet = new Set(changed);
  return maps.flatMap((map) => {
    if (changedSet.has(map.file)) return [];
    const paths = changed.filter((path) => map.covers.some((glob) => matches(path, glob)));
    return paths.length > 0 ? [{ file: map.file, paths }] : [];
  });
}
