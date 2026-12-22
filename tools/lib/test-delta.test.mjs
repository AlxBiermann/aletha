import { existsSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BASE_REF } from "./bundle.mjs";
import { scratchBranch } from "./review-brief-fixture.mjs";

const HEAD = 'import { describe, expect, it } from "vitest";\n';
const CLEAN = /^test-delta: no deleted test file, removed case or lost assertion \(\d+ changed/;

let repo;
afterEach(() => repo.remove());

/** The report on a branch whose base holds `before` and which `edit` changes. */
function delta(before, edit) {
  repo = scratchBranch(before);
  edit(repo);
  repo.commit();
  const result = repo.review("test-delta", "--root", repo.root);
  const signals = result.stdout.split("\n").filter((line) => line.startsWith("- "));
  return { ...result, signals };
}

describe("review signals", () => {
  it("a deleted file, a removed case and a weakened case are named once, at their old place", () => {
    const a = `${HEAD}
describe("sums", () => {
  it("adds", () => {
    expect(1 + 1).toBe(2);
    expect("SECRET-MARKER").toBe("SECRET-MARKER");
  });
  it("subtracts", () => {
    expect(2 - 1).toBe(1);
  });
  it("is removed", () => {
    expect(3).toBe(3);
  });
});
`;
    const weaker = a
      .replace('    expect("SECRET-MARKER").toBe("SECRET-MARKER");\n', "")
      .replace("expect(2 - 1).toBe(1);", "expect(2 - 1).toBe(1);\n    expect(3 - 1).toBe(2);")
      .replace(/ {2}it\("is removed"[\s\S]*?\n {2}\}\);\n/, "");
    const gone = `${HEAD}it("one", () => { expect(1).toBe(1); });\nit("two", () => { expect(2).toBe(2); });\n`;
    const { code, out, stdout, signals } = delta(
      { "packages/a.test.ts": a, "tools/gone.test.mjs": gone },
      ({ write, git }) => {
        write("packages/a.test.ts", weaker);
        git("rm", "-q", "tools/gone.test.mjs");
      },
    );
    expect(code).toBe(0);
    expect(stdout).toMatch(/^test-delta: 3 signals for the reviewer \(2 changed test files\)/);
    expect(signals).toEqual([
      "- deleted test file tools/gone.test.mjs:1: 2 of 2 cases not found elsewhere",
      '- removed case packages/a.test.ts:11 "sums > is removed": 1 direct assertion',
      '- lost assertions packages/a.test.ts:4 "sums > adds": 2 before, 1 now at packages/a.test.ts:4',
    ]);
    expect(out).not.toContain("SECRET-MARKER");
  });

  it("an assertion that only a comment, a string or a bare expect still holds is lost", () => {
    const before = `${HEAD}it("a", () => { expect(1).toBe(1); });
it("b", () => { expect(1).toBe(1); });
it("c", () => { expect(1).toBe(1); });
`;
    const { signals } = delta({ "tools/a.test.mjs": before }, ({ write }) => {
      write(
        "tools/a.test.mjs",
        `${HEAD}it("a", () => { /* expect(1).toBe(1); */ });
it("b", () => { "expect(1).toBe(1)"; });
it("c", () => { expect(1); });
`,
      );
    });
    expect(signals).toHaveLength(3);
    for (const signal of signals) expect(signal).toContain("1 before, 0 now");
  });

  it("node:assert under any name, soft and async assertions count", () => {
    const before = `${HEAD}import check, { deepEqual as same } from "node:assert/strict";
it("a", async () => {
  check.equal(1, 1);
  same([1], [1]);
  expect.soft(1).toBe(1);
  await expect(Promise.resolve(1)).resolves.not.toBe(2);
});
`;
    const { signals } = delta({ "tools/a.test.mjs": before }, ({ write }) => {
      write("tools/a.test.mjs", `${HEAD}it("a", async () => {\n  expect(1).toBe(1);\n});\n`);
    });
    expect(signals).toEqual([
      '- lost assertions tools/a.test.mjs:3 "a": 4 before, 1 now at tools/a.test.mjs:2',
    ]);
  });

  it("a test file that becomes a symlink or loses its test name is deleted", () => {
    const text = (n) => `${HEAD}it("case ${n}", () => { expect(${n}).toBe(${n}); });\n`;
    const { signals } = delta(
      { "tools/a.test.mjs": text(1), "tools/b.test.mjs": text(2) },
      ({ root, git }) => {
        rmSync(join(root, "tools/a.test.mjs"));
        symlinkSync("b.test.mjs", join(root, "tools/a.test.mjs"));
        git("mv", "tools/b.test.mjs", "tools/b.mjs");
      },
    );
    expect(signals).toEqual([
      "- deleted test file tools/a.test.mjs:1: 1 of 1 case not found elsewhere",
      "- deleted test file tools/b.test.mjs:1: 1 of 1 case not found elsewhere",
    ]);
  });

  it("what it cannot decide is a note: a shorter table, a helper's assertion, a title-only match", () => {
    const { stdout, signals } = delta(
      {
        "tools/a.test.mjs": `${HEAD}const same = (x) => expect(x).toBe(x);
it.each([1, 2, 3])("row %i", (n) => { expect(n).toBe(n); });
it("moves", () => { expect(1).toBe(1); same(1); });
`,
      },
      ({ write }) => {
        write(
          "tools/a.test.mjs",
          `${HEAD}const same = (x) => x;
it.each([1])("row %i", (n) => { expect(n).toBe(n); });
describe("new suite", () => {
  it("moves", () => { expect(2).toBe(2); same(1); });
});
`,
        );
      },
    );
    expect(signals).toEqual([]);
    expect(stdout.split("\n").filter((line) => line.startsWith("note: "))).toEqual([
      'note: tools/a.test.mjs:4 "moves": matched by title only with tools/a.test.mjs:5; its code changed',
      'note: tools/a.test.mjs:3 "row %i": its table had 3 rows, now 1',
      "note: assertions outside any case (helpers, hooks): 1 before, 0 now",
    ]);
  });
});

