import { describe, expect, it } from "vitest";
import { diffRows, renderRowDiff, rowProblems } from "./row-diff.ts";

describe("diffRows", () => {
  it("keys rows by every primary key column and names what changed", () => {
    const before = [
      { list: 1, pos: 1, text: "a" },
      { list: 1, pos: 2, text: "b" },
      { list: 2, pos: 1, text: "c" },
    ];
    const after = [
      { list: 1, pos: 2, text: "B" },
      { list: 2, pos: 1, text: "c" },
      { list: 2, pos: 2, text: "d" },
    ];
    const key = ["list", "pos"];
    expect(renderRowDiff("items", key, diffRows(before, after, key))).toEqual([
      "table items: 1 added, 1 removed, 1 changed",
      '  + {"list":2,"pos":2,"text":"d"}',
      '  - {"list":1,"pos":1,"text":"a"}',
      '  ~ list=1, pos=2: text "b" -> "B"',
    ]);
  });
});

describe("rowProblems", () => {
  it("names row and column, a column too many, one missing, and a wrong count", () => {
    expect(
      rowProblems([{ id: 1, done: 0, extra: 1 }], [{ id: 1, done: 1, title: "x" }, {}]),
    ).toEqual([
      "expected 2 row(s), got 1",
      "row 1, column done: expected 1, got 0",
      'row 1, column title: expected "x", got nothing',
      "row 1, column extra: expected nothing, got 1",
    ]);
    expect(rowProblems([{ id: 1 }], [{ id: 1 }])).toEqual([]);
  });
});
