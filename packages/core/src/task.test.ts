import { describe, expect, it } from "vitest";
import { TaskError, lintTaskBody, parseTaskFile, parseTaskRecord } from "./index.ts";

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
