import { describe, expect, it } from "vitest";
import {
  RuleTableError,
  parseCorrectionQueue,
  planRuleTable,
  unenforcedClasses,
  wiredHooks,
  workflowJobs,
} from "./index.ts";
import { RULE_WITHOUT_ENFORCER } from "./correction.ts";
import type { Correction, EnforcerFacts } from "./index.ts";

const FACTS: EnforcerFacts = {
  gateIds: new Set(["lint", "test"]),
  jobs: new Set(["audit"]),
  hooks: new Set(["stop"]),
  isFile: (path) => path === "tools/check.mjs",
};

const entry = (over: Partial<Correction>): Correction => ({
  date: "2026-12-01",
  class: "swallowed-error",
  source: "https://example.invalid/pull/1",
  note: "Errors are handled, never swallowed.",
  rule: null,
  ...over,
});
const queueOf = (entries: readonly Correction[]) =>
  entries.map((each) => `${JSON.stringify(each)}\n`).join("");

const block = (...lines: string[]) =>
  ["# Guide", "<!-- aletha:rules -->", ...lines, "<!-- /aletha:rules -->", "tail", ""].join("\n");
const table = (...rows: string[]) => block("| Rule | Enforced by |", "| --- | --- |", ...rows);

function plan(text: string, queueText = "", facts = FACTS) {
  const entries = parseCorrectionQueue(queueText);
  const queue = { text: queueText, entries };
  return planRuleTable({ file: "AGENTS.md", text, queue, facts, today: "2026-12-22" });
}

/** The rule lines of a plan's text, each cell without its padding. */
const rowsOf = (text: string) =>
  text
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .slice(2)
    .map((line) => line.replace(/ +/g, " "));

/** Applies a plan to its own result, which must change nothing more. */
function settled(text: string, queueText = "", facts = FACTS) {
  const first = plan(text, queueText, facts);
  const second = plan(first.text, first.queueText, facts);
  expect(second).toMatchObject({ text: first.text, queueText: first.queueText, stale: [] });
  return first;
}

