import { describe, expect, it } from "vitest";
import { lintCorrections } from "./corrections.mjs";

const valid = {
  date: "2026-11-17",
  class: "missing-evidence",
  source: "https://github.com/AlxBiermann/trellis/pull/1",
  note: "Shipped without a proof run.",
  rule: null,
};

function line(overrides = {}) {
  return JSON.stringify({ ...valid, ...overrides });
}

describe("lintCorrections", () => {
  it("accepts an empty file and valid lines", () => {
    expect(lintCorrections("")).toEqual([]);
    expect(lintCorrections(`${line()}\n${line({ rule: "gate:lint" })}\n`)).toEqual([]);
  });

  it("rejects a line without source", () => {
    const withoutSource = { ...valid };
    delete withoutSource.source;
    const errors = lintCorrections(`${line()}\n${JSON.stringify(withoutSource)}\n`);
    expect(errors).toEqual([expect.stringMatching(/corrections\.jsonl:2: "source"/)]);
  });

  it("rejects bad dates, classes, notes, rules, and non-JSON", () => {
    const errors = lintCorrections(
      [
        line({ date: "2026-02-30" }),
        line({ class: "Missing Evidence" }),
        line({ note: " " }),
        line({ rule: 3 }),
        "{nope",
      ].join("\n"),
    );
    expect(errors.map((error) => error.split(": ")[0])).toEqual([
      ".trellis/corrections.jsonl:1",
      ".trellis/corrections.jsonl:2",
      ".trellis/corrections.jsonl:3",
      ".trellis/corrections.jsonl:4",
      ".trellis/corrections.jsonl:5",
    ]);
  });

  it("P2: rejects a line identical to an earlier one and names both line numbers", () => {
    const other = line({ source: "https://github.com/AlxBiermann/trellis/pull/2" });
    expect(lintCorrections(`${line()}\n${other}\n${line()}\n`)).toEqual([
      ".trellis/corrections.jsonl:3: duplicate of line 1; delete one of them",
    ]);
    // The same entry with its keys in another order is not an identical line.
    const reordered = JSON.stringify(Object.fromEntries(Object.entries(valid).reverse()));
    expect(lintCorrections(`${line()}\n${reordered}\n`)).toEqual([]);
  });
});
