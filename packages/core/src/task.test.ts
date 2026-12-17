import { describe, expect, it } from "vitest";
import {
  TaskError,
  freezeTaskCriteria,
  lintTaskBody,
  missingTaskProofs,
  nextTask,
  normaliseTaskCriteria,
  parseFrozenCriteria,
  parseTaskFile,
  parseTaskRecord,
  startRefusals,
  taskBranch,
  taskCompletions,
} from "./index.ts";
import type { TaskEntry, TaskRecord } from "./index.ts";

const BODY = `## Goal

Users can export a report as CSV.

## Proof criteria

- [ ] **P1** The export writes one row per entry: \`npm test -- export\` exits 0.
- [x] **P2** An empty report is refused: \`npm test -- empty\` exits 0.

## Scope

- \`src/export/**\` new
- \`src/report.ts\` shared: the menu entry
- \`docs/*.md\`

## Blocked by

none

## Playbook

feature
`;

/** `BODY` with the content of section `name` replaced by `content`. */
function withSection(name: string, content: string): string {
  return BODY.replace(new RegExp(`(## ${name}\\n\\n)[\\s\\S]*?(\\n\\n## |\\n$)`), `$1${content}$2`);
}

describe("parseTaskFile", () => {
  it("reads the title line and the body without the blank lines around it", () => {
    expect(parseTaskFile("\n# Export CSV \n\n\n## Goal\n\nx\n\n")).toEqual({
      title: "Export CSV",
      body: "## Goal\n\nx\n",
      bodyStart: 5,
    });
    expect(parseTaskFile("# Only a title")).toEqual({
      title: "Only a title",
      body: "",
      bodyStart: 2,
    });
  });

  it("is null without a # <title> first line", () => {
    expect(parseTaskFile("")).toBeNull();
    expect(parseTaskFile("## Goal\n# Title\n")).toBeNull();
    expect(parseTaskFile("#   \n")).toBeNull();
    expect(parseTaskFile("Title\n")).toBeNull();
  });
});

