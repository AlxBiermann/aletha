import { readFileSync } from "node:fs";
import { join } from "node:path";
import { attempt, entries, headObjects, isObject, ompHead, recentFiles } from "./sessions.ts";
import type { FoundSessions, Head, SessionFile, SessionQuery } from "./sessions.ts";

// omp's subagent sessions of a work tree (#764, docs/architecture/usage.md): a subagent's session
// file sits in its parent session's subfolder, `~/.omp/agent/sessions/<folder>/<parent>/<Name>.jsonl`
// (deeper for a subagent's own subagents), and its header names where the parent ran as `cwd`. An
// orchestrator in the main checkout runs ticket subagents that work in linked worktrees, so for such
// a session the first tool call that names another work tree of the repository decides.

/** Where to look and which subagent sessions count. */
export interface SubagentQuery extends SessionQuery {
  /** The work trees of the repository (`git worktree list`), `root` among them. */
  readonly worktrees: readonly string[];
}

/** A path followed by a character that cannot continue a path name, or by the end of the text. */
const PATH_END = "(?![A-Za-z0-9._-])";

/** Whether a tool call's arguments as JSON text name `path`; it is matched as JSON writes it. */
function namer(path: string): (args: string) => boolean {
  const escaped = JSON.stringify(path)
    .slice(1, -1)
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`${escaped}${PATH_END}`);
  return (args) => pattern.test(args);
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
  } catch {
    return null;
  }
}

/** The content of an entry that is an assistant message, or none. */
function assistantContent(entry: unknown): unknown[] {
  if (!isObject(entry) || entry.type !== "message" || !isObject(entry.message)) return [];
  const { role, content } = entry.message;
  return role === "assistant" && Array.isArray(content) ? (content as unknown[]) : [];
}

/** The arguments of each tool call in the assistant messages of an omp session file, as JSON. */
function* toolCallArguments(file: string): Generator<string> {
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.includes('"toolCall"')) continue;
    for (const part of assistantContent(parse(line))) {
      if (isObject(part) && part.type === "toolCall") yield JSON.stringify(part.arguments ?? null);
    }
  }
}

/** Whether the first tool call of `file` that names a work tree other than `cwd` names `root`. */
function namesRootFirst(file: string, cwd: string, query: SubagentQuery): boolean {
  const others = query.worktrees.filter((tree) => tree !== cwd).map(namer);
  const root = namer(query.root);
  for (const args of toolCallArguments(file)) {
    if (others.some((names) => names(args))) return root(args);
  }
  return false;
}

/**
 * Whether a subagent session counts toward `query.root`: it began at or after `query.since` and
 * either ran there or ran in another work tree of the repository and named `root` first.
 */
function counts(head: Head, file: string, query: SubagentQuery, notes: string[]): boolean {
  if (head.cwd === null || head.start === null || head.start < query.since) return false;
  if (head.cwd === query.root) return true;
  if (!query.worktrees.includes(head.cwd)) return false;
  const cwd = head.cwd;
  return attempt(notes, file, () => namesRootFirst(file, cwd, query)) === true;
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
