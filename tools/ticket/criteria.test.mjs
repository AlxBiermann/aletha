import { describe, expect, it } from "vitest";
import { textHash } from "../lib/evidence-bundle.mjs";
import { SECTIONS, body } from "./body-fixture.mjs";
import { lintTicketBody, proofIds } from "./body.mjs";
import {
  criteriaRequired,
  criteriaVerdict,
  freezeCriteria,
  normaliseCriteria,
  recordCriteriaChange,
} from "./criteria.mjs";

/** The hash `start` freezes for a body (frozen-criteria.mjs). */
const criteriaHash = (text) => textHash(normaliseCriteria(text));

describe("criteria hash", () => {
  const criteria = SECTIONS["Proof criteria"];

  it("keeps the hash when a box is ticked or unticked", () => {
    const unticked = body({ "Proof criteria": criteria.replace("- [x]", "- [ ]") });
    const ticked = body({ "Proof criteria": criteria.replaceAll("- [ ]", "- [x]") });
    expect(criteriaHash(ticked)).toBe(criteriaHash(unticked));
    expect(criteriaHash(body())).toBe(criteriaHash(unticked));
    expect(criteriaHash(body({ "Proof criteria": criteria.replace("- [x]", "- [X]") }))).toBe(
      criteriaHash(unticked),
    );
  });

  it("keeps the hash with CRLF endings and trailing spaces", () => {
    const crlf = body().replace(/\n/g, "\r\n");
    const trailing = body({ "Proof criteria": criteria.replace(/\n/g, "  \t\n") + "   " });
    expect(criteriaHash(crlf)).toBe(criteriaHash(body()));
    expect(criteriaHash(trailing)).toBe(criteriaHash(body()));
  });

  it("changes the hash when a word in a criterion changes", () => {
    const edited = body({ "Proof criteria": criteria.replace("names", "mentions") });
    expect(criteriaHash(edited)).not.toBe(criteriaHash(body()));
    expect(normaliseCriteria(body())).toBe(criteria.replace("- [x]", "- [ ]"));
  });

  it("keeps the proof id of a box ticked with [X], as it keeps the hash", () => {
    const upper = body({ "Proof criteria": criteria.replace("- [ ]", "- [X]") });
    expect(criteriaHash(upper)).toBe(criteriaHash(body()));
    expect(proofIds(upper)).toEqual(["P1", "P2"]);
    expect(lintTicketBody(upper)).toEqual([]);
  });

  it("throws on a body without the section", () => {
    expect(() => criteriaHash(body({ "Proof criteria": null }))).toThrow(
      'the body has no "## Proof criteria" section',
    );
    expect(() => criteriaHash(body({ "Proof criteria": "<!-- only a comment -->" }))).toThrow(
      "Proof criteria",
    );
  });
});

describe("criteria verdict", () => {
  const frozen = freezeCriteria({ issue: 7, criteria: "- [ ] **P1** one", at: "2026-11-18" });
  const other = textHash("- [ ] **P1** one, sharper");

  it("passes the frozen hash", () => {
    expect(frozen.hash).toBe(textHash("- [ ] **P1** one"));
    expect(criteriaVerdict({ frozen, liveHash: frozen.hash, issue: 7 })).toEqual({
      ok: true,
      reason: null,
    });
  });

  it("fails a different hash without a recorded change and names --criteria-changed", () => {
    const verdict = criteriaVerdict({ frozen, liveHash: other, issue: 7 });
    expect(verdict.ok).toBe(false);
    expect(verdict.cause).toContain("the proof criteria of #7 changed after start");
    expect(verdict.cause).toContain(".trellis/evidence/7/criteria.json");
    expect(verdict.next).toContain('ship --criteria-changed "<reason>"');
  });

  it("passes the hash of the last change and returns its reason", () => {
    const changed = recordCriteriaChange(frozen, { liveHash: other, reason: "sharper", at: "x" });
    expect(changed.changes).toEqual([{ at: "x", hash: other, reason: "sharper" }]);
    expect(criteriaVerdict({ frozen: changed, liveHash: other, issue: 7 })).toEqual({
      ok: true,
      reason: "sharper",
    });
    const third = textHash("- [ ] **P1** three");
    expect(criteriaVerdict({ frozen: changed, liveHash: third, issue: 7 }).ok).toBe(false);
    expect(recordCriteriaChange(changed, { liveHash: other, reason: "again", at: "y" })).toBe(null);
  });

  it("fails a missing frozen file and names start", () => {
    const verdict = criteriaVerdict({ frozen: null, liveHash: other, issue: 7 });
    expect(verdict.ok).toBe(false);
    expect(verdict.cause).toContain("#7 has no frozen proof criteria");
    expect(verdict.next).toContain("node tools/ticket.mjs start 7");
  });

  it("requires a frozen file unless the judge on origin/main predates criteria.json", () => {
    expect(criteriaRequired(null)).toBe(true);
    expect(criteriaRequired('const CRITERIA_FILE = "criteria.json";')).toBe(true);
    expect(criteriaRequired('const REVIEW_FILE = "review.json";')).toBe(false);
  });
});
