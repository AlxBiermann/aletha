// `aletha task new|list|show|set|block`: file, read and update tasks of the local tracker.
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  TASK_PRIORITIES,
  TASK_SIZES,
  TASK_STATUSES,
  blockedMarkerPath,
  lintTaskBody,
  parseTaskFile,
} from "@aletha/core";
import type { TaskFile, TaskRecord, TaskStatus } from "@aletha/core";
import {
  TaskFailure,
  createTask,
  localTracker,
  readTasks,
  replaceFile,
  tasksFolder,
  writeRecord,
} from "./store.ts";
import type { Task, Tracker } from "./store.ts";

export interface FieldOptions {
  readonly status?: string;
  readonly priority?: string;
  readonly size?: string;
}

export interface NewOptions extends FieldOptions {
  readonly parent?: string;
}

/** Runs `command`; a `TaskFailure` prints its lines to stderr and the exit code is 1. */
export function refusing(command: () => void): number {
  try {
    command();
    return 0;
  } catch (error) {
    if (!(error instanceof TaskFailure)) throw error;
    for (const line of error.lines) console.error(line);
    return 1;
  }
}

/** `value` when it is one of `known`; refused naming them. */
function oneOf<T extends string>(what: string, value: string, known: readonly T[]): T {
  const found = known.find((name) => name === value);
  if (found !== undefined) return found;
  throw new TaskFailure([`task: unknown ${what} "${value}"; known: ${known.join(", ")}`]);
}

/** A status set by hand: `Backlog` or `Ready`; the others name the command that sets them. */
function settableStatus(value: string): TaskStatus {
  const status = oneOf("status", value, TASK_STATUSES);
  if (status === "In progress" || status === "Done") {
    const by = status === "Done" ? "aletha task done" : "aletha task start <N>";
    throw new TaskFailure([`task: ${status} is never set by hand; ${by} sets it`]);
  }
  return status;
}

/** The task number `value` (`7` or `#7`); refused otherwise. */
export function taskNumber(value: string): number {
  const match = /^#?([1-9]\d*)$/.exec(value);
  if (match === null) throw new TaskFailure([`task: "${value}" is no task number`]);
  return Number(match[1]);
}

/** Task `id` of `tasks`; refused when there is none. */
export function find(tasks: readonly Task[], id: number): Task {
  const task = tasks.find((known) => known.record.id === id);
  if (task === undefined) throw new TaskFailure([`task: there is no task #${String(id)}`]);
  return task;
}

/** Refused, one line per problem, when `body` may not be Ready; `label` names the task. */
function requireReady(label: string, body: string, bodyStart: number): void {
  const problems = lintTaskBody(body, bodyStart);
  if (problems.length > 0) {
    throw new TaskFailure(problems.map((problem) => `task: ${label} is not ready: ${problem}`));
  }
}

/** The title and body of the file `path`; refused when it cannot be read or has no title line. */
function readTaskInput(path: string): TaskFile {
  let text: string;
  try {
    text = readFileSync(resolve(path), "utf8");
  } catch (error) {
    throw new TaskFailure([`task: cannot read ${path}: ${(error as Error).message}`]);
  }
  const parsed = parseTaskFile(text);
  if (parsed === null) {
    throw new TaskFailure([`task: ${path} has no title line "# <title>" as its first line`]);
  }
  return parsed;
}

/** The record of a new task from the options of `task new`, without its number. */
function newRecord(options: NewOptions, tasks: readonly Task[]): Omit<TaskRecord, "id"> {
  const { priority, size, parent } = options;
  return {
    schema: 1,
    status: settableStatus(options.status ?? "Backlog"),
    priority: priority === undefined ? null : oneOf("priority", priority, TASK_PRIORITIES),
    size: size === undefined ? null : oneOf("size", size, TASK_SIZES),
    parent: parent === undefined ? null : find(tasks, taskNumber(parent)).record.id,
    needsHuman: false,
    question: null,
    branch: null,
    createdAt: new Date().toISOString(),
  };
}

/** `aletha task new <file>`: files the task and prints `#<N>`. */
export function runNew(path: string, options: NewOptions): number {
  return refusing(() => {
    const dir = tasksFolder(process.cwd());
    const tasks = readTasks(dir);
    const record = newRecord(options, tasks);
    const { title, body, bodyStart } = readTaskInput(path);
    if (record.status === "Ready") requireReady(path, body, bodyStart);
    const same = tasks.find((task) => task.title === title && task.record.status !== "Done");
    if (same !== undefined) {
      const id = String(same.record.id);
      throw new TaskFailure([`task: #${id} is open with the same title: ${title}`]);
    }
    console.log(`#${String(createTask(dir, tasks, { title, body, record }))}`);
  });
}

/** One line of `task list`. */
function listLine({ record, title }: Task): string {
  const waits = record.needsHuman ? "  (waits for you)" : "";
  const fields = [record.status, record.priority ?? "-", record.size ?? "-", title];
  return `#${String(record.id)}  ${fields.join("  ")}${waits}`;
}