describe("planRuleTable: the rows", () => {
  it("adds one row per class with a rule: its newest note and the enforcers of its newest rule", () => {
    const queue = queueOf([
      entry({ rule: "gate:test", date: "2026-11-01", note: "old" }),
      entry({ rule: "gate:lint tools/check.mjs", date: "2026-12-02", source: "b" }),
      entry({ date: "2026-12-03", note: "Name a | b\nerror.", source: "c" }),
      entry({ class: "no-rule-yet", source: "d" }),
      entry({ class: "dismissed", rule: "gate:lint", source: "e" }),
    ]);
    const { text, marked, rules } = settled(block(), queue);
    expect(rowsOf(text)).toEqual([
      "| Name a \\| b error. <!-- class: swallowed-error --> | `gate:lint` `tools/check.mjs` |",
    ]);
    expect([marked, rules]).toEqual([[], 1]);
  });

  it.each([
    "gate:lint.",
    "`gate:lint`, see docs/x.md",
    "gate:lint (e.g. no-empty)",
    "(gate:lint) https://example.invalid/a.b",
  ])("takes the enforcer out of the sentence %s", (rule) => {
    const { text, marked } = settled(block(), queueOf([entry({ rule })]));
    expect(rowsOf(text)[0]).toMatch(/\| `gate:lint` \|$/);
    expect(marked).toEqual([]);
  });

  it("escapes a bar in an enforcer", () => {
    const { marked } = settled(block(), queueOf([entry({ rule: "gate:lint|gate:test" })]));
    expect(marked).toHaveLength(1);
  });

  it("closes an entry with its other keys, and leaves no line twice", () => {
    const text = table("| A | `gate:lint` |");
    const own = { class: "rule-without-enforcer", source: "AGENTS.md: A" };
    const [open, closed] = [null, "gate:lint"].map((rule) =>
      queueOf([{ ...entry({ ...own, rule }), ticket: "#12" } as Correction]),
    );
    expect(settled(text, open).queueText).toBe(closed);
    expect(settled(text, `${closed ?? ""}${open ?? ""}`).queueText).toBe(closed);
  });

  it("marks a class whose rule names only a file that is gone", () => {
    const { marked } = settled(block(), queueOf([entry({ rule: "see tools/gone.mjs." })]));
    expect(marked).toEqual(["Errors are handled, never swallowed."]);
  });

  it("says that a table is out of date when each of its rows is there in another form", () => {
    const text = table("| Mine | `gate:lint` |", "| Mine | **none** `gate:lint` |");
    expect(plan(text).stale).toEqual(["a row of the table is out of date"]);
  });

  it("keeps a person's rows and the text a person gave a class's row, and updates its enforcers", () => {
    const text = table(
      "| Mine | see `ci:audit`, weekly |",
      "| My words <!-- class: swallowed-error --> | `gate:test` |",
    );
    const { text: after } = settled(text, queueOf([entry({ rule: "gate:lint" })]));
    expect(rowsOf(after)).toEqual([
      "| Mine | see `ci:audit`, weekly |",
      "| My words <!-- class: swallowed-error --> | `gate:lint` |",
    ]);
  });

  it("changes nothing for a current table, however its columns are padded", () => {
    const text = table("| Mine | `gate:lint` |");
    expect(plan(text)).toMatchObject({ text, stale: [], marked: [] });
  });

  it("keeps every byte outside the block, CRLF line ends included", () => {
    const before = "\uFEFF# A  \r\n\r\n```\r\nx\t\r\n```\r\n<!-- aletha:rules -->\r\n";
    const after = "<!-- /aletha:rules -->\r\n  trailing \r\nno newline at the end";
    const { text } = settled(before + after, queueOf([entry({ rule: "gate:lint" })]));
    expect(text.startsWith(before)).toBe(true);
    expect(text.endsWith(after)).toBe(true);
    expect(text.replaceAll("\r\n", "")).not.toContain("\n");
  });
});

describe("planRuleTable: rules without an enforcer", () => {
  it.each([
    ["no enforcer", ""],
    ["prose only", "code review"],
    ["a gate row that does not exist", "`gate:gone`"],
    ["a job that does not exist", "`ci:gone`"],
    ["a hook nothing wires", "`hook:gone`"],
    ["a file that does not exist", "`tools/gone.mjs`"],
    ["one real and one gone", "`gate:lint` `gate:gone`"],
  ])("marks a row with %s and queues it once", (_name, cell) => {
    const { text, queueText, marked, stale } = settled(table(`| Rule A | ${cell} |`));
    expect(rowsOf(text)).toEqual([`| Rule A | **none** ${cell} |`.replace("  ", " ")]);
    expect(marked).toEqual(["Rule A"]);
    expect(stale).toHaveLength(2);
    expect(parseCorrectionQueue(queueText)).toEqual([
      {
        date: "2026-12-22",
        class: RULE_WITHOUT_ENFORCER,
        source: "AGENTS.md: Rule A",
        note: "a rule without an enforcer that exists: add the check that enforces it, or delete the rule",
        rule: null,
      },
    ]);
  });

  it.each(["`gate:lint`", "`ci:audit`", "`hook:stop`", "`tools/check.mjs`"])(
    "does not mark a row with the real enforcer %s",
    (cell) => {
      expect(settled(table(`| Rule A | **none** ${cell} |`))).toMatchObject({
        marked: [],
        queueText: "",
      });
    },
  );

  it("closes the entry once the rule has its enforcer or is gone, and opens it again", () => {
    const other = queueOf([entry({})]);
    const open = settled(table("| Rule A | `gate:new` |"), other);
    const facts = { ...FACTS, gateIds: new Set(["new"]) };
    const closed = settled(open.text, open.queueText, facts);
    expect(rowsOf(closed.text)).toEqual(["| Rule A | `gate:new` |"]);
    expect(closed.queueText.startsWith(other)).toBe(true);
    expect(parseCorrectionQueue(closed.queueText).at(-1)?.rule).toBe("gate:new");
    const again = settled(closed.text, closed.queueText);
    expect(parseCorrectionQueue(again.queueText).at(-1)?.rule).toBeNull();
    const gone = settled(table(), open.queueText);
    expect(parseCorrectionQueue(gone.queueText).at(-1)?.rule).toBe("the rule was removed");
  });

  it("leaves an entry a person gave another class", () => {
    const own = entry({ class: "dismissed", source: "AGENTS.md: Rule A" });
    expect(settled(table("| Rule A | |"), queueOf([own])).queueText).toBe(queueOf([own]));
  });

  it("queues the bullets under ## Rules that name no enforcer and moves none", () => {
    const bullets = [
      "## Rules",
      "",
      "- Never edit",
      "  `tools/check.mjs` by hand",
      "- Linted by `gate:lint`",
      "```",
      "- in a fence",
      "```",
      "## Other",
      "- not a rule",
      "",
    ].join("\n");
    const { text, marked } = settled(`${bullets}${table()}`);
    expect(marked).toEqual(["Never edit `tools/check.mjs` by hand"]);
    expect(text.startsWith(bullets)).toBe(true);
  });

  it("lists the open rules in the report's count and not the closed ones", () => {
    const open = (source: string, rule: string | null) =>
      entry({ class: RULE_WITHOUT_ENFORCER, source, rule });
    expect(unenforcedClasses([open("a", null), open("b", null), open("c", "gate:x")])).toEqual([
      { class: RULE_WITHOUT_ENFORCER, count: 2 },
    ]);
  });
});

