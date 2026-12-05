import { closeSync, openSync, readSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { UsageHarness } from "@aletha/core";

// The session files of a work tree, found without a hook: where Claude Code and omp keep them per
// working directory (#640, docs/architecture/usage.md). Only file names, times and the first lines
// of a file are read here; the counts are read by `recordUsage`.

/** A session file: its session id, its path and the format it is read in. */
export interface SessionFile {
  readonly id: string;
  readonly file: string;
  readonly format: UsageHarness;
}

/** How much of an omp session file is read to find its `session` header (its first lines). */
const HEAD_BYTES = 64 * 1024;

/** Claude Code's folder name for a working directory: every character but A-Z, a-z, 0-9 as `-`. */
export function claudeProjectDir(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, "-");
}

/** The `*.jsonl` files directly in `dir` last written at or after `since`; none for no folder. */
function recentFiles(dir: string, since: Date): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) => join(dir, name))
    .filter((file) => {
      const stat = statSync(file, { throwIfNoEntry: false });
      return stat?.isFile() === true && stat.mtimeMs >= since.getTime();
    })
    .sort();
}

/**
 * Claude Code's transcripts of `root`: `~/.claude/projects/<claudeProjectDir(root)>/<id>.jsonl`,
 * the file name being the session id (the Stop input's `session_id`). Subagent transcripts in a
 * session's subfolder are not read.
 */
function claudeSessions(home: string, root: string, since: Date): SessionFile[] {
  const dir = join(home, ".claude", "projects", claudeProjectDir(root));
  return recentFiles(dir, since).map((file) => ({
    id: file.slice(dir.length + 1, -".jsonl".length),
    file,
    format: "claude" as const,
  }));
}

/** The first `HEAD_BYTES` of `file` as text. */
function head(file: string): string {
  const fd = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(HEAD_BYTES);
    return buffer.toString("utf8", 0, readSync(fd, buffer, 0, HEAD_BYTES, 0));
  } finally {
    closeSync(fd);
  }
}

/** The `session` header among the first lines of an omp session file, or null for none. */
function ompHeader(file: string): { id: string; cwd: string } | null {
  for (const line of head(file).split("\n")) {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof value !== "object" || value === null) continue;
    const { type, id, cwd } = value as Record<string, unknown>;
    if (type !== "session") continue;
    return typeof id === "string" && id !== "" && typeof cwd === "string" ? { id, cwd } : null;
  }
  return null;
}

/**
 * omp's session files of `root`: `~/.omp/agent/sessions/<folder>/<time>_<id>.jsonl` whose
 * `session` header has `cwd` equal to `root`. omp names the folder after the working directory in
 * more than one way (relative to the home folder, hashed), so every folder is looked in and the
 * header decides; its `id` is the session id the omp hook sends. Subagent sessions in a session's
 * subfolder are not read.
 */
function ompSessions(home: string, root: string, since: Date): SessionFile[] {
  const sessions = join(home, ".omp", "agent", "sessions");
  let folders: string[];
  try {
    folders = readdirSync(sessions).sort();
  } catch {
    return [];
  }
  return folders.flatMap((folder) =>
    recentFiles(join(sessions, folder), since).flatMap((file) => {
      const header = ompHeader(file);
      return header?.cwd === root ? [{ id: header.id, file, format: "omp" as const }] : [];
    }),
  );
}

/**
 * The Claude Code and omp session files whose working directory is `root` and that were written
 * at or after `since`, Claude Code's first. `home` holds `.claude/` and `.omp/`.
 */
export function findSessions(home: string, root: string, since: Date): SessionFile[] {
  return [...claudeSessions(home, root, since), ...ompSessions(home, root, since)];
}
