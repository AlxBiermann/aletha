import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main, scoreSummary } from "./mutation-score.mjs";

const mutants = (counts) =>
  Object.entries(counts).flatMap(([status, n]) => Array.from({ length: n }, () => ({ status })));
const report = (files, schemaVersion = "1.0") =>
  JSON.stringify({
    schemaVersion,
    files: Object.fromEntries(
      Object.entries(files).map(([file, counts]) => [file, { mutants: mutants(counts) }]),
    ),
  });

describe("scoreSummary", () => {
  it("counts timeouts as detected, missing coverage as undetected, and leaves the rest out", () => {
    const text = report({
      "a.ts": { Killed: 5, Timeout: 1, Survived: 1, Ignored: 40 },
      "b.ts": { Killed: 1, Survived: 1, NoCoverage: 1, RuntimeError: 3 },
      "c.ts": { Killed: 10 },
    });
    expect(scoreSummary(text)).toEqual([
      "mutation score 85.0 %: 17 of 20 mutants in 3 files detected",
      "",
      "16 killed, 1 timed out, 2 survived, 1 without coverage. Not counted: 40 static, 3 with an error.",
      "",
      "| File | Undetected | Score |",
      "| --- | --- | --- |",
      "| `b.ts` | 2 | 33.3 % |",
      "| `a.ts` | 1 | 85.7 % |",
    ]);
  });

  it("reports a low score without failing: there is no floor", () => {
    expect(scoreSummary(report({ "a.ts": { Survived: 3 } }))[0]).toBe(
      "mutation score 0.0 %: 0 of 3 mutants in 1 files detected",
    );
  });

  it("refuses a report without a mutant that counts", () => {
    for (const files of [{}, { "a.ts": {} }, { "a.ts": { Ignored: 9, CompileError: 1 } }]) {
      expect(() => scoreSummary(report(files))).toThrow("no mutant that counts");
    }
  });

  it("refuses another schema and anything that is no report", () => {
    const files = { "a.ts": { Killed: 1 } };
    for (const text of [report(files, "2.0"), report(files, null), "[]", "null", '{"files":{}}']) {
      expect(() => scoreSummary(text)).toThrow("not a mutation report of schema 1.0");
    }
    const noList = JSON.stringify({ schemaVersion: "1.0", files: { "a.ts": {} } });
    expect(() => scoreSummary(noList)).toThrow("a.ts: no list of mutants");
  });

  it("refuses a run that did not finish, and a status it does not know", () => {
    expect(() => scoreSummary(report({ "a.ts": { Killed: 9, Pending: 1 } }))).toThrow(
      'a.ts: a mutant has the status "Pending"',
    );
    expect(() => scoreSummary(report({ "a.ts": { Skipped: 1 } }))).toThrow("Skipped");
  });
});

describe("main", () => {
  it("exits 1 with one line for a missing file, text that is not JSON, and wrong arguments", () => {
    const dir = mkdtempSync(join(tmpdir(), "aletha-mutation-"));
    const file = join(dir, "report.json");
    writeFileSync(file, "<html>");
    const outcomes = [[join(dir, "none.json")], [file], [], [file, file]].map(main);
    rmSync(dir, { recursive: true });
    expect(outcomes.map(({ code, lines }) => [code, lines.length])).toEqual(
      outcomes.map(() => [1, 1]),
    );
    expect(outcomes[0].lines[0]).toMatch(/^mutation score: ENOENT/);
  });
});