describe("planRuleTable: what it refuses", () => {
  it.each([
    ["no markers", "# Guide\n", /has no lines <!-- aletha:rules -->/],
    ["no end", "<!-- aletha:rules -->\n", /exactly one .* line 1 <!-- aletha:rules -->$/],
    ["the end first", "<!-- /aletha:rules -->\n<!-- aletha:rules -->\n", /needs exactly one/],
    ["a doubled block", block() + block(), /needs exactly one/],
    [
      "a nested block",
      block("<!-- aletha:rules -->", "<!-- /aletha:rules -->"),
      /needs exactly one/,
    ],
    ["text in the block", table("Some text"), /^line 5: is no row/],
    ["a row of three cells", table("| a | b | c |"), /^line 5: is no row/],
    ["another table", block("| A | B |", "| --- | --- |"), /^line 3: the block starts with/],
  ])("%s", (_name, text, problem) => {
    expect(() => plan(text)).toThrow(RuleTableError);
    expect(() => plan(text)).toThrow(problem);
  });
});

describe("the facts", () => {
  it("reads the job ids of a workflow at any indent, and no deeper key", () => {
    const yaml =
      "on: push\njobs: # all\n    # note\n    build:\n        steps:\n            - run: x\n    'e2e-1':\n        uses: y\nenv:\n    NOT: 1\n";
    expect(workflowJobs(yaml)).toEqual(["build", "e2e-1"]);
    expect(workflowJobs("name: x\n")).toEqual([]);
  });

  it("reads the wired hooks of a settings file and of omp's module", () => {
    const command = 'node "$CLAUDE_PROJECT_DIR/tools/guard.mjs" --x';
    const hooks = {
      Stop: [{ hooks: [{ type: "command", command: "npx aletha hook stop --harness claude" }] }],
      PreToolUse: [{ hooks: [{ command }] }],
    };
    expect(wiredHooks(JSON.stringify({ hooks }), true)).toEqual(["stop", "guard"]);
    expect(wiredHooks(JSON.stringify({ hooks, disableAllHooks: true }), true)).toEqual([]);
    expect(wiredHooks("{", true)).toEqual([]);
    const module =
      '// x hook start --harness omp\nconst A = "npx aletha hook edit --harness omp";\n';
    expect(wiredHooks(module, false)).toEqual(["edit"]);
  });
});
