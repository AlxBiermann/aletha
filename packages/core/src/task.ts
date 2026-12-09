import { z } from "zod";

// A task of the local tracker (docs/architecture/local-mode.md, "Tasks"): `.aletha/tasks/<N>.md`,
// a title line and a body the user and the agent edit, and `.aletha/tasks/<N>.json`, the record
// only the CLI writes. The body grammar is this repo's ticket lint (`tools/ticket/body.mjs`,
// `tools/ticket/scope.mjs`) without `## PRD` and `## Related`. Pure; no IO.

/** The task store under the state root. */
export const TASKS_DIR = ".aletha/tasks";
export const TASK_STATUSES = ["Backlog", "Ready", "In progress", "Done"] as const;
export const TASK_PRIORITIES = ["P0", "P1", "P2"] as const;
export const TASK_SIZES = ["XS", "S", "M", "L", "XL"] as const;
const TASK_PLAYBOOKS: readonly string[] = ["feature", "bugfix", "chore"];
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
function unfencedLines(body: string, firstLine: number): Line[] {
  const lines: Line[] = [];
  let fence: string | null = null;
  body.split("\n").forEach((text, i) => {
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
  for (const line of unfencedLines(body, firstLine)) {
    const name = /^## (?!#)(.+?)\s*$/.exec(line.text)?.[1];
    if (name !== undefined) {
      current = { name, heading: line.n, lines: [] };
      sections.push(current);
    } else if (line.text.startsWith("# ")) current = null;
    else current?.lines.push(line);
  }
  return sections.map((section) => ({ ...section, lines: withoutComments(section.lines) }));
}

/** `lines` with every HTML comment removed, also one that spans lines. */
function withoutComments(lines: readonly Line[]): Line[] {
  let open = false;
  return lines.map(({ n, text }) => {
    let kept = "";
    let rest = text;
    while (rest !== "") {
      const at = rest.indexOf(open ? "-->" : "<!--");
      if (at === -1) {
        if (!open) kept += rest;
        break;
      }
      if (!open) kept += rest.slice(0, at);
      rest = rest.slice(at + (open ? 3 : 4));
      open = !open;
    }
    return { n, text: kept.trimEnd() };
  });
}

const at = (n: number, message: string): string => `line ${String(n)}: ${message}`;

// A ticked box counts, as it does for the frozen criteria.
const PROOF_LINE = /^- \[[ xX]\] \*\*(P\d+)\*\* \S.*$/;
const PROOF_FORMAT = '"- [ ] **P<n>** <behavior>"';

function proofProblems(section: Section, content: readonly Line[]): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const { n, text } of content) {
    if (!/^[-*] /.test(text) && !/\*\*P\d+\*\*/.test(text)) continue;
    const id = PROOF_LINE.exec(text)?.[1];
    if (id === undefined) {
      problems.push(at(n, `"## Proof criteria" line "${text}" does not match ${PROOF_FORMAT}`));
    } else if (ids.has(id)) problems.push(at(n, `proof id ${id} is used twice`));
    ids.add(id ?? "");
  }
  ids.delete("");
  if (ids.size === 0 && problems.length === 0) {
    const message = `"## Proof criteria" needs at least one line like ${PROOF_FORMAT}`;
    problems.push(at(section.heading, message));
  }
  return problems;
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
  "Proof criteria": proofProblems,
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
}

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
  throw new TaskError(
    result.error.issues.map(
      (issue) =>
        `${issue.path.length === 0 ? "(root)" : issue.path.map(String).join(".")}: ${issue.message}`,
    ),
  );
}
