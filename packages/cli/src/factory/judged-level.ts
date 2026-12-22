// The level an automation acts by: today's, from the checkout and a current metrics snapshot
// (docs/architecture/maturity-levels.md, "Level in force"). What cannot be read refuses.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GithubSnapshotError, addDays, parseGithubSnapshot } from "@aletha/core";
import type { GithubSnapshot, JudgedLevel } from "@aletha/core";
import { levelNow } from "../level/index.ts";
import type { LevelNow } from "../level/index.ts";
import { MetricsFailure } from "../metrics/index.ts";
import type { FactoryContext } from "./config.ts";

/** An older snapshot says nothing about today's flake rate and required checks. */
const SNAPSHOT_MAX_AGE_MS = 2 * 86_400_000;
/** How far a clock may be behind the one that wrote the snapshot. */
const CLOCK_SKEW_MS = 5 * 60_000;

/** What was read: the level, the snapshot it rests on and the whole evaluation. */
export type LevelRead =
  | { readonly level: { readonly unread: string }; readonly snapshot: null; readonly now: null }
  | {
      readonly level: Exclude<JudgedLevel, { unread: string }>;
      readonly snapshot: GithubSnapshot;
      readonly now: LevelNow;
    };

const unread = (why: string): LevelRead => ({
  level: { unread: why },
  snapshot: null,
  now: null,
});

function readSnapshotFile(file: string, cwd: string): GithubSnapshot | string {
  try {
    return parseGithubSnapshot(JSON.parse(readFileSync(resolve(cwd, file), "utf8")));
  } catch (error) {
    if (error instanceof GithubSnapshotError) return `the snapshot ${file} is invalid`;
    if (error instanceof SyntaxError) return `the snapshot ${file} is not JSON`;
    if (error instanceof Error && "code" in error) return `there is no snapshot ${file}`;
    throw error;
  }
}

/** Why `snapshot` cannot be judged by: another repository's, too old, or from the future. */
function snapshotProblem(snapshot: GithubSnapshot, repo: string, now: Date): string | null {
  if (snapshot.repo.toLowerCase() !== repo.toLowerCase()) {
    return `the snapshot is of ${snapshot.repo}, not ${repo}`;
  }
  const age = now.getTime() - Date.parse(snapshot.fetchedAt);
  if (age > SNAPSHOT_MAX_AGE_MS) {
    return `the snapshot was fetched ${snapshot.fetchedAt}, more than two days ago`;
  }
  return age < -CLOCK_SKEW_MS
    ? `the snapshot was fetched ${snapshot.fetchedAt}, in the future`
    : null;
}

/** The level of the checkout's HEAD today, by the snapshot `file` of `repo`. */
export function readLevel(file: string, repo: string, { cwd, now }: FactoryContext): LevelRead {
  const snapshot = readSnapshotFile(file, cwd);
  if (typeof snapshot === "string") return unread(snapshot);
  const problem = snapshotProblem(snapshot, repo, now());
  if (problem !== null) return unread(problem);
  const today = now().toISOString().slice(0, 10);
  const measured = addDays(snapshot.fetchedAt.slice(0, 10), -1);
  try {
    const judged = levelNow({ ref: "HEAD", github: file, measured, today }, cwd);
    const { level, why } = judged.effective;
    const demoted = judged.demotions.some(({ triggered }) => triggered);
    return { level: { level, why, demoted }, snapshot, now: judged };
  } catch (error) {
    if (!(error instanceof MetricsFailure)) throw error;
    return unread(error.lines[0] ?? "the metrics refused to be read");
  }
}