describe("lintTaskBody", () => {
  it("accepts a complete task, a ticked box, and blockers", () => {
    expect(lintTaskBody(BODY)).toEqual([]);
    expect(lintTaskBody(withSection("Blocked by", "#1, #12"))).toEqual([]);
    expect(lintTaskBody(withSection("Playbook", "bugfix"))).toEqual([]);
    expect(lintTaskBody(withSection("Proof criteria", "- [ ] **P1**  two spaces"))).toEqual([]);
  });

  it("names a missing, an empty and a repeated section with its line", () => {
    expect(lintTaskBody(BODY.replace("## Playbook\n\nfeature\n", ""))).toEqual([
      'section "## Playbook" is missing',
    ]);
    expect(lintTaskBody(withSection("Goal", ""))).toEqual(['line 1: section "## Goal" is empty']);
    expect(lintTaskBody(`${BODY}\n## Goal\n\nagain\n`)).toEqual([
      'line 24: section "## Goal" appears more than once',
    ]);
  });

  it("counts lines from the line the body starts at in its file", () => {
    expect(lintTaskBody(withSection("Goal", ""), 3)).toEqual([
      'line 3: section "## Goal" is empty',
    ]);
  });

  it("takes fenced code and HTML comments for no content", () => {
    expect(lintTaskBody(withSection("Goal", "```\n## Scope\ncode\n```"))).toEqual([
      'line 1: section "## Goal" is empty',
    ]);
    expect(lintTaskBody(withSection("Goal", "<!-- a\nnote -->"))).toEqual([
      'line 1: section "## Goal" is empty',
    ]);
    const hidden = withSection(
      "Proof criteria",
      "<!-- - [ ] **P1** x -->\n```\n- [ ] **P1** y\n```",
    );
    expect(lintTaskBody(hidden)).toEqual(['line 5: section "## Proof criteria" is empty']);
  });

  it("names a malformed and a repeated proof line", () => {
    const proof = "- [ ] **P1** one\n- [ ] P2 two\n  - [ ] **P3** nested\n- [ ] **P1** again";
    expect(lintTaskBody(withSection("Proof criteria", proof))).toEqual([
      'line 8: "## Proof criteria" line "- [ ] P2 two" does not match "- [ ] **P<n>** <behavior>"',
      'line 9: "## Proof criteria" line "  - [ ] **P3** nested" does not match "- [ ] **P<n>** <behavior>"',
      "line 10: proof id P1 is used twice",
    ]);
    expect(lintTaskBody(withSection("Proof criteria", "Prose only."))).toEqual([
      'line 5: "## Proof criteria" needs at least one line like "- [ ] **P<n>** <behavior>"',
    ]);
    const unclosed = withSection("Proof criteria", "- [ ] **P1** one\n<!-- open\n- [ ] P2 two");
    expect(lintTaskBody(unclosed)).toEqual([
      'line 9: "## Proof criteria" line "- [ ] P2 two" does not match "- [ ] **P<n>** <behavior>"',
    ]);
  });

  it("names each Scope line that is no bullet with one supported glob", () => {
    const scope = [
      "- `src/a b.ts`",
      "- `src/{a,b}.ts`",
      "- `/src/a.ts`",
      "- `src//a.ts`",
      "- `src/../a.ts`",
      "- `src/a**/b.ts`",
      "src/plain.ts",
      "- `src/**/*.ts` fine",
    ].join("\n");
    expect(lintTaskBody(withSection("Scope", scope))).toEqual([
      'line 12: "## Scope" glob "src/a b.ts" contains whitespace',
      'line 13: "## Scope" glob "src/{a,b}.ts" uses unsupported "{"; only *, ? and ** are supported',
      'line 14: "## Scope" glob "/src/a.ts" starts with "/"; paths are relative to the repository root',
      'line 15: "## Scope" glob "src//a.ts" has an empty segment',
      'line 16: "## Scope" glob "src/../a.ts" has a ".." segment',
      'line 17: "## Scope" glob "src/a**/b.ts" uses "**" inside a segment; "**" must be a whole segment',
      'line 18: "## Scope" line "src/plain.ts" is not "- `<glob>` [note]"',
    ]);
    expect(lintTaskBody(withSection("Scope", "none"))).toEqual([
      'line 12: "## Scope" is "none"; list the paths the task changes as "- `<glob>` [note]"',
    ]);
  });

  it("names a Blocked by that is not none or one line of task numbers", () => {
    expect(lintTaskBody(withSection("Blocked by", "#1 and #2"))).toEqual([
      'line 18: "## Blocked by" must be "none" or one line like "#1, #2"; got "#1 and #2"',
    ]);
    expect(lintTaskBody(withSection("Blocked by", "#1\n#2"))).toEqual([
      'line 18: "## Blocked by" must be "none" or one line like "#1, #2"; got "#1 #2"',
    ]);
  });

  it("names a Playbook that is not feature, bugfix or chore", () => {
    expect(lintTaskBody(withSection("Playbook", "refactor"))).toEqual([
      'line 22: "## Playbook" must be one of feature, bugfix, chore; got "refactor"',
    ]);
  });
});

const RECORD = {
  schema: 1,
  id: 3,
  status: "Ready",
  priority: "P1",
  size: null,
  parent: 1,
  needsHuman: false,
  question: null,
  branch: null,
  createdAt: "2026-12-09T10:00:00.000Z",
};

/** The issues of the `TaskError` that parsing `input` as the record of task `id` throws. */
function issues(input: unknown, id = 3): readonly string[] {
  try {
    parseTaskRecord(input, id);
  } catch (error) {
    if (error instanceof TaskError) return error.issues;
    throw error;
  }
  throw new Error("parsed");
}

