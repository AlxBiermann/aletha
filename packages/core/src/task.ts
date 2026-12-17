import { z } from "zod";
import type { TextHash } from "./repo-signals-files.ts";

// A task of the local tracker (docs/architecture/local-mode.md, "Tasks"): `.aletha/tasks/<N>.md`,
// a title line and a body the user and the agent edit, and `.aletha/tasks/<N>.json`, the record
// only the CLI writes. The body grammar is this repo's ticket lint (`tools/ticket/body.mjs`,
// `tools/ticket/scope.mjs`) without `## PRD` and `## Related`. Pure; no IO.

/** The task store under the state root. */
export const TASKS_DIR = ".aletha/tasks";
export const TASK_STATUSES = ["Backlog", "Ready", "In progress", "Done"] as const;
export const TASK_PRIORITIES = ["P0", "P1", "P2"] as const;
export const TASK_SIZES = ["XS", "S", "M", "L", "XL"] as const;
const PR_TYPES: Record<string, string> = { feature: "feat", bugfix: "fix", chore: "chore" };
const TASK_PLAYBOOKS = Object.keys(PR_TYPES);
const SECTIONS = ["Goal", "Proof criteria", "Scope", "Blocked by", "Playbook"] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

/** A task file: its title and the body after the title line, which starts at line `bodyStart`. */
export interface TaskFile {
  readonly title: string;
  readonly body: string;
  readonly bodyStart: number;
}

/**
 * The title of the first non-blank line `# <title>` and the body after it without leading and
 * trailing blank lines, or null when that line is no `# <title>`. `bodyStart` is the line of the
 * file the body's first line has.
 */
export function parseTaskFile(text: string): TaskFile | null {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const first = lines.findIndex((line) => line.trim() !== "");
  const title = first === -1 ? undefined : /^# (.+)$/.exec(lines[first] ?? "")?.[1]?.trim();
  if (title === undefined || title === "") return null;
  const rest = lines.slice(first + 1);
  const start = rest.findIndex((line) => line.trim() !== "");
  const body = start === -1 ? "" : `${rest.slice(start).join("\n").trimEnd()}\n`;
  return { title, body, bodyStart: first + 2 + Math.max(start, 0) };
}

/** A line of a body with its number in the file. */
interface Line {
  readonly n: number;
  readonly text: string;
}

/** A `## ` section: its heading's line and its content lines (no fenced code, no comments). */
interface Section {
  readonly name: string;
  readonly heading: number;
  readonly lines: Line[];
}

/** The lines of `body`, numbered from `firstLine`, without fenced code and its markers. */
function unfencedLines(body: readonly string[], firstLine: number): Line[] {
  const lines: Line[] = [];
  let fence: string | null = null;
  body.forEach((text, i) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(text)?.[1];
    if (fence === null && marker === undefined) lines.push({ n: firstLine + i, text });
    else if (fence === null) fence = marker ?? null;
    // A fence closes on a marker of its character at least as long as its opening one.
    else if (marker?.startsWith(fence[0] ?? "") && marker.length >= fence.length) fence = null;
  });
  return lines;
}

/**
 * The `## ` sections of `body`, whose first line is line `firstLine`. Fenced code is dropped and
 * holds no heading; a `# ` heading ends a section.
 */
function scanSections(body: string, firstLine: number): Section[] {
  const sections: Section[] = [];
  let current: Section | null = null;
  for (const line of unfencedLines(body.split("\n"), firstLine)) {
    const name = /^## (?!#)(.+?)\s*$/.exec(line.text)?.[1];
    if (name !== undefined) {
      current = { name, heading: line.n, lines: [] };
      sections.push(current);
    } else if (line.text.startsWith("# ")) current = null;
    else current?.lines.push(line);
  }
  return sections.map((section) => ({ ...section, lines: withoutComments(section.lines) }));
}