describe("review signals of tables", () => {
  const text = (rows, suites) => `${HEAD}const ROWS = [${rows}] as const;
const SUITES = [${suites}];
it.each(ROWS)("row %i", (n) => { expect(n).toBe(n); });
describe.each(SUITES)("suite %i", (n) => { it("holds", () => { expect(n).toBe(n); }); });
`;
  const notes = ({ stdout }) => stdout.split("\n").filter((line) => line.startsWith("note: "));

  it("a shorter table in a variable is a note, for a case and for a suite", () => {
    const shorter = delta({ "packages/a.test.ts": text("1, 2, 3", "1, 2") }, ({ write }) =>
      write("packages/a.test.ts", text("1", "1")),
    );
    expect(shorter.signals).toEqual([]);
    expect(notes(shorter)).toEqual([
      'note: packages/a.test.ts:5 "suite %i": its table had 2 rows, now 1',
      'note: packages/a.test.ts:4 "row %i": its table had 3 rows, now 1',
    ]);
  });

  it("a longer table is quiet, and the printed limits name what is not seen", () => {
    const longer = delta({ "packages/a.test.ts": text("1", "1") }, ({ write }) =>
      write("packages/a.test.ts", text("1, 2", "1, 2")),
    );
    expect(longer.stdout).toMatch(CLEAN);
    expect(notes(longer)).toEqual([]);
    expect(longer.stdout).toMatch(/limits: .*skips and retries .*whether vitest\.config\.ts still/);
  });
});

describe("refactor controls", () => {
  const CASE = 'it("holds", () => {\n  expect([1, 2]).toEqual([1, 2]);\n});\n';

  it.each([
    ["a pure rename", ({ git }) => git("mv", "tools/a.test.mjs", "tools/b.test.mjs")],
    [
      "a case moved into another suite",
      ({ write }) => write("tools/a.test.mjs", `${HEAD}describe("suite", () => {\n${CASE}});\n`),
    ],
    [
      "a case moved to another file, under a new title",
      ({ git, write }) => {
        git("rm", "-q", "tools/a.test.mjs");
        write("packages/c.test.ts", `${HEAD}${CASE.replace("holds", "still holds")}`);
      },
    ],
    [
      "formatting and comments",
      ({ write }) =>
        write(
          "tools/a.test.mjs",
          `${HEAD}// why\nit("holds", () => {\n  expect([\n    1, // one\n    2,\n  ]).toEqual([1, 2]);\n});\n`,
        ),
    ],
    [
      "a strengthened assertion",
      ({ write }) =>
        write("tools/a.test.mjs", `${HEAD}${CASE.replace("toEqual", "toStrictEqual")}`),
    ],
  ])("%s is quiet", (_, edit) => {
    const { code, stdout, signals } = delta({ "tools/a.test.mjs": `${HEAD}${CASE}` }, edit);
    expect(code).toBe(0);
    expect(stdout).toMatch(CLEAN);
    expect(stdout).not.toContain("note: ");
    expect(signals).toEqual([]);
  });

  it("one of two identical cases removed is one loss", () => {
    const { signals } = delta({ "tools/a.test.mjs": `${HEAD}${CASE}${CASE}` }, ({ write }) =>
      write("tools/a.test.mjs", `${HEAD}${CASE}`),
    );
    expect(signals).toEqual(['- removed case tools/a.test.mjs:5 "holds": 1 direct assertion']);
  });
});

describe("analysis unavailable", () => {
  const TEXT = `${HEAD}it("a", () => { expect(1).toBe(1); });\n`;

  it("no base branch is an error, never a clean report", () => {
    repo = scratchBranch({ "tools/a.test.mjs": TEXT });
    repo.git("update-ref", "-d", BASE_REF);
    const result = repo.review("test-delta", "--root", repo.root);
    expect(result).toMatchObject({ code: 1, stdout: "" });
    expect(result.stderr).toContain("merge-base refs/remotes/origin/main HEAD failed");
  });

  it.each([
    ["HEAD", TEXT, "it('MARKER', () => {\n"],
    ["merge base", "it('MARKER', () => {\n", TEXT],
  ])("invalid syntax on the side %s names the file and line only", (side, before, after) => {
    const result = delta({ "tools/a.test.mjs": before }, ({ write }) =>
      write("tools/a.test.mjs", after),
    );
    expect(result).toMatchObject({ code: 1, stdout: "" });
    expect(result.stderr).toContain(`tools/a.test.mjs (${side}): syntax error at line 2`);
    expect(result.stderr).not.toContain("MARKER");
  });

  it("a file that is no text is an error", () => {
    const result = delta({ "tools/a.test.mjs": TEXT }, ({ write }) =>
      write("tools/a.test.mjs", Buffer.from([0x69, 0xff, 0x00])),
    );
    expect(result).toMatchObject({ code: 1, stdout: "" });
    expect(result.stderr).toContain("tools/a.test.mjs (HEAD): not UTF-8 text");
  });

  it("top-level code of a test never runs", () => {
    repo = scratchBranch({ "tools/a.test.mjs": TEXT });
    const trace = join(repo.root, "ran");
    const effect = `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(trace)}, "");\nprocess.exit(3);\n`;
    repo.write("tools/a.test.mjs", `${effect}${TEXT}`);
    repo.commit();
    const result = repo.review("test-delta", "--root", repo.root);
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(CLEAN);
    expect(existsSync(trace)).toBe(false);
  });
});