describe("parseTaskRecord", () => {
  it("returns a valid record as it is", () => {
    expect(parseTaskRecord(RECORD, 3)).toEqual(RECORD);
  });

  it("names each key that breaks the schema", () => {
    expect(issues({ ...RECORD, id: 4 })).toEqual(["id: must be 3, the number of its file"]);
    expect(issues({ ...RECORD, status: "Blocked" })).toEqual([
      "status: must be one of Backlog, Ready, In progress, Done",
    ]);
    expect(issues({ ...RECORD, priority: "P3", size: "XXL" })).toEqual([
      "priority: must be one of P0, P1, P2 or null",
      "size: must be one of XS, S, M, L, XL or null",
    ]);
    expect(issues({ ...RECORD, parent: 3 })).toEqual(["parent: must not be the task itself"]);
    expect(issues({ ...RECORD, parent: 0 })).toEqual(["parent: must be a task number or null"]);
    expect(issues({ ...RECORD, createdAt: "today" })).toEqual([
      "createdAt: must be an ISO 8601 time",
    ]);
    expect(issues({ ...RECORD, extra: true })).toEqual(['(root): Unrecognized key: "extra"']);
    expect(issues([])).toEqual(["(root): must be a JSON object"]);
  });
});

/** Task `id` with the record fields `fields` and, for a Ready or In progress one, `BODY`. */
function entry(id: number, fields: Partial<TaskRecord>, body = BODY): TaskEntry {
  const record = { ...RECORD, id, parent: null, priority: null, ...fields } as TaskRecord;
  return { record, title: `Task ${String(id)}`, body, bodyStart: 3 };
}

const blockedBy = (ids: string): string => withSection("Blocked by", ids);

describe("taskCompletions", () => {
  const grandparent = entry(1, { status: "Backlog" });
  const parent = entry(2, { parent: 1, status: "Backlog" });
  const child = entry(3, { parent: 2, status: "In progress" });
  const tree = [grandparent, parent, child];

  it("closes every newly complete ancestor and stops at an open sibling", () => {
    expect(taskCompletions(child.record, tree)).toMatchObject([
      { id: 3, status: "Done" },
      { id: 2, status: "Done" },
      { id: 1, status: "Done" },
    ]);
    const sibling = entry(4, { parent: 1, status: "Ready" });
    expect(taskCompletions(child.record, [...tree, sibling])).toMatchObject([{ id: 3 }, { id: 2 }]);
    expect(taskCompletions({ ...child.record, status: "Done" }, tree)).toMatchObject([
      { id: 2 },
      { id: 1 },
    ]);
  });

  it("refuses a broken parent chain before any record is closed", () => {
    expect(() => taskCompletions(child.record, [child])).toThrow("missing parent #2");
    const cycle = entry(2, { parent: 3 });
    expect(() => taskCompletions(child.record, [child, cycle])).toThrow("parent cycle");
  });
});