/**
 * `lines` with every closed HTML comment removed, also one that spans lines; each line keeps its
 * number. An unclosed `<!--` stays content, as the ticket lint reads it.
 */
function withoutComments(lines: readonly Line[]): Line[] {
  const text = lines
    .map((line) => line.text)
    .join("\n")
    .replace(/<!--[\s\S]*?-->/g, (comment) => "\n".repeat(comment.split("\n").length - 1));
  return text.split("\n").map((kept, i) => ({ n: lines[i]?.n ?? 0, text: kept.trimEnd() }));
}

const at = (n: number, message: string): string => `line ${String(n)}: ${message}`;

// A ticked box counts, as it does for the frozen criteria.
const PROOF_LINE = /^- \[[ xX]\] \*\*(P\d+)\*\* .+/;
const PROOF_FORMAT = '"- [ ] **P<n>** <behavior>"';

function proofCriteria(section: Section, content: readonly Line[]) {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const { n, text } of content) {
    if (!/^[-*] /.test(text) && !/\*\*P\d+\*\*/.test(text)) continue;
    const id = PROOF_LINE.exec(text)?.[1];
    if (id === undefined) {
      problems.push(at(n, `"## Proof criteria" line "${text}" does not match ${PROOF_FORMAT}`));
    } else if (ids.has(id)) problems.push(at(n, `proof id ${id} is used twice`));
    else ids.add(id);
  }
  if (ids.size === 0 && problems.length === 0) {
    const message = `"## Proof criteria" needs at least one line like ${PROOF_FORMAT}`;
    problems.push(at(section.heading, message));
  }
  return { problems, ids };
}

/** Missing runs in criterion order. A malformed edit must not silently remove a required proof. */
export function missingTaskProofs(body: string, runs: readonly { id: string }[]): string[] {
  const sections = scanSections(body.replace(/\r\n?/g, "\n"), 1).filter(
    (section) => section.name === "Proof criteria",
  );
  const [section] = sections;
  if (section === undefined || sections.length !== 1)
    throw new TaskError(['expected one "## Proof criteria"']);
  const { problems, ids } = proofCriteria(section, section.lines);
  if (problems.length > 0) throw new TaskError(problems);
  for (const run of runs) ids.delete(run.id);
  return [...ids];
}

