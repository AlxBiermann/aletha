import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { CorrectionError, parseCorrectionQueue } from "@trellis/core";
import { describe, expect, it } from "vitest";

// The product schema must give Stage 0's verdict on every queue: the gate check `corrections`
// still runs Stage 0. The shared cases pin both to the expected keys; this repo's queue pins them
// to each other. core stays pure, so the file IO lives here.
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

// Imported by URL: tools/ is untyped Stage 0 ESM (and never imports packages/).
const stage0 = (await import(
  pathToFileURL(join(REPO_ROOT, "tools/gate/checks/corrections.mjs")).href
)) as { lintCorrections: (content: string) => string[] };

/** `{ line, key }` of each Stage 0 error (`<file>:<line>: "<key>" must …`, else the whole line). */
function stage0Issues(content: string): { line: number; key: string }[] {
  return stage0.lintCorrections(content).map((error) => {
    const match = /^[^:]+:(\d+): (?:"([^"]+)" )?/.exec(error);
    if (match === null) throw new Error(`unexpected Stage 0 error: ${error}`);
    return { line: Number(match[1]), key: match[2] ?? WHOLE_LINE };
  });
}

/** `{ line, key }` of each issue the product parser reports. */
function productIssues(content: string): { line: number; key: string }[] {
  try {
    parseCorrectionQueue(content);
    return [];
  } catch (error) {
    if (!(error instanceof CorrectionError)) throw error;
    return error.issues.map(({ line, key }) => ({ line: line ?? 0, key: key ?? WHOLE_LINE }));
  }
}

/** Whole-line problems as `<line>: <message>`: Stage 0's errors without a key, minus the file. */
function stage0LineMessages(content: string): string[] {
  return stage0
    .lintCorrections(content)
    .filter((error) => !/^[^:]+:\d+: "/.test(error))
    .map((error) => error.replace(/^[^:]+:/, ""));
}

/** Whole-line problems as `<line>: <message>`: the product issues without a key. */
function productLineMessages(content: string): string[] {
  try {
    parseCorrectionQueue(content);
    return [];
  } catch (error) {
    if (!(error instanceof CorrectionError)) throw error;
    return error.issues
      .filter(({ key }) => key === null)
      .map(({ line, message }) => `${String(line ?? 0)}: ${message}`);
  }
}

const lineText = (c: LineCase) => c.line ?? JSON.stringify(c.entry);

describe("correction queue cases", () => {
  it.each(lines)("P6: product and Stage 0 agree on the line: $name", (c) => {
    const expected = c.keys.map((key) => ({ line: 1, key }));
    expect(productIssues(`${lineText(c)}\n`)).toEqual(expected);
    expect(stage0Issues(`${lineText(c)}\n`)).toEqual(expected);
  });

  it.each(files)("P6: product and Stage 0 agree on the file: $name", (c) => {
    const lineNumbers = (issues: { line: number }[]) => [
      ...new Set(issues.map(({ line }) => line)),
    ];
    expect(lineNumbers(productIssues(c.content))).toEqual(c.invalidLines);
    expect(lineNumbers(stage0Issues(c.content))).toEqual(c.invalidLines);
  });

  // Every file case: both report the same whole-line messages (a duplicate of an invalid line too);
  // a case with `messages` also pins them.
  it.each(files)("P5: product and Stage 0 report the same whole-line messages: $name", (c) => {
    const product = productLineMessages(c.content);
    expect(stage0LineMessages(c.content)).toEqual(product);
    expect(product).toEqual(c.messages ?? product);
  });

  it("P6: product and Stage 0 accept every line of this repo's queue", () => {
    const queue = readFileSync(join(REPO_ROOT, ".trellis/corrections.jsonl"), "utf8");
    expect(queue.trim(), "the repo queue has entries").not.toBe("");
    expect(productIssues(queue)).toEqual([]);
    expect(stage0Issues(queue)).toEqual([]);
    expect(parseCorrectionQueue(queue)).toHaveLength(queue.trimEnd().split("\n").length);
  });
});