describe("nextTask", () => {
  it("next: reads the blockers of a Ready task in its Blocked by section, none for none", () => {
    const done = entry(1, { status: "Done" });
    const open = entry(2, { status: "Backlog" });
    const task = (ids: string) => entry(3, { status: "Ready" }, blockedBy(ids));
    expect(nextTask([done, open, task("#1")], 1)).toEqual(["start: #3 Task 3"]);
    expect(nextTask([done, open, task("#1, #2")], 1)).toEqual(["groom: #2 Task 2"]);
    expect(nextTask([done, entry(3, { status: "Ready" })], 1)).toEqual(["start: #3 Task 3"]);
  });

  it("next: continues the lowest In progress task once the WIP limit is reached", () => {
    const tasks = [
      entry(4, { status: "In progress", branch: "agent/4-task-4" }),
      entry(2, { status: "In progress", branch: "agent/2-task-2" }),
      entry(1, { status: "Ready", priority: "P0" }),
    ];
    expect(nextTask(tasks, 2)).toEqual(["continue: #2 Task 2 (agent/2-task-2)"]);
    expect(nextTask(tasks, 3)).toEqual(["start: #1 Task 1"]);
  });

  it("next: starts the first Ready task by priority, then id", () => {
    const tasks = [
      entry(1, { status: "Ready" }),
      entry(2, { status: "Ready", priority: "P2" }),
      entry(3, { status: "Ready", priority: "P1" }),
      entry(4, { status: "Ready", priority: "P1" }),
      entry(5, { status: "Backlog", priority: "P0" }),
    ];
    expect(nextTask(tasks, 1)).toEqual(["start: #3 Task 3"]);
    expect(nextTask(tasks.slice(0, 2), 1)).toEqual(["start: #2 Task 2"]);
  });

  it("next: skips a Ready task with a blocker that is not Done, or that waits for the human", () => {
    const tasks = [
      entry(1, { status: "Ready", priority: "P0" }, blockedBy("#3, #4")),
      entry(2, { status: "Ready", priority: "P0", needsHuman: true, question: "CSV or TSV?" }),
      entry(3, { status: "Done" }),
      entry(4, { status: "Ready", priority: "P1" }),
      entry(5, { status: "Ready", priority: "P2" }, blockedBy("#9")),
    ];
    expect(nextTask(tasks, 1)).toEqual(["start: #4 Task 4", "waiting: #2 Task 2: CSV or TSV?"]);
    const done = tasks.map((task) => (task.record.id === 4 ? entry(4, { status: "Done" }) : task));
    expect(nextTask(done, 1)).toEqual(["start: #1 Task 1", "waiting: #2 Task 2: CSV or TSV?"]);
  });

  it("next: grooms the first Backlog task no task names as parent, then nothing to do", () => {
    const tasks = [
      entry(1, { status: "Backlog", priority: "P0" }, ""),
      entry(2, { status: "Done", parent: 1 }),
      entry(3, { status: "Backlog" }, ""),
      entry(4, { status: "Backlog", priority: "P2" }, ""),
      entry(5, { status: "Backlog", priority: "P1", needsHuman: true, question: "Which?" }, ""),
    ];
    expect(nextTask(tasks, 1)).toEqual(["groom: #4 Task 4", "waiting: #5 Task 5: Which?"]);
    expect(nextTask(tasks.slice(0, 2), 1)).toEqual(["nothing to do"]);
    expect(nextTask([], 1)).toEqual(["nothing to do"]);
  });
});

describe("startRefusals", () => {
  it("lets a Ready task start and an In progress one resume", () => {
    const ready = entry(1, { status: "Ready" });
    const running = entry(2, { status: "In progress", branch: "agent/2-x" });
    expect(startRefusals(ready, [ready], 1)).toEqual([]);
    expect(startRefusals(running, [running], 1)).toEqual([]);
  });

  it("names the status, the lint, an open blocker and the WIP limit", () => {
    expect(startRefusals(entry(1, { status: "Backlog" }), [], 1)).toEqual([
      "#1 cannot be started: it is Backlog; set it Ready first",
    ]);
    expect(startRefusals(entry(1, { status: "Done" }), [], 1)).toEqual([
      "#1 cannot be started: it is Done",
    ]);
    const blocker = entry(2, { status: "Ready" });
    const running = entry(3, { status: "In progress", branch: "agent/3-x" });
    const task = entry(
      1,
      { status: "Ready" },
      blockedBy("#2, #7").replace("## Playbook", "## Play"),
    );
    expect(startRefusals(task, [task, blocker, running], 1)).toEqual([
      '#1 is not ready: section "## Playbook" is missing',
      "#1 is blocked by #2 (Ready), #7 (no such task); each must be Done first",
      "the WIP limit (wip.maxInProgress 1) is reached by #3; finish one first",
    ]);
  });
});

describe("taskBranch", () => {
  it("is the prefix, the number and a slug of at most 40 characters", () => {
    expect(taskBranch("me/", 7, "Export the report as CSV!")).toBe("me/7-export-the-report-as-csv");
    expect(taskBranch("x-", 2, "Ünïcode  -- über ~ Größe")).toBe("x-2-unicode-uber-gro-e");
    expect(taskBranch("p/", 3, "a".repeat(39) + " b c")).toBe(`p/3-${"a".repeat(39)}`);
    expect(taskBranch("p/", 4, "???")).toBe("p/4-task");
  });
});

