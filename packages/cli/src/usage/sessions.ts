import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync,
} from "node:fs";
import type { Dirent } from "node:fs";
import { join } from "node:path";
import { constants, zstdDecompressSync } from "node:zlib";
import { stopHookPath } from "@aletha/core";
import type { UsageHarness } from "@aletha/core";

// The session files of a work tree, found without a hook: where Claude Code and omp keep them per
// working directory and Codex per day (#640, #1208, docs/architecture/usage.md). Only file names, times and the first lines
// of a file are read here; the counts are read by `recordUsage`.

/** A session file: its session id, its path and the format it is read in. */
export interface SessionFile {
  readonly id: string;
  readonly file: string;
  readonly format: UsageHarness;
}

/** Where to look and which sessions count. */
export interface SessionQuery {
  /**
   * The home folder: `.omp/` and `.cursor/` are in it, `.claude/` without `CLAUDE_CONFIG_DIR` and
   * `.codex/` without `CODEX_HOME`.
   */
  readonly home: string;
  /** The work tree's top level: a session counts when it ran there. */
  readonly root: string;
  /** A session counts when it began at or after this time. */
  readonly since: Date;
  readonly env: NodeJS.ProcessEnv;
}

/** The sessions found, and one line per file or folder that could not be read and was skipped. */
export interface FoundSessions {
  readonly sessions: SessionFile[];
  readonly notes: string[];
}

/** A session file's first lines as they name it: its id, where it ran and when it began. */
export interface Head {
  readonly id: string | null;
  readonly cwd: string | null;
  readonly start: Date | null;
}

/** How much of a session file is read to find where it ran and when it began. */
const HEAD_BYTES = 64 * 1024;
/** Claude Code's longest folder name before it cuts the name and appends a hash (2.1.334). */
const CLAUDE_NAME_MAX = 200;

/** Claude Code's 32-bit string hash of a working directory (2.1.334). */
function claudeHash(text: string): number {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0;
  return hash;
}

/**
 * Claude Code's folder name for a working directory: every character but A-Z, a-z, 0-9 as `-`;
 * a name over 200 characters is cut there and gets `-` and the path's hash in base 36.
 */
export function claudeProjectDir(cwd: string): string {
  const name = cwd.replace(/[^A-Za-z0-9]/g, "-");
  if (name.length <= CLAUDE_NAME_MAX) return name;
  return `${name.slice(0, CLAUDE_NAME_MAX)}-${Math.abs(claudeHash(cwd)).toString(36)}`;
}

