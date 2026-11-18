import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hashEntries, readReview, reviewRequired, validateReview } from "./review.mjs";

const HASH = "a".repeat(64);
const PATH = ".trellis/evidence/7/review.json";

function review(overrides = {}) {
  return {
    schema: 1,
    issue: 7,
    reviewer: "omp task/reviewer",
    changedHash: HASH,
    verdict: "approve",
    findings: [
      {
        severity: "major",
        file: "tools/x.mjs",
        line: 3,
        summary: "skip keys on a branch name",
        resolution: "fixed",
      },
      { severity: "nit", file: "docs/a.md", line: null, summary: "typo" },
    ],
    ...overrides,
  };
}

function finding(overrides) {
  return { severity: "major", file: "tools/x.mjs", line: 1, summary: "probe", ...overrides };
}

const validate = (r, issue = 7) => validateReview(r, { issue, currentHash: HASH });

describe("review validation", () => {
  it("accepts one complete, current file", () => {
    expect(validate(review())).toEqual([]);
    expect(validate(review({ verdict: "changes-requested", findings: [] }))).toEqual([]);
  });

  it("accepts every resolution form", () => {
    for (const resolution of ["fixed", "ticket:#12", "wontfix: covered by #9"]) {
      expect(validate(review({ findings: [finding({ resolution })] }))).toEqual([]);
    }
  });

  it.each([
    ["a missing file", null, `${PATH} is missing`],
    ["schema 2", review({ schema: 2 }), '"schema" is 2, expected 1'],
    ["a wrong issue", review({ issue: 8 }), '"issue" is 8, expected 7'],
    ["a stale changedHash", review({ changedHash: "b".repeat(64) }), '"changedHash" is stale'],
    ["a malformed changedHash", review({ changedHash: "abc" }), '"changedHash" must be 64'],
    ["a missing verdict", review({ verdict: undefined }), '"verdict" undefined must be'],
    ["an unknown verdict", review({ verdict: "lgtm" }), '"verdict" "lgtm" must be'],
    ["an empty reviewer", review({ reviewer: " " }), '"reviewer" must name'],
    ["missing findings", review({ findings: undefined }), '"findings" must be an array'],
    ["an unknown key", review({ approved: true }), 'unknown key "approved"'],
    [
      "a major finding without a resolution",
      review({ findings: [finding({})] }),
      'findings[0]: major finding has no "resolution"',
    ],
    [
      "a blocker finding without a resolution",
      review({ findings: [finding({ severity: "blocker" })] }),
      'findings[0]: blocker finding has no "resolution"',
    ],
    [
      "the resolution ticket:12 (no #)",
      review({ findings: [finding({ resolution: "ticket:12" })] }),
      '"resolution" "ticket:12" must be',
    ],
    [
      "a bare wontfix",
      review({ findings: [finding({ resolution: "wontfix" })] }),
      '"resolution" "wontfix" must be',
    ],
    [
      "an unknown severity",
      review({ findings: [finding({ severity: "critical", resolution: "fixed" })] }),
      '"severity" "critical" must be one of',
    ],
    [
      "a line 0",
      review({ findings: [finding({ line: 0, resolution: "fixed" })] }),
      '"line" 0 must be a positive integer or null',
    ],
    [
      "an empty summary",
      review({ findings: [finding({ summary: "", resolution: "fixed" })] }),
      '"summary" must be a non-empty string',
    ],
  ])("rejects %s", (_, record, message) => {
    expect(validate(record)).toEqual([expect.stringContaining(message)]);
  });

  it("accepts unresolved minor and nit findings", () => {
    const findings = [finding({ severity: "minor" }), finding({ severity: "nit" })];
    expect(validate(review({ findings }))).toEqual([]);
  });
});

describe("review requirement", () => {
  it("skips a Markdown-only diff and the evidence folder", () => {
    expect(reviewRequired(["docs/a.md", "README.md", ".trellis/evidence/7/P1.txt"])).toBe(false);
    expect(reviewRequired([".trellis/evidence/7/evidence.json"])).toBe(false);
    expect(reviewRequired([])).toBe(false);
  });

  it("requires a review for any other changed file", () => {
    expect(reviewRequired(["docs/a.md", "tools/x.mjs"])).toBe(true);
    expect(reviewRequired(["docs/A.MD"])).toBe(true);
    expect(reviewRequired([".trellis/policy.json"])).toBe(true);
  });
});

describe("review changedHash", () => {
  it("is independent of input order and changes with any oid", () => {
    const a = { path: "a.mjs", oid: "1" };
    const b = { path: "b.mjs", oid: "deleted" };
    expect(hashEntries([a, b])).toBe(hashEntries([b, a]));
    expect(hashEntries([a, b])).not.toBe(hashEntries([a, { ...b, oid: "2" }]));
    expect(hashEntries([a, b])).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("review file", () => {
  let root;

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  function writeReview(content) {
    root = mkdtempSync(join(tmpdir(), "trellis-review-"));
    mkdirSync(join(root, ".trellis/evidence/7"), { recursive: true });
    if (content !== null) writeFileSync(join(root, PATH), content);
    return root;
  }

  it("reads a missing file as no review", () => {
    expect(readReview(writeReview(null), 7)).toEqual({ review: null, errors: [] });
  });

  it("rejects invalid JSON without throwing", () => {
    expect(readReview(writeReview("{"), 7)).toEqual({
      review: null,
      errors: [expect.stringContaining(`${PATH}: invalid JSON`)],
    });
  });

  it("reads a valid file", () => {
    expect(readReview(writeReview(JSON.stringify(review())), 7)).toEqual({
      review: review(),
      errors: [],
    });
  });
});
