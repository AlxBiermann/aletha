import { CORRECTIONS_PATH, queueHistory } from "@aletha/core";
import type { LoggedCommit, QueueHistory } from "@aletha/core";
import { readBlobs } from "./git.ts";

/** Whether `commit` may hold another queue than its parent; a root's paths can be hidden. */
function changesQueue(commit: LoggedCommit): boolean {
  const { changedPaths, removedPaths, typeChangedPaths = [] } = commit;
  return (
    (commit.parent === null && changedPaths.length === 0) ||
    [changedPaths, removedPaths, typeChangedPaths].some((paths) => paths.includes(CORRECTIONS_PATH))
  );
}

/**
 * The history of the correction queue over `commits`, a first-parent log, oldest first: its text in
 * each commit that changed it, read from the blobs. A removed queue, one above 16 MiB and a text
 * that is no valid queue (a symlink's target among them) count as not readable at that commit.
 */
export function readQueueHistory(commits: readonly LoggedCommit[], cwd: string): QueueHistory {
  const changes = commits.filter(changesQueue);
  const texts = readBlobs(
    changes.map(({ sha }) => `${sha}:${CORRECTIONS_PATH}`),
    cwd,
  );
  const versions = [...texts].map(({ text }, i) => ({
    committedAt: changes[i]?.committedAt ?? "",
    text,
  }));
  return queueHistory(versions);
}