/** `read()`, or null with a note naming `path` when the file system refuses it. */
export function attempt<T>(notes: string[], path: string, read: () => T): T | null {
  try {
    return read();
  } catch (error) {
    notes.push(`skipped ${path}: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/** The entries of `dir`, by name; none for no folder, a note for one that cannot be read. */
export function entries(dir: string, notes: string[]): Dirent[] {
  if (!existsSync(dir)) return [];
  const read = attempt(notes, dir, () => readdirSync(dir, { withFileTypes: true }));
  return (read ?? []).sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** The files directly in `dir` whose name ends with `suffix`, last written at or after `since`. */
export function recentFiles(
  dir: string,
  since: Date,
  notes: string[],
  suffix = /\.jsonl$/,
): string[] {
  return entries(dir, notes)
    .filter(({ name }) => suffix.test(name))
    .map(({ name }) => join(dir, name))
    .filter((file) => {
      const stat = attempt(notes, file, () => statSync(file));
      return stat?.isFile() === true && stat.mtimeMs >= since.getTime();
    });
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** The JSON objects among the first `bytes` of `file`; a cut last line is skipped. */
export function headObjects(file: string, bytes = HEAD_BYTES): Record<string, unknown>[] {
  const fd = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(bytes);
    return parsed(buffer.toString("utf8", 0, readSync(fd, buffer, 0, bytes, 0)));
  } finally {
    closeSync(fd);
  }
}

/** The JSON objects among the lines of `lines`. */
function parsed(lines: string): Record<string, unknown>[] {
  return lines.split("\n").flatMap((line) => {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch (error) {
      if (error instanceof SyntaxError) return [];
      throw error;
    }
    return isObject(value) ? [value] : [];
  });
}

const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);

function date(value: unknown): Date | null {
  const time = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isNaN(time) ? null : new Date(time);
}

/** A Claude Code transcript's head: the first line's `cwd` and the first line's `timestamp`. */
export function claudeHead(objects: readonly Record<string, unknown>[]): Head {
  const cwd = objects.map((line) => text(line.cwd)).find((value) => value !== null) ?? null;
  const start = objects.map((line) => date(line.timestamp)).find((value) => value !== null) ?? null;
  return { id: null, cwd, start };
}

/** An omp session file's head: its `session` header's `id`, `cwd` and `timestamp`. */
export function ompHead(objects: readonly Record<string, unknown>[]): Head {
  const header = objects.find((line) => line.type === "session");
  if (header === undefined) return { id: null, cwd: null, start: null };
  return { id: text(header.id), cwd: text(header.cwd), start: date(header.timestamp) };
}

/** Whether a session with this head ran in `query.root` and began at or after `query.since`. */
function counts(head: Head, query: SessionQuery): boolean {
  return head.cwd === query.root && head.start !== null && head.start >= query.since;
}

/**
 * Claude Code's transcripts of the work tree: `<config>/projects/<claudeProjectDir(root)>/<id>.jsonl`,
 * `<config>` being `CLAUDE_CONFIG_DIR` or `~/.claude`, the file name the session id. The folder name
 * is lossy (`/a/b-c` and `/a/b.c` share one), so the transcript's own `cwd` decides. Subagent
 * transcripts in a session's subfolder are not read.
 */
function claudeSessions(query: SessionQuery, notes: string[]): SessionFile[] {
  const config = query.env.CLAUDE_CONFIG_DIR ?? join(query.home, ".claude");
  const dir = join(config, "projects", claudeProjectDir(query.root));
  return recentFiles(dir, query.since, notes).flatMap((file) => {
    const head = attempt(notes, file, () => claudeHead(headObjects(file)));
    if (head === null || !counts(head, query)) return [];
    return [{ id: file.slice(dir.length + 1, -".jsonl".length), file, format: "claude" as const }];
  });
}

/**
 * omp's session files of the work tree: `~/.omp/agent/sessions/<folder>/<time>_<id>.jsonl`. omp
 * names the folder after the working directory in more than one way (relative to the home folder,
 * hashed), so every folder is looked in and the `session` header decides; its `id` is the session
 * id the omp hook sends. Subagent sessions in a session's subfolder are `findSubagentSessions`'s.
 */
function ompSessions(query: SessionQuery, notes: string[]): SessionFile[] {
  const sessions = join(query.home, ".omp", "agent", "sessions");
  const folders = entries(sessions, notes).filter((entry) => entry.isDirectory());
  return folders.flatMap(({ name: folder }) =>
    recentFiles(join(sessions, folder), query.since, notes).flatMap((file) => {
      const head = attempt(notes, file, () => ompHead(headObjects(file)));
      if (head?.id == null || !counts(head, query)) return [];
      return [{ id: head.id, file, format: "omp" as const }];
    }),
  );
}

/** The folders `<yyyy>/<mm>/<dd>` below `sessions` that can hold a session begun at `since` or later. */
function codexDays(sessions: string, since: Date, notes: string[]): string[] {
  // Codex names them in local time: a day earlier covers every time zone.
  const first = new Date(since.getTime() - 86_400_000).toISOString().slice(0, 10);
  const below = (dir: string) => entries(dir, notes).filter((entry) => entry.isDirectory());
  return below(sessions).flatMap(({ name: year }) =>
    below(join(sessions, year)).flatMap(({ name: month }) =>
      below(join(sessions, year, month))
        .filter(({ name: day }) => `${year}-${month}-${day}` >= first)
        .map(({ name: day }) => join(sessions, year, month, day)),
    ),
  );
}

/** The text the first `bytes` of a session file hold; of a compressed one what they unpack to. */
function prefixText(file: string, fd: number, bytes: number): string {
  const buffer = Buffer.alloc(bytes);
  const read = buffer.subarray(0, readSync(fd, buffer, 0, bytes, 0));
  if (!file.endsWith(".zst")) return read.toString("utf8");
  // Flushed, not finished: the prefix ends in the middle of the compressed frame.
  return zstdDecompressSync(read, { finishFlush: constants.ZSTD_e_flush }).toString("utf8");
}

/** The first line of a session file, compressed or not; no more of the file is read than it takes. */
function firstLine(file: string): string {
  const { size } = statSync(file);
  const fd = openSync(file, "r");
  try {
    for (let bytes = HEAD_BYTES; ; bytes *= 4) {
      const text = prefixText(file, fd, Math.min(bytes, size));
      const end = text.indexOf("\n");
      if (end !== -1) return text.slice(0, end);
      if (bytes >= size) return text;
    }
  } finally {
    closeSync(fd);
  }
}

/**
 * A Codex session file's head: `id`, `cwd` and `timestamp` of its first line, the `session_meta`.
 * The line holds the instructions too and can be longer than `HEAD_BYTES`.
 */
export function codexHead(file: string): Head {
  const line = firstLine(file);
  const meta = parsed(line).find(({ type }) => type === "session_meta")?.payload;
  if (!isObject(meta)) return { id: null, cwd: null, start: null };
  return { id: text(meta.id), cwd: text(meta.cwd), start: date(meta.timestamp) };
}

/**
 * Codex's session files of the work tree:
 * `<codex home>/sessions/<yyyy>/<mm>/<dd>/rollout-<time>-<id>.jsonl`, compressed as `.jsonl.zst` once idle, the
 * codex home being `CODEX_HOME` or `~/.codex`. The folder is the day the session began, so the
 * first line decides where it ran. A subagent has a file of its own with its own id.
 */
function codexSessions(query: SessionQuery, notes: string[]): SessionFile[] {
  const home = query.env.CODEX_HOME ?? join(query.home, ".codex");
  return codexDays(join(home, "sessions"), query.since, notes).flatMap((day) =>
    recentFiles(day, query.since, notes, /^rollout-.*\.jsonl(?:\.zst)?$/).flatMap((file) => {
      const head = attempt(notes, file, () => codexHead(file));
      if (head?.id == null || !counts(head, query)) return [];
      return [{ id: head.id, file, format: "codex" as const }];
    }),
  );
}

/**
 * The note for a work tree whose sessions Cursor may run: its stop hook is in the tree's or the
 * user's hooks file. Cursor documents no file that holds a session's token counts, so there is
 * nothing to read, and an estimate would pass for a measurement.
 */
function cursorNotes({ root, home }: SessionQuery, notes: string[]): string[] {
  const wired = [root, home].some((dir) => {
    const file = join(dir, stopHookPath("cursor"));
    const hooks = existsSync(file) ? attempt(notes, file, () => readFileSync(file, "utf8")) : null;
    return hooks?.includes(" hook stop --harness cursor") === true;
  });
  return wired
    ? ["Cursor sessions are not measured: Cursor documents no file with their token counts"]
    : [];
}

/**
 * The Claude Code, omp and Codex sessions that ran in the work tree's top level and began at or
 * after `since`, in this order, and with Cursor's hook wired the note that its are not measured. A file or folder the file system refuses (gone since it was
 * listed, no permission) is skipped with a note.
 */
export function findSessions(query: SessionQuery): FoundSessions {
  const notes: string[] = [];
  const sessions = [
    ...claudeSessions(query, notes),
    ...ompSessions(query, notes),
    ...codexSessions(query, notes),
  ];
  return { sessions, notes: [...notes, ...cursorNotes(query, notes)] };
}
