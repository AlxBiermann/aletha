import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CorrectionError, parseCorrectionQueue } from "@aletha/core";
import { describe, expect, it } from "vitest";

// The product schema on the shared cases: the expected keys of each line, the invalid lines of each
// file and, where a case pins them, the whole-line messages. The gate row `corrections` runs the
// product since #593 (Stage 0's check, which these cases pinned too, is gone). core stays pure, so
// the file IO lives here.
const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const WHOLE_LINE = "(line)";

interface LineCase {
  name: string;
  entry?: unknown;
  line?: string;
  keys: string[];
}

interface FileCase {
  name: string;
  content: string;
  invalidLines: number[];
  messages?: string[];
}

const { lines, files } = JSON.parse(
  readFileSync(join(REPO_ROOT, "fixtures/corrections/cases.json"), "utf8"),
) as { lines: LineCase[]; files: FileCase[] };

/** The issues the product parser reports, or none. */
function issuesOf(content: string): CorrectionError["issues"] {
  try {
    parseCorrectionQueue(content);
    return [];
  } catch (error) {
    if (!(error instanceof CorrectionError)) throw error;
    return error.issues;
  }
}

/** `{ line, key }` of each issue the product parser reports. */
function productIssues(content: string): { line: number; key: string }[] {
  return issuesOf(content).map(({ line, key }) => ({ line: line ?? 0, key: key ?? WHOLE_LINE }));
}

/** Whole-line problems as `<line>: <message>`: the product issues without a key. */
function productLineMessages(content: string): string[] {
  return issuesOf(content)
    .filter(({ key }) => key === null)
    .map(({ line, message }) => `${String(line ?? 0)}: ${message}`);
}

const lineText = (c: LineCase) => c.line ?? JSON.stringify(c.entry);

describe("correction queue cases", () => {
  it.each(lines)("P6: the product names the keys of the line: $name", (c) => {
    const expected = c.keys.map((key) => ({ line: 1, key }));
    expect(productIssues(`${lineText(c)}\n`)).toEqual(expected);
  });

  it.each(files)("P6: the product names the invalid lines of the file: $name", (c) => {
    const lineNumbers = [...new Set(productIssues(c.content).map(({ line }) => line))];
    expect(lineNumbers).toEqual(c.invalidLines);
  });

  // A case with `messages` pins every whole-line message (a duplicate of an invalid line too).
  it.each(files.filter((c) => c.messages !== undefined))(
    "P5: the product reports the pinned whole-line messages: $name",
    (c) => {
      expect(productLineMessages(c.content)).toEqual(c.messages);
    },
  );

  it("P6: the product accepts every line of this repo's queue", () => {
    const queue = readFileSync(join(REPO_ROOT, ".aletha/corrections.jsonl"), "utf8");
    expect(queue.trim(), "the repo queue has entries").not.toBe("");
    expect(productIssues(queue)).toEqual([]);
    expect(parseCorrectionQueue(queue)).toHaveLength(queue.trimEnd().split("\n").length);
  });
});
