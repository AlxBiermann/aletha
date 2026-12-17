// The task store of the local tracker: `.aletha/tasks/` under the state root
// (docs/architecture/local-mode.md, "Tasks"). Reads every task or none; writes a record by temp
// file and rename, and takes a new task's number by linking its record into place.
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { TASKS_DIR, TaskError, parseTaskFile, parseTaskRecord } from "@aletha/core";
import type { Policy, TaskRecord } from "@aletha/core";
import { LocalError, stateRoot, workTreeTop } from "../local/index.ts";
import { DEFAULT_POLICY_PATH, readPolicyFile } from "../policy/index.ts";

/** A refusal of a `task` command: its lines go to stderr and the command exits 1. */
export class TaskFailure extends Error {
  readonly lines: readonly string[];

  constructor(lines: readonly string[]) {
    super(lines.join("\n"));
    this.lines = lines;
  }
}

/** A task as the store holds it. */
export interface Task {
  readonly record: TaskRecord;
  readonly title: string;
  readonly body: string;
  /** The line of `<N>.md` the body starts at. */
  readonly bodyStart: number;
  /** The absolute path of `<N>.md`. */
  readonly file: string;
}

/** The local tracker of a work tree: where it is and the policy that names it. */
export interface Tracker {
  /** The top folder of the work tree. */
  readonly top: string;
  /** The state root: the local folder, or the work tree when it keeps its Aletha files. */
  readonly root: string;
  readonly policy: Policy;
  /** `.aletha/tasks` under the state root. */
  readonly dir: string;
}

/**
 * The local tracker of the work tree around `cwd`: its task folder is `.aletha/tasks` under its
 * state root. Refused outside a git work tree, when the state root's policy cannot be read, and
 * when its tracker is not `local`.
 */
export function localTracker(cwd: string): Tracker {
  let top: string;
  let root: string;
  try {
    top = workTreeTop(cwd);
    root = stateRoot(top);
  } catch (error) {
    if (!(error instanceof LocalError)) throw error;
    throw new TaskFailure([`task: ${error.message}`]);
  }
  const path = join(root, DEFAULT_POLICY_PATH);
  const read = readPolicyFile(path);
  if ("problems" in read) {
    throw new TaskFailure([`task: cannot read the policy ${path}: ${read.problems.join("; ")}`]);
  }
  const tracker = read.policy.tracker?.adapter ?? "github-labels";
  if (tracker !== "local") {
    throw new TaskFailure([
      `task: this repository's tracker is ${tracker}; aletha task works on the local tracker`,
    ]);
  }
  return { top, root, policy: read.policy, dir: join(root, TASKS_DIR) };
}

/** The task folder of the work tree around `cwd` (`localTracker`). */
export function tasksFolder(cwd: string): string {
  return localTracker(cwd).dir;
}

const TASK_FILE = /^([1-9]\d*)\.(md|json)$/;

/** The numbers with a `.md` and with a `.json` file in `dir`, and the entries that are neither. */
function listFolder(dir: string): { md: Set<number>; json: Set<number>; problems: string[] } {
  const found = { md: new Set<number>(), json: new Set<number>(), problems: [] as string[] };
  if (!existsSync(dir)) return found;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const match = TASK_FILE.exec(entry.name);
    if (match === null || !entry.isFile()) {
      found.problems.push(`${join(dir, entry.name)}: not a task file (<N>.md or <N>.json)`);
      continue;
    }
    found[match[2] === "md" ? "md" : "json"].add(Number(match[1]));
  }
  return found;
}

/** The text of `path`, or the problem naming it when it cannot be read. */
function readText(path: string): string | string[] {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    return [`${path}: cannot be read: ${(error as Error).message}`];
  }
}

