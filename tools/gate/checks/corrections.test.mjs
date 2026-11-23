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
    expect(errors).toEqual([
      '.trellis/corrections.jsonl:2: "source" must be a non-empty PR, issue, or commit URL',
    ]);
  });

  it("rejects bad dates, classes, notes, rules, non-objects, blank lines, and non-JSON", () => {
    // The parser's own wording, so the expectation does not depend on the Node version.
    const parseError = (() => {
      try {
        return JSON.parse("{nope");
      } catch (error) {
        return error.message;
      }
    })();
    const errors = lintCorrections(
      [
        line({ date: "2026-02-30" }),
        line({ class: "Missing Evidence" }),
        line({ note: " " }),
        line({ rule: 3 }),
        "{nope",
        "[]",
        "",
        JSON.stringify({ rule: null }),
      ].join("\n"),
    );
    expect(errors).toEqual([
      '.trellis/corrections.jsonl:1: "date" must be a YYYY-MM-DD date',
      '.trellis/corrections.jsonl:2: "class" must be kebab-case (a-z, 0-9, -)',
      '.trellis/corrections.jsonl:3: "note" must be a non-empty string',
      '.trellis/corrections.jsonl:4: "rule" must be null or the enforcer (for example "gate:lint")',
      `.trellis/corrections.jsonl:5: invalid JSON (${parseError})`,
      ".trellis/corrections.jsonl:6: must be a JSON object",
      ".trellis/corrections.jsonl:7: empty line; one JSON object per line",
      '.trellis/corrections.jsonl:8: "date" must be a YYYY-MM-DD date',
      '.trellis/corrections.jsonl:8: "class" must be kebab-case (a-z, 0-9, -)',
      '.trellis/corrections.jsonl:8: "source" must be a non-empty PR, issue, or commit URL',
      '.trellis/corrections.jsonl:8: "note" must be a non-empty string',
    ]);
  });

  it('rejects a line without the "rule" key', () => {
    const withoutRule = { ...valid };
    delete withoutRule.rule;
    expect(lintCorrections(`${JSON.stringify(withoutRule)}\n`)).toEqual([
      '.trellis/corrections.jsonl:1: "rule" must be null or the enforcer (for example "gate:lint")',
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