/** `aletha task list [--status <s>]`. */
export function runList(options: { readonly status?: string }): number {
  return refusing(() => {
    const status =
      options.status === undefined ? undefined : oneOf("status", options.status, TASK_STATUSES);
    const tasks = readTasks(tasksFolder(process.cwd())).filter(
      (task) => status === undefined || task.record.status === status,
    );
    if (tasks.length === 0) console.log(status === undefined ? "no tasks" : `no ${status} tasks`);
    for (const task of tasks) console.log(listLine(task));
  });
}

/** The fields line of `task show`. */
function fieldsLine(record: TaskRecord): string {
  const fields = [
    `status ${record.status}`,
    `priority ${record.priority ?? "-"}`,
    `size ${record.size ?? "-"}`,
    `parent ${record.parent === null ? "-" : `#${String(record.parent)}`}`,
    `created ${record.createdAt}`,
  ];
  if (record.branch !== null) fields.push(`branch ${record.branch}`);
  if (record.prUrl !== undefined) fields.push(`pull request ${record.prUrl}`);
  if (record.needsHuman) fields.push(`waits for you: ${record.question ?? "(no question)"}`);
  return fields.join(", ");
}

/** `aletha task show <N>`. */
export function runShow(n: string): number {
  return refusing(() => {
    const { record, title, body, file } = find(
      readTasks(tasksFolder(process.cwd())),
      taskNumber(n),
    );
    process.stdout.write(
      `#${String(record.id)} ${title}\n${fieldsLine(record)}\nfile: ${file}\n\n${body}`,
    );
  });
}

/**
 * The record of `task` with status `value`: never for a task that is In progress or Done, whose
 * status `aletha task start` and `aletha task done` own; `Ready` is linted and clears a question.
 */
function withStatus(task: Task, value: string): TaskRecord {
  const { record } = task;
  const id = `#${String(record.id)}`;
  if (record.status === "Done")
    throw new TaskFailure([`task: ${id} is Done; its status is not set by hand`]);
  if (record.status === "In progress") {
    const line = `task: ${id} is In progress; use aletha task block or aletha task done`;
    throw new TaskFailure([line]);
  }
  const status = settableStatus(value);
  if (status !== "Ready") return { ...record, status };
  requireReady(id, task.body, task.bodyStart);
  return { ...record, status, needsHuman: false, question: null };
}

/** The record of `task` with the fields `options` set. */
function withFields(task: Task, options: FieldOptions): TaskRecord {
  const record =
    options.status === undefined ? { ...task.record } : withStatus(task, options.status);
  if (options.priority !== undefined)
    record.priority = oneOf("priority", options.priority, TASK_PRIORITIES);
  if (options.size !== undefined) record.size = oneOf("size", options.size, TASK_SIZES);
  return record;
}

/** Update the stop hook's marker only after saving the decision. Undo it if the marker fails. */
function saveDecision({ dir, root }: Tracker, before: TaskRecord, after: TaskRecord): void {
  const marker = join(root, blockedMarkerPath(before.id));
  writeRecord(dir, after);
  try {
    if (after.needsHuman) {
      mkdirSync(dirname(marker), { recursive: true });
      replaceFile(dirname(marker), basename(marker), "");
    } else {
      rmSync(marker, { force: true });
    }
  } catch (error) {
    writeRecord(dir, before);
    throw new TaskFailure([`task: cannot update ${marker}: ${(error as Error).message}`]);
  }
}

/** `aletha task block <N> "<question>"`: hand the task to the human without losing its work. */
export function runBlock(n: string, question: string): number {
  return refusing(() => {
    const tracker = localTracker(process.cwd());
    const { record } = find(readTasks(tracker.dir), taskNumber(n));
    const label = `#${String(record.id)}`;
    if (record.status === "Done") throw new TaskFailure([`task: ${label} is Done`]);
    if (question.trim() === "" || /(?!\t)[\p{Cc}\u2028\u2029]/u.test(question)) {
      throw new TaskFailure([
        "task: the question must be one non-blank line without control characters except tabs",
      ]);
    }
    saveDecision(tracker, record, { ...record, status: "Backlog", needsHuman: true, question });
    console.log(`blocked: ${label}; the session can stop`);
  });
}

/** `aletha task set <N> [--status Backlog|Ready] [--priority <P>] [--size <S>]`. */
export function runSet(n: string, options: FieldOptions): number {
  return refusing(() => {
    if (
      options.status === undefined &&
      options.priority === undefined &&
      options.size === undefined
    ) {
      throw new TaskFailure(["task: set needs --status, --priority or --size"]);
    }
    const tracker = localTracker(process.cwd());
    const task = find(readTasks(tracker.dir), taskNumber(n));
    const record = withFields(task, options);
    if (options.status === "Ready") saveDecision(tracker, task.record, record);
    else writeRecord(tracker.dir, record);
    console.log(listLine({ ...task, record }));
  });
}