const SCOPE_FORMAT = '"- `<glob>` [note]"';
const SCOPE_BULLET = /^- `([^`]+)`(?:\s+.*)?$/;

/** Why `glob` is not a repo-relative glob of the supported subset, or null. */
function globProblem(glob: string): string | null {
  if (/\s/.test(glob)) return "contains whitespace";
  const char = /[{}[\]!]/.exec(glob)?.[0];
  if (char !== undefined) return `uses unsupported "${char}"; only *, ? and ** are supported`;
  if (glob.startsWith("/")) return 'starts with "/"; paths are relative to the repository root';
  const segments = glob.split("/");
  if (segments.includes("")) return "has an empty segment";
  const dots = segments.find((segment) => segment === "." || segment === "..");
  if (dots !== undefined) return `has a "${dots}" segment`;
  if (segments.some((segment) => segment.includes("**") && segment !== "**")) {
    return 'uses "**" inside a segment; "**" must be a whole segment';
  }
  return null;
}

function scopeProblems(section: Section, content: readonly Line[]): string[] {
  if (content.length === 1 && content[0]?.text.trim() === "none") {
    const n = content[0].n;
    return [at(n, `"## Scope" is "none"; list the paths the task changes as ${SCOPE_FORMAT}`)];
  }
  return content.flatMap(({ n, text }) => {
    const glob = SCOPE_BULLET.exec(text)?.[1];
    if (glob === undefined) return [at(n, `"## Scope" line "${text}" is not ${SCOPE_FORMAT}`)];
    const problem = globProblem(glob);
    return problem === null ? [] : [at(n, `"## Scope" glob "${glob}" ${problem}`)];
  });
}

const BLOCKED_BY = /^(none|#[1-9]\d*(\s*,\s*#[1-9]\d*)*)$/;

function blockedByProblems(section: Section, content: readonly Line[]): string[] {
  const text = content.map((line) => line.text.trim()).join(" ");
  if (content.length === 1 && BLOCKED_BY.test(text)) return [];
  const n = content[0]?.n ?? section.heading;
  return [at(n, `"## Blocked by" must be "none" or one line like "#1, #2"; got "${text}"`)];
}

function playbookProblems(section: Section, content: readonly Line[]): string[] {
  const text = content.map((line) => line.text.trim()).join(" ");
  if (content.length === 1 && TASK_PLAYBOOKS.includes(text)) return [];
  const n = content[0]?.n ?? section.heading;
  return [at(n, `"## Playbook" must be one of ${TASK_PLAYBOOKS.join(", ")}; got "${text}"`)];
}

type SectionRule = (section: Section, content: readonly Line[]) => string[];

const RULES: Record<(typeof SECTIONS)[number], SectionRule | null> = {
  Goal: null,
  "Proof criteria": (section, content) => proofCriteria(section, content).problems,
  Scope: scopeProblems,
  "Blocked by": blockedByProblems,
  Playbook: playbookProblems,
};

/**
 * The problems of a task body whose first line is line `firstLine` of its file, one message per
 * problem naming its line; empty when the task may be Ready. Each of the five sections once and
 * not empty (fenced code and HTML comments are no content), then each section's grammar.
 */
export function lintTaskBody(body: string, firstLine = 1): string[] {
  const sections = scanSections(body.replace(/\r\n?/g, "\n"), firstLine);
  const problems: string[] = [];
  for (const name of SECTIONS) {
    const found = sections.filter((section) => section.name === name);
    const [section, second] = found;
    if (section === undefined) {
      problems.push(`section "## ${name}" is missing`);
      continue;
    }
    if (second !== undefined) {
      problems.push(at(second.heading, `section "## ${name}" appears more than once`));
    }
    const content = section.lines.filter((line) => line.text.trim() !== "");
    if (content.length === 0) problems.push(at(section.heading, `section "## ${name}" is empty`));
    else problems.push(...(RULES[name]?.(section, content) ?? []));
  }
  return problems;
}

/** The record `<N>.json` of a task. */
export interface TaskRecord {
  schema: 1;
  id: number;
  status: TaskStatus;
  priority: (typeof TASK_PRIORITIES)[number] | null;
  size: (typeof TASK_SIZES)[number] | null;
  parent: number | null;
  needsHuman: boolean;
  question: string | null;
  branch: string | null;
  createdAt: string;
  prUrl?: string | undefined;
}

export const taskPullUrl = z.string().refine((value) => {
  const url = URL.parse(value);
  return (
    url !== null &&
    /^https?:\/\//.test(value) &&
    !url.username &&
    !url.password &&
    !/[\s\p{Cc}]/u.test(value)
  );
}, "must be an HTTP(S) URL without credentials");

/** The schema of the record of task `id`: its `id` key must name it. */
function recordSchema(id: number): z.ZodType<TaskRecord> {
  return z.strictObject(
    {
      schema: z.literal(1, { error: "must be 1" }),
      id: z.literal(id, { error: `must be ${String(id)}, the number of its file` }),
      status: z.enum(TASK_STATUSES, { error: `must be one of ${TASK_STATUSES.join(", ")}` }),
      priority: z
        .enum(TASK_PRIORITIES, { error: `must be one of ${TASK_PRIORITIES.join(", ")} or null` })
        .nullable(),
      size: z
        .enum(TASK_SIZES, { error: `must be one of ${TASK_SIZES.join(", ")} or null` })
        .nullable(),
      parent: z
        .number({ error: "must be a task number or null" })
        .int("must be a task number or null")
        .positive("must be a task number or null")
        .refine((parent) => parent !== id, "must not be the task itself")
        .nullable(),
      needsHuman: z.boolean({ error: "must be true or false" }),
      question: z.string({ error: "must be a string or null" }).nullable(),
      branch: z.string({ error: "must be a branch name or null" }).min(1).nullable(),
      createdAt: z.iso.datetime({ error: "must be an ISO 8601 time" }),
      prUrl: taskPullUrl.optional(),
    },
    // An unknown key keeps zod's message, which names it.
    {
      error: (issue) => (issue.code === "unrecognized_keys" ? undefined : "must be a JSON object"),
    },
  );
}

/** An invalid record; `issues` holds one `<key>: <message>` line per problem. */
export class TaskError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "TaskError";
    this.issues = issues;
  }
}

/** Validates the parsed JSON of `<id>.json`; throws a `TaskError` naming each key. */
export function parseTaskRecord(input: unknown, id: number): TaskRecord {
  const result = recordSchema(id).safeParse(input);
  if (result.success) return result.data;
  throw new TaskError(issueLines(result.error));
}

/** One `<key>: <message>` line per issue of `error`. */
function issueLines(error: z.ZodError): string[] {
  return error.issues.map(
    (issue) =>
      `${issue.path.length === 0 ? "(root)" : issue.path.map(String).join(".")}: ${issue.message}`,
  );
}

/** A task as the rules below read it: its record, its title and its body. */
export interface TaskEntry {
  readonly record: TaskRecord;
  readonly title: string;
  readonly body: string;
  /** The line of `<N>.md` the body starts at. */
  readonly bodyStart: number;
}

/** The task numbers the `## Blocked by` section of `body` names; none without that section. */
function taskBlockers(body: string): number[] {
  const section = scanSections(body.replace(/\r\n?/g, "\n"), 1).find(
    (found) => found.name === "Blocked by",
  );
  const text = section?.lines.map((line) => line.text).join("\n") ?? "";
  return [...text.matchAll(/#([1-9]\d*)/g)].map((match) => Number(match[1]));
}

const label = (task: TaskEntry): string => `#${String(task.record.id)} ${task.title}`;

/** Priority order: P0, P1, P2, then none; within a priority, by id. */
function byPriority(a: TaskEntry, b: TaskEntry): number {
  const rank = (task: TaskEntry): number => {
    const { priority } = task.record;
    return priority === null ? TASK_PRIORITIES.length : TASK_PRIORITIES.indexOf(priority);
  };
  return rank(a) - rank(b) || a.record.id - b.record.id;
}

/** The blockers of `task` that are not Done, each as `#<N> (<status>)`. */
function openBlockers(task: TaskEntry, tasks: readonly TaskEntry[]): string[] {
  return taskBlockers(task.body).flatMap((id) => {
    const blocker = tasks.find((known) => known.record.id === id);
    if (blocker?.record.status === "Done") return [];
    return [`#${String(id)} (${blocker?.record.status ?? "no such task"})`];
  });
}

/**
 * What `aletha task next` prints for `tasks` and the policy's `wip.maxInProgress`: one decision
 * (continue the lowest In progress task when the limit is reached; else start the first Ready task
 * without `needsHuman` whose blockers are all Done; else groom the first Backlog task without
 * `needsHuman` that no task names as `parent`; else nothing to do), then one `waiting:` line per
 * task that waits for the human. Ready and Backlog go by priority, then id.
 */
export function nextTask(tasks: readonly TaskEntry[], maxInProgress: number): string[] {
  const sorted = [...tasks].sort((a, b) => a.record.id - b.record.id);
  const open = sorted.filter((task) => !task.record.needsHuman).sort(byPriority);
  const inProgress = sorted.filter((task) => task.record.status === "In progress");
  const parents = new Set(sorted.map((task) => task.record.parent));
  const ready = open.find(
    (task) => task.record.status === "Ready" && openBlockers(task, tasks).length === 0,
  );
  const backlog = open.find(
    (task) => task.record.status === "Backlog" && !parents.has(task.record.id),
  );
  const [current] = inProgress;
  let decision = "nothing to do";
  if (current !== undefined && inProgress.length >= maxInProgress) {
    decision = `continue: ${label(current)} (${current.record.branch ?? "no branch"})`;
  } else if (ready !== undefined) decision = `start: ${label(ready)}`;
  else if (backlog !== undefined) decision = `groom: ${label(backlog)}`;
  const waiting = sorted
    .filter((task) => task.record.needsHuman)
    .map((task) => `waiting: ${label(task)}: ${task.record.question ?? "(no question)"}`);
  return [decision, ...waiting];
}

/**
 * Why `aletha task start` may not start or resume `task` of `tasks`, one line per problem: a
 * status other than Ready or In progress, a body the lint refuses, a blocker that is not Done, or
 * the WIP limit `maxInProgress` reached by other tasks. Empty when it may.
 */
export function startRefusals(
  task: TaskEntry,
  tasks: readonly TaskEntry[],
  maxInProgress: number,
): string[] {
  const id = `#${String(task.record.id)}`;
  const { status } = task.record;
  if (status !== "Ready" && status !== "In progress") {
    const why = status === "Done" ? "it is Done" : `it is ${status}; set it Ready first`;
    return [`${id} cannot be started: ${why}`];
  }
  const problems = lintTaskBody(task.body, task.bodyStart).map(
    (problem) => `${id} is not ready: ${problem}`,
  );
  const blockers = openBlockers(task, tasks);
  if (blockers.length > 0) {
    problems.push(`${id} is blocked by ${blockers.join(", ")}; each must be Done first`);
  }
  const others = tasks.filter(
    (other) => other.record.status === "In progress" && other.record.id !== task.record.id,
  );
  if (others.length >= maxInProgress) {
    const names = others.map((other) => `#${String(other.record.id)}`).join(", ");
    problems.push(
      `the WIP limit (wip.maxInProgress ${String(maxInProgress)}) is reached by ${names}; finish one first`,
    );
  }
  return problems;
}

/**
 * The branch of task `id`: `<prefix><id>-<slug>`, the slug of `title` lower case ASCII with every
 * run of other characters as one `-`, at most 40 characters (`task` when nothing is left).
 */
export function taskBranch(prefix: string, id: number, title: string): string {
  const words = title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const slug = words.slice(0, 40).replace(/-+$/, "") || "task";
  return `${prefix}${String(id)}-${slug}`;
}

/** Records to close, child first. A repeat can finish a chain interrupted between writes. */
export function taskCompletions(task: TaskRecord, tasks: readonly TaskEntry[]): TaskRecord[] {
  const close: TaskRecord[] = [];
  const seen = new Set<number>();
  let current = task;
  for (;;) {
    const { id, parent } = current;
    if (seen.has(id)) throw new TaskError([`parent cycle at #${String(id)}`]);
    seen.add(id);
    if (current.status !== "Done") close.push({ ...current, status: "Done" });
    if (parent === null) return close;
    const pending = tasks.some(
      ({ record }) => record.parent === parent && record.id !== id && record.status !== "Done",
    );
    if (pending) return close;
    const next = tasks.find(({ record }) => record.id === parent);
    if (!next) throw new TaskError([`missing parent #${String(parent)}`]);
    current = next.record;
  }
}

/**
 * The content lines of the last `## <name>` section of `body` as Stage 0's `parseSections` reads
 * them: up to the next `## ` or `# ` heading outside fenced code, fenced code kept as content.
 */
function rawSection(body: string, name: string): string[] {
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  let end = lines.length;
  for (const { n, text } of unfencedLines(lines, 0).reverse()) {
    const h2 = /^## (?!#)(.+?)\s*$/.exec(text)?.[1];
    if (h2 === name) return lines.slice(n + 1, end);
    if (h2 !== undefined || text.startsWith("# ")) end = n;
  }
  return [];
}

/** Keep Markdown (including fenced examples) for display, but read the playbook as lint does. */
export function taskSections(body: string) {
  const playbook = scanSections(body, 1).find((section) => section.name === "Playbook");
  const name = playbook?.lines
    .map((line) => line.text)
    .join("\n")
    .trim();
  const type = name && Object.hasOwn(PR_TYPES, name) ? PR_TYPES[name] : undefined;
  if (!type) throw new TaskError([`expected a playbook: ${TASK_PLAYBOOKS.join(", ")}`]);
  return {
    goal: rawSection(body, "Goal").join("\n").trim(),
    criteria: rawSection(body, "Proof criteria").join("\n").trim(),
    type,
  };
}

/**
 * The `## Proof criteria` section of `body` as `aletha task start` freezes and hashes it, Stage 0's
 * normalisation (`tools/ticket/criteria.mjs`): LF line endings, HTML comments dropped, trimmed,
 * trailing blanks removed from every line, and every ticked box unticked. Null when there is no
 * such section or it is empty; a repeated section counts by its last.
 */
export function normaliseTaskCriteria(body: string): string | null {
  const text = rawSection(body, "Proof criteria")
    .join("\n")
    .replace(/<!--[\s\S]*?-->/g, "")
    .trim();
  if (text === "") return null;
  return text
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, "").replace(/^(\s*[-*] )\[[xX]\]/, "$1[ ]"))
    .join("\n");
}