/** The record in `path` of task `id`, or the problems naming the file. */
function readRecord(path: string, id: number): TaskRecord | string[] {
  const text = readText(path);
  if (Array.isArray(text)) return text;
  try {
    return parseTaskRecord(JSON.parse(text), id);
  } catch (error) {
    if (error instanceof TaskError) return error.issues.map((issue) => `${path}: ${issue}`);
    if (error instanceof SyntaxError) return [`${path}: ${error.message}`];
    throw error;
  }
}

/** Task `id` of `dir`, both files there, or the problems naming the files. */
function readTask(dir: string, id: number): Task | string[] {
  const file = join(dir, `${String(id)}.md`);
  const record = readRecord(join(dir, `${String(id)}.json`), id);
  const text = readText(file);
  const parsed = Array.isArray(text) ? null : parseTaskFile(text);
  const problems = Array.isArray(record) ? record : [];
  if (Array.isArray(text)) problems.push(...text);
  else if (parsed === null) problems.push(`${file}: the first line is not "# <title>"`);
  if (Array.isArray(record) || parsed === null) return problems;
  return { record, ...parsed, file };
}

/**
 * Every task of `dir` by number; refused, naming each file, when an entry is no task file, a
 * record does not parse, or a body or a record lacks its other half.
 */
export function readTasks(dir: string): Task[] {
  const { md, json, problems } = listFolder(dir);
  const tasks: Task[] = [];
  for (const id of [...new Set([...md, ...json])].sort((a, b) => a - b)) {
    const name = String(id);
    if (!json.has(id)) problems.push(`${join(dir, `${name}.md`)}: has no record ${name}.json`);
    else if (!md.has(id)) problems.push(`${join(dir, `${name}.json`)}: has no body ${name}.md`);
    else {
      const task = readTask(dir, id);
      if (Array.isArray(task)) problems.push(...task);
      else tasks.push(task);
    }
  }
  if (problems.length > 0) throw new TaskFailure(problems.map((problem) => `task: ${problem}`));
  return tasks;
}

/** A temp file in `dir` for `name`: a leftover is named by `readTasks` as no task file. */
const tempFor = (dir: string, name: string): string =>
  join(dir, `.${name}.${String(process.pid)}.tmp`);

/** Writes `text` to `dir/name` through a temp file and a rename. */
export function replaceFile(dir: string, name: string, text: string): void {
  const temp = tempFor(dir, name);
  writeFileSync(temp, text);
  renameSync(temp, join(dir, name));
}

const recordText = (record: TaskRecord): string => `${JSON.stringify(record, null, 2)}\n`;

/** Replaces the record of an existing task. */
export function writeRecord(dir: string, record: TaskRecord): void {
  replaceFile(dir, `${String(record.id)}.json`, recordText(record));
}

/** Writes `record` as `<id>.json` unless that file exists; whether it did. */
function claimRecord(dir: string, record: TaskRecord): boolean {
  const name = `${String(record.id)}.json`;
  const temp = tempFor(dir, name);
  writeFileSync(temp, recordText(record));
  try {
    linkSync(temp, join(dir, name));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally {
    rmSync(temp, { force: true });
  }
}

/** A new task: its title, its body, and its record without `id`. */
export interface NewTask {
  readonly title: string;
  readonly body: string;
  readonly record: Omit<TaskRecord, "id">;
}

/**
 * Files `task` in `dir` under the highest number of `existing` plus 1, the next free one when
 * another process took it first; returns the number. The record is taken first, so a number is
 * never given twice; the body follows, and without it the record is removed again.
 */
export function createTask(dir: string, existing: readonly Task[], task: NewTask): number {
  mkdirSync(dir, { recursive: true });
  let id = Math.max(0, ...existing.map((known) => known.record.id)) + 1;
  while (!claimRecord(dir, { ...task.record, id })) id += 1;
  const body = task.body === "" ? "" : `\n${task.body}`;
  try {
    replaceFile(dir, `${String(id)}.md`, `# ${task.title}\n${body}`);
  } catch (error) {
    rmSync(join(dir, `${String(id)}.json`), { force: true });
    throw error;
  }
  return id;
}