/** A stand-in for the caller's sha256: 64 hex digits that differ when the text differs. */
function sha256(text: string): string {
  let sum = 7;
  for (const char of text) sum = (sum * 31 + (char.codePointAt(0) ?? 0)) % 4294967291;
  return sum.toString(16).padStart(64, "0");
}
const hashOf = (body: string): string => sha256(normaliseTaskCriteria(body) ?? "");

describe("task proof coverage", () => {
  it("counts ticked boxes but not examples, comments or unrelated runs", () => {
    const body = BODY.replace(
      "## Scope",
      "```\n- [ ] **P3** example\n```\n<!-- - [ ] **P4** note -->\n## Scope",
    );
    expect(missingTaskProofs(body, [])).toEqual(["P1", "P2"]);
    expect(missingTaskProofs(body, [{ id: "P3" }, { id: "P1" }])).toEqual(["P2"]);
    expect(missingTaskProofs(body, [{ id: "P2" }, { id: "P1" }])).toEqual([]);
  });

  it("refuses ambiguous, empty or malformed criteria rather than accepting partial coverage", () => {
    expect(() => missingTaskProofs(BODY + BODY, [])).toThrow(TaskError);
    expect(() => missingTaskProofs(withSection("Proof criteria", "none"), [])).toThrow(TaskError);
    expect(() => missingTaskProofs(BODY.replace("**P2**", "P2"), [{ id: "P1" }])).toThrow(
      TaskError,
    );
  });
});

describe("frozen criteria", () => {
  it("criteria: normalised as Stage 0 does: LF, comments dropped, trailing blanks, boxes unticked", () => {
    const body = withSection(
      "Proof criteria",
      "- [X] **P1** One.  \r\n<!-- a note\nover lines -->\n- [x] **P2** Two.\t\n  - [x] nested",
    );
    expect(normaliseTaskCriteria(body)).toBe(
      "- [ ] **P1** One.\n\n- [ ] **P2** Two.\n  - [ ] nested",
    );
    expect(normaliseTaskCriteria("## Goal\n\nx\n")).toBeNull();
    expect(normaliseTaskCriteria(withSection("Proof criteria", "<!-- none -->"))).toBeNull();
    expect(normaliseTaskCriteria("## Proof criteria\n\n```\n## Not a heading\n```\n# End\nx")).toBe(
      "```\n## Not a heading\n```",
    );
  });

  it("criteria: a ticked box does not change the frozen hash, a reworded criterion does", () => {
    const ticked = BODY.replace("- [ ] **P1**", "- [x] **P1**").replace(
      "- [x] **P2**",
      "- [ ] **P2**",
    );
    expect(hashOf(ticked)).toBe(hashOf(BODY));
    expect(hashOf(`${BODY}\n<!-- later -->\n`)).toBe(hashOf(BODY));
    expect(hashOf(BODY.replace("one row per entry", "one row per item"))).not.toBe(hashOf(BODY));
  });

  it("criteria: the frozen record has Stage 0's shape and its hash must match its text", () => {
    const text = normaliseTaskCriteria(BODY) ?? "";
    const frozen = freezeTaskCriteria(5, text, "2026-12-09", sha256);
    expect(frozen).toEqual({
      schema: 1,
      issue: 5,
      hash: sha256(text),
      criteria: text,
      frozenAt: "2026-12-09",
      changes: [],
    });
    expect(parseFrozenCriteria(JSON.parse(JSON.stringify(frozen)), 5, sha256)).toEqual(frozen);
    const refused = (input: unknown): readonly string[] => {
      try {
        parseFrozenCriteria(input, 5, sha256);
      } catch (error) {
        if (error instanceof TaskError) return error.issues;
        throw error;
      }
      throw new Error("parsed");
    };
    expect(refused({ ...frozen, criteria: `${text}!` })).toEqual([
      'hash: is not the sha256 of "criteria"; the frozen record was edited',
    ]);
    expect(refused({ ...frozen, issue: 6, frozenAt: "today" })).toEqual([
      "issue: must be 5",
      "frozenAt: must be a YYYY-MM-DD date",
    ]);
  });
});
