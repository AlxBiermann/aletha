import { describe, expect, it } from "vitest";
import {
  EVIDENCE_ROOT,
  ReviewError,
  parseReviewRecord,
  reviewRecordGlobs,
  reviewRequired,
} from "./index.ts";
import { reviewRecordIssue } from "./review.ts";

const HASH = "a".repeat(64);

it("requires review for any keyed change except a literal .md suffix", () => {
  const exempt = ["README.md", "doc/a.md", ".aletha/evidence/3/P1.txt", ".delos/receipts/3.json"];
  expect(reviewRequired([])).toBe(false);
  expect(reviewRequired(exempt)).toBe(false);
  for (const path of ["a.ts", "README.MD", "a.md.js", ".delos/keys/key", ".aletha/evidence"]) {
    expect(reviewRequired([...exempt, path]), path).toBe(true);
  }
});

function record(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 1,
    issue: 7,
    reviewer: "omp task/reviewer",
    changedHash: HASH,
    verdict: "approve",
    findings: [
      { severity: "major", file: "a.ts", line: 3, summary: "s", resolution: "wontfix: later" },
      { severity: "nit", file: "b.md", line: null, summary: "typo" },
    ],
    ...overrides,
  };
}

/** The issue lines of the `ReviewError` that parsing `input` as the record of `issue` throws. */
function issues(input: unknown, issue = 7): readonly string[] {
  try {
    parseReviewRecord(input, issue);
  } catch (error) {
    if (error instanceof ReviewError) return error.issues;
    throw error;
  }
  throw new Error("parsed");
}

describe("parseReviewRecord", () => {
  it("P2: returns a valid record as it is, an unresolved nit without the key", () => {
    const input = record();
    expect(parseReviewRecord(input, 7)).toEqual(input);
    expect(parseReviewRecord(record({ verdict: "changes-requested" }), 7).verdict).toBe(
      "changes-requested",
    );
  });

  it("P2: names every invalid key once, schema problems first, with a message to act on", () => {
    const input = record({
      schema: 2,
      reviewer: " ",
      changedHash: HASH.toUpperCase(),
      extra: true,
      findings: [
        { severity: "major", file: "a.ts", line: 0, summary: "s" },
        { severity: "minor", file: "", line: null, summary: "s", resolution: "ticket:12", x: 1 },
      ],
    });
    expect(issues(input)).toEqual([
      "schema: must be 1",
      "reviewer: must name the harness and agent that reviewed",
      "changedHash: must be 64 lowercase hex characters",
      "findings.0.line: must be a positive integer or null",
      "findings.1.file: must be a non-empty string",
      'findings.1.resolution: must be "fixed", "ticket:#<n>", or "wontfix: <reason>"',
      "findings.1.x: unknown key",
      "extra: unknown key",
      'findings.0.resolution: major finding has no resolution; it needs "fixed", "ticket:#<n>", or "wontfix: <reason>"',
    ]);
  });

  it("P2: the record names the issue of its folder; changes-requested needs findings", () => {
    expect(issues(record(), 8)).toEqual(["issue: must be 8, the issue of its folder"]);
    expect(issues(record({ verdict: "changes-requested", findings: [] }))).toEqual([
      'findings: must hold every finding when the verdict is "changes-requested"',
    ]);
  });

  it("P2: names the record as a whole when it is no object", () => {
    for (const input of [null, [], "review", 1]) {
      expect(issues(input)).toHaveLength(1);
      expect(issues(input)[0]).toMatch(/^\(root\): /);
    }
  });
});

describe("former evidence root", () => {
  // A stand-in for a root the evidence lived under before it moved (`.aletha/evidence/` after #449).
  const FORMER = ".former/evidence/";
  const BOTH = [EVIDENCE_ROOT, FORMER];

  it("former evidence root: a review record path under a listed root names its ticket, under any other directory not", () => {
    expect(reviewRecordIssue(`${FORMER}12/review.json`, BOTH)).toBe(12);
    expect(reviewRecordIssue(`${EVIDENCE_ROOT}12/review.json`, BOTH)).toBe(12);
    expect(reviewRecordIssue(`${FORMER}12/review.json`, [EVIDENCE_ROOT])).toBeNull();
    expect(reviewRecordIssue(".other/evidence/12/review.json", BOTH)).toBeNull();
    expect(reviewRecordIssue(`x/${FORMER}12/review.json`, BOTH)).toBeNull();
    expect(reviewRecordGlobs(BOTH)).toEqual([
      `${EVIDENCE_ROOT}*/review.json`,
      `${FORMER}*/review.json`,
    ]);
  });
});