/** `criteria.json` of a task's evidence folder: Stage 0's record (`validateCriteria`). */
export interface FrozenCriteria {
  schema: 1;
  issue: number;
  /** The sha256 of `criteria`, lowercase hex. */
  hash: string;
  criteria: string;
  /** `YYYY-MM-DD`. */
  frozenAt: string;
  changes: { at: string; hash: string; reason: string }[];
  /** Before the first explained edit, `hash` itself is the original hash. */
  originalHash?: string | undefined;
  /** Last successful `task done`, bound to the criteria, runs and transcripts it verified. */
  verified?: { at: string; hash: string } | undefined;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The record that freezes the normalised `criteria` of task `issue` on day `at`. */
export function freezeTaskCriteria(
  issue: number,
  criteria: string,
  at: string,
  hash: TextHash,
): FrozenCriteria {
  return { schema: 1, issue, hash: hash(criteria), criteria, frozenAt: at, changes: [] };
}

/** The schema of `criteria.json` of task `issue`, whose `hash` must be `hash` of its text. */
function frozenSchema(issue: number, hash: TextHash): z.ZodType<FrozenCriteria> {
  const sha256 = z.string().regex(/^[0-9a-f]{64}$/, "must be 64 lowercase hex characters");
  const day = z
    .string({ error: "must be a YYYY-MM-DD date" })
    .regex(DAY, "must be a YYYY-MM-DD date");
  return z
    .strictObject({
      schema: z.literal(1, { error: "must be 1" }),
      issue: z.literal(issue, { error: `must be ${String(issue)}` }),
      hash: sha256,
      criteria: z.string({ error: "must be the normalised criteria text" }).min(1),
      frozenAt: day,
      changes: z.array(
        z.strictObject({
          at: day,
          hash: sha256,
          reason: z.string().regex(/\S/, "must not be blank"),
        }),
      ),
      originalHash: sha256.optional(),
      verified: z.strictObject({ at: z.iso.date(), hash: sha256 }).optional(),
    })
    .refine((record) => record.hash === hash(record.criteria), {
      path: ["hash"],
      message: 'is not the sha256 of "criteria"; the frozen record was edited',
    });
}

/** Validates the parsed `criteria.json` of task `issue`; throws a `TaskError` naming each key. */
export function parseFrozenCriteria(input: unknown, issue: number, hash: TextHash): FrozenCriteria {
  const result = frozenSchema(issue, hash).safeParse(input);
  if (result.success) return result.data;
  throw new TaskError(issueLines(result.error));
}
