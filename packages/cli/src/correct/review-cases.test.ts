import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ReviewError, parseReviewRecord } from "@trellis/core";
import { describe, expect, it } from "vitest";

// The product schema of a review record must give Stage 0's verdict on every record: the gate
// check `review` and `ship` still run Stage 0's `validateReview`, and `correct collect` reads the
// records with the product schema. The shared cases pin both to the expected keys; this repo's
// records pin them to each other. core stays pure, so the file IO lives here.
const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const EVIDENCE = join(REPO_ROOT, ".trellis/evidence");
const WHOLE_RECORD = "(root)";

interface ReviewCase {
  name: string;
  set?: Record<string, unknown>;
  unset?: string[];
  record?: unknown;
  keys: string[];
}

const { issue, base, cases } = JSON.parse(
  readFileSync(join(REPO_ROOT, "fixtures/review/cases.json"), "utf8"),
) as { issue: number; base: Record<string, unknown>; cases: ReviewCase[] };

/** The record a case describes: its own `record`, or `base` with `set` applied and `unset` removed. */
function caseRecord(c: ReviewCase): unknown {
  if ("record" in c) return c.record;
  const unset = new Set(c.unset);
  return Object.fromEntries(
    Object.entries({ ...base, ...c.set }).filter(([key]) => !unset.has(key)),
  );
}

// Imported by URL: tools/ is untyped Stage 0 ESM (and never imports packages/).
const stage0 = (await import(pathToFileURL(join(REPO_ROOT, "tools/review.mjs")).href)) as {
  validateReview: (
    review: unknown,
    options: { issue: number; keys: Record<string, unknown> },
  ) => string[];
};

/**
 * The key path each Stage 0 error names, sorted: `<file>: [findings[<i>]: ]<message>`, the key
 * being the first quoted word of the message (`"line" 0 must …`, `unknown key "fix"`,
 * `major finding has no "resolution"`), `findings` for `changes-requested` without findings, and
 * the finding or the record itself when nothing is quoted.
 */
function stage0Keys(record: unknown, recordIssue: number): string[] {
  // `branchKeys` of a checkout whose change is the record's own, so only its structure counts.
  const changedHash = (record as { changedHash?: unknown } | null)?.changedHash;
  const keys = { change: changedHash, content: "-", record: "-" };
  return stage0
    .validateReview(record, { issue: recordIssue, keys })
    .map((error) => {
      const match =
        /^\.trellis\/evidence\/\d+\/review\.json(?: is missing|: (?:findings\[(\d+)\]: )?(.*))/s.exec(
          error,
        );
      if (match === null) throw new Error(`unexpected Stage 0 error: ${error}`);
      const [, index, message = ""] = match;
      const quoted = message.startsWith('verdict "changes-requested"')
        ? "findings"
        : /"([^"]+)"/.exec(message)?.[1];
      const path = [index === undefined ? null : `findings.${index}`, quoted ?? null].filter(
        (part) => part !== null,
      );
      return path.length === 0 ? WHOLE_RECORD : path.join(".");
    })
    .sort();
}

/** The key path each product issue names (`<key.path>: <message>`), sorted. */
function productKeys(record: unknown, recordIssue: number): string[] {
  try {
    parseReviewRecord(record, recordIssue);
    return [];
  } catch (error) {
    if (!(error instanceof ReviewError)) throw error;
    return error.issues.map((line) => line.slice(0, line.indexOf(": "))).sort();
  }
}

/** Every `review.json` under this repo's `.trellis/evidence/`, with the issue of its folder. */
function repoRecords(): { issue: number; record: unknown }[] {
  return readdirSync(EVIDENCE)
    .filter((name) => /^[1-9]\d*$/.test(name) && existsSync(join(EVIDENCE, name, "review.json")))
    .map((name) => ({
      issue: Number(name),
      record: JSON.parse(readFileSync(join(EVIDENCE, name, "review.json"), "utf8")) as unknown,
    }));
}

describe("review record cases", () => {
  it.each(cases)("P2: product and Stage 0 name the same keys: $name", (c) => {
    const record = caseRecord(c);
    expect(productKeys(record, issue)).toEqual(c.keys);
    expect(stage0Keys(record, issue)).toEqual(c.keys);
  });

  it("P2: product and Stage 0 accept every review.json of this repo", () => {
    const records = repoRecords();
    expect(records.length, "this repo has review records").toBeGreaterThan(0);
    for (const { issue: recordIssue, record } of records) {
      expect(productKeys(record, recordIssue), `#${String(recordIssue)}`).toEqual([]);
      expect(stage0Keys(record, recordIssue), `#${String(recordIssue)}`).toEqual([]);
    }
  });
});
