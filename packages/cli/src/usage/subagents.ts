import { closeSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { attempt, entries, headObjects, isObject, ompHead, recentFiles } from "./sessions.ts";
import type { FoundSessions, Head, SessionFile, SessionQuery } from "./sessions.ts";

// omp's subagent sessions of a work tree (#764, docs/architecture/usage.md): a subagent's session
// file sits in its parent session's subfolder, `~/.omp/agent/sessions/<folder>/<parent>/<Name>.jsonl`
// (deeper for a subagent's own subagents), and its header names where the parent ran as `cwd`. An
// orchestrator in the main checkout runs ticket subagents that work in linked worktrees, so the
// first tool call that names another work tree of the repository decides where a session worked.

/** Where to look and which subagent sessions count. */
interface SubagentQuery extends SessionQuery {
  /** The work trees of the repository (`git worktree list`), `root` among them. */
  readonly worktrees: readonly string[];
}

/** A path followed by a character that cannot continue a path name, or by the end of the text. */
const PATH_END = "(?![A-Za-z0-9._-])";
/** How much of a session file is read at a time while looking for its tool calls. */
const CHUNK_BYTES = 64 * 1024;

/** Where a tool call's arguments as JSON text name `path` (-1: not); matched as JSON writes it. */
function position(path: string): (args: string) => number {
  const escaped = JSON.stringify(path)
    .slice(1, -1)
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`${escaped}${PATH_END}`);
  return (args) => args.search(pattern);
}

/** The `*.jsonl` files at any depth in the subfolders of `dir`, last written at or after `since`. */
function nestedFiles(dir: string, since: Date, notes: string[]): string[] {
  return entries(dir, notes)
    .filter((entry) => entry.isDirectory())
    .flatMap(({ name }) => {
      const sub = join(dir, name);
      return [...recentFiles(sub, since, notes), ...nestedFiles(sub, since, notes)];
    });
}

/** A line as JSON, or null when it is none (a line still being written). */
function parse(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

/** The content of an entry that is an assistant message, or none. */
function assistantContent(entry: unknown): unknown[] {
  if (!isObject(entry) || entry.type !== "message" || !isObject(entry.message)) return [];
  const { role, content } = entry.message;
  return role === "assistant" && Array.isArray(content) ? (content as unknown[]) : [];
}

/** The next chunk of the file open as `fd`, in a buffer of its own; empty at the end. */
function readChunk(fd: number): Buffer {
  const buffer = Buffer.alloc(CHUNK_BYTES);
  return buffer.subarray(0, readSync(fd, buffer));
}

/** The lines of `file`, read a chunk at a time; stopping early leaves the rest unread. */
function* lines(file: string): Generator<string> {
  const fd = openSync(file, "r");
  try {
    let pending: Buffer[] = [];
    for (let chunk = readChunk(fd); chunk.length > 0; chunk = readChunk(fd)) {
      let start = 0;
      for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, start)) {
        yield Buffer.concat([...pending, chunk.subarray(start, end)]).toString("utf8");
        pending = [];
        start = end + 1;
      }
      pending.push(chunk.subarray(start));
    }
    const last = Buffer.concat(pending);
    if (last.length > 0) yield last.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/** The arguments of each tool call in the assistant messages of an omp session file, as JSON. */
function* toolCallArguments(file: string): Generator<string> {
  for (const line of lines(file)) {
    if (!line.includes('"toolCall"')) continue;
    for (const part of assistantContent(parse(line))) {
      if (isObject(part) && part.type === "toolCall") yield JSON.stringify(part.arguments ?? null);
    }
  }
}

/** A work tree, and where a tool call's arguments name it (`position`). */
interface Named {
  readonly tree: string;
  readonly at: (args: string) => number;
}

/** The work tree named earliest in `args`, the longer one at the same place; null for none. */
function earliest(args: string, trees: readonly Named[]): string | null {
  const named = trees
    .map(({ tree, at }) => ({ tree, index: at(args) }))
    .filter(({ index }) => index >= 0)
    .sort((a, b) => a.index - b.index || b.tree.length - a.tree.length);
  return named[0]?.tree ?? null;
}

/**
 * Where a subagent that ran in the work tree `cwd` worked: the work tree that its first tool call
 * naming a candidate names, or `cwd` when no call names one. Candidates are the work trees other
 * than `cwd`; for a subagent that ran in a linked worktree, the main checkout (`worktrees[0]`, as
 * `git worktree list` puts it first) is none either: reading its files is no work in it.
 */
function workedIn(file: string, cwd: string, worktrees: readonly string[]): string {
  const main = worktrees[0];
  const others = worktrees
    .filter((tree) => tree !== cwd && (cwd === main || tree !== main))
    .map((tree) => ({ tree, at: position(tree) }));
  for (const args of toolCallArguments(file)) {
    const named = earliest(args, others);
    if (named !== null) return named;
  }
  return cwd;
}

/**
 * Whether a subagent session counts toward `query.root`: it began at or after `query.since`, ran in
 * a work tree of the repository and worked in `root` (`workedIn`). Each session so counts for one
 * work tree at most.
 */
function counts(head: Head, file: string, query: SubagentQuery, notes: string[]): boolean {
  const cwd = head.cwd;
  if (cwd === null || head.start === null || head.start < query.since) return false;
  if (!query.worktrees.includes(cwd)) return false;
  return attempt(notes, file, () => workedIn(file, cwd, query.worktrees)) === query.root;
}

/**
 * omp's subagent sessions of the work tree: the `*.jsonl` files at any depth in the subfolders of
 * `~/.omp/agent/sessions/<folder>/`, counted by `counts`. Top-level session files are
 * `findSessions`'s; the orchestrator's is one of them and stays left out. A file or folder the file
 * system refuses is skipped with a note, a line that is no JSON without one.
 */
export function findSubagentSessions(query: SubagentQuery): FoundSessions {
  const notes: string[] = [];
  const dir = join(query.home, ".omp", "agent", "sessions");
  const folders = entries(dir, notes).filter((entry) => entry.isDirectory());
  const sessions = folders.flatMap(({ name }) =>
    nestedFiles(join(dir, name), query.since, notes).flatMap((file): SessionFile[] => {
      const head = attempt(notes, file, () => ompHead(headObjects(file)));
      if (head?.id == null || !counts(head, file, query, notes)) return [];
      return [{ id: head.id, file, format: "omp" }];
    }),
  );
  return { sessions, notes };
}
